import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { ROLE_ROOF, ROLE_WALL, applyKitSurfaces, classifyKitSurfaces } from './KitSurfaces';

const MODEL_ROOT = 'assets/models/kenney';

// The city GLBs are not self-contained: all 76 of them point at the same
// `Textures/colormap.png` sidecar. Without three's loader cache that is 76
// identical requests fired in parallel before any of them can be reused.
THREE.Cache.enabled = true;

export type KitId = 'nature' | 'suburban' | 'commercial';

/**
 * A Kenney GLB flattened into raw typed arrays.
 *
 * The kits split every model into one primitive per material (up to 9 for a
 * detailed tree). Placing them as-is would cost a draw call per primitive per
 * prop, so each model is collapsed here into a single indexed buffer:
 *
 * - **nature** has no textures at all — every primitive is a flat
 *   `baseColorFactor`, so the colour is baked into a vertex-colour attribute
 *   and the whole kit shares one material.
 * - **suburban / commercial** share one `colormap` atlas per kit, so UVs are
 *   kept instead and the kit shares one textured material.
 *
 * Either way a model becomes one geometry, and any number of models can then be
 * concatenated by `GeometryBatch` into one mesh.
 */
export type ModelAsset = {
  readonly id: string;
  readonly kit: KitId;
  readonly position: Float32Array;
  readonly normal: Float32Array;
  /** Linear-space vertex colours; null for atlas-textured kits. */
  readonly color: Float32Array | null;
  /** Atlas UVs; null for colour-baked kits. */
  readonly uv: Float32Array | null;
  readonly index: Uint32Array;
  readonly triangles: number;
  /**
   * Per-vertex `ROLE_*` from `classifyKitSurfaces`; null for colour-baked kits.
   *
   * Computed once at bake time because it depends only on the model, never on
   * where the model is placed — the same house classified 30 times would give
   * the same answer 30 times.
   */
  readonly surface: Uint8Array | null;
  /** Local-space bounds, used to size props against the world and each other. */
  readonly size: THREE.Vector3;
  readonly min: THREE.Vector3;
};

/**
 * What construction and colour one placed building wears, from `KitSurfaces.kitCode`.
 *
 * Passed at `add()` time rather than baked, because it is the *placement* that
 * has an identity — §7.3's "roof colour changes per building" is meaningless if
 * two instances of `building-house-a` are forced to agree.
 */
export type KitTrait = {
  readonly roof: number;
  readonly wall: number;
};

function usesVertexColor(kit: KitId): boolean {
  return kit === 'nature';
}

// --- The shared cute grade ---------------------------------------------------

/**
 * ART_BIBLE 8.1: the anti-photoscan pass, as one `onBeforeCompile` chunk that
 * every surface in the world runs.
 *
 * Five moves, in shading order:
 *
 * 1. **Hue** — anything already greenish is pulled toward one fresh green
 *    (`#8CD264`, hue 0.263). Twelve slightly different olive-khakis is what a
 *    photoscan library looks like; one green is what a cartoon looks like.
 * 2. **Saturation** — boosted hard on vegetation, gently on everything else.
 * 3. **Grey** — surfaces with almost no chroma get pushed warm rather than left
 *    neutral. Dead grey is the "North Korea" note; nothing here is allowed to be
 *    a colourless slab.
 * 4. **Value** — crushed blacks are lifted so shadows read as coloured shade.
 * 5. **Specular** — flattened on vegetation. A wet plastic sheen on leaves is the
 *    single loudest photoscan tell, louder than the albedo itself.
 *
 * Then a three-band soft posterise on the direct term plus a cool rim, which is
 * what actually makes it read as drawn rather than lit.
 *
 * ### One program, not one per material
 *
 * `customProgramCacheKey` is pinned to a *literal* so every material that shares
 * a shader source also shares a compiled program, instead of three falling back
 * to `onBeforeCompile.toString()` per material. It is deliberately **not** one
 * single string for the whole world: the key three builds is
 * `<base parameters> + customProgramCacheKey`, so two materials that agree on
 * their base parameters and their key get handed the *same* program. Terrain and
 * grass both have no map and no vertex colours, so a shared `'cuteGrade'` would
 * hand the grass the terrain's splat shader. Each distinct *source* therefore
 * gets its own literal — `cuteGrade`, `cuteGrade|terrain`, `cuteGrade|grass` —
 * and materials sharing a source share a program.
 */
export type CuteGradeOptions = {
  /** How far green-ish surfaces are pulled onto the one hero green. */
  hueBias?: number;
  satBoost?: number;
  /** Strength of the three-band posterise on the direct light term. */
  toonMix?: number;
  /** Cool wrap light on silhouettes. Zero on the ground, which has no silhouette. */
  rimStrength?: number;
  rimColor?: number;
  /** Roughness is remapped into this window: no mirrors, no chalk. */
  roughRange?: readonly [number, number];
  /** Program cache key literal — see the note above before changing it. */
  key?: string;
};

const CUTE_GRADE_PARS = /* glsl */ `
uniform float uCuteHueBias;
uniform float uCuteSatBoost;
uniform float uCuteToonMix;
uniform float uCuteRimStrength;
uniform vec3 uCuteRimColor;
uniform vec2 uCuteRoughRange;

// How much this fragment reads as living vegetation. Written by the albedo
// grade and consumed by the specular flatten further down the shader.
float gCuteNatural = 0.0;

// Plain min/max form, deliberately NOT the popular branch-free
// mix( vec4( c.bg, K.wz ), vec4( c.gb, K.xy ), step( c.b, c.g ) ) version.
//
// That version is miscompiled by ANGLE/D3D11 on Intel Arc: the two-component
// swizzles inside the vec4 constructors get crossed, so the wrong branch's
// K component lands in q.z and the function returns 1 - hue. Measured on the
// live page, ground albedo rgb(30,27,3): the swizzle version reported
// hsv(0.851, 0.894, 0.118) and round-tripped to rgb(30,3,27) -- an olive
// meadow rendered violet, and every graded material in the world with it.
// It only showed up in some programs, because whether the driver hits the bad
// path depends on surrounding register pressure (dropping the fog chunk from
// the same shader made it disappear), which is what made it look like a fog
// bug for so long. Keep this arithmetic explicit.
vec3 cuteRgbToHsv( vec3 c ) {
  float cMax = max( c.r, max( c.g, c.b ) );
  float cMin = min( c.r, min( c.g, c.b ) );
  float d = cMax - cMin;

  float h = 0.0;
  if ( d > 1.0e-8 ) {
    if ( cMax == c.r ) {
      h = ( c.g - c.b ) / d;
    } else if ( cMax == c.g ) {
      h = ( c.b - c.r ) / d + 2.0;
    } else {
      h = ( c.r - c.g ) / d + 4.0;
    }
    h = fract( h / 6.0 );
  }

  return vec3( h, d / max( cMax, 1.0e-8 ), cMax );
}

vec3 cuteHsvToRgb( vec3 c ) {
  vec4 K = vec4( 1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0 );
  vec3 p = abs( fract( c.xxx + K.xyz ) * 6.0 - K.www );
  return c.z * mix( K.xxx, clamp( p - K.xxx, 0.0, 1.0 ), c.y );
}
`;

const CUTE_GRADE_ALBEDO = /* glsl */ `
{
  vec3 cuteHsv = cuteRgbToHsv( max( diffuseColor.rgb, vec3( 0.0 ) ) );

  // Distance to the hero green, the short way round the wheel.
  float cuteHueDist = abs( cuteHsv.x - 0.263 );
  cuteHueDist = min( cuteHueDist, 1.0 - cuteHueDist );
  gCuteNatural = smoothstep( 0.05, 0.30, cuteHsv.y ) * ( 1.0 - smoothstep( 0.07, 0.24, cuteHueDist ) );

  float cuteDelta = 0.263 - cuteHsv.x;
  cuteDelta -= floor( cuteDelta + 0.5 );
  cuteHsv.x = fract( cuteHsv.x + cuteDelta * uCuteHueBias * gCuteNatural );

  cuteHsv.y = clamp( cuteHsv.y * mix( 1.0, uCuteSatBoost, 0.30 + 0.70 * gCuteNatural ), 0.0, 0.94 );

  // Nothing neutral: near-grey surfaces get a warm stone cast instead.
  float cuteGrey = 1.0 - smoothstep( 0.02, 0.15, cuteHsv.y );
  cuteHsv.x = mix( cuteHsv.x, 0.085, cuteGrey * 0.70 );
  cuteHsv.y = max( cuteHsv.y, cuteGrey * 0.085 );

  // Lift crushed blacks. Done on a gamma-ish curve so the lift is perceptual
  // rather than a flat linear wash over the whole midtone range.
  float cuteV = sqrt( max( cuteHsv.z, 0.0 ) );
  cuteV = min( smoothstep( 0.02, 1.0, cuteV ) * 0.94 + 0.10, 1.0 );
  cuteHsv.z = cuteV * cuteV;

  diffuseColor.rgb = cuteHsvToRgb( cuteHsv );
}
`;

const CUTE_GRADE_ROUGHNESS = /* glsl */ `
roughnessFactor = mix( uCuteRoughRange.x, uCuteRoughRange.y, clamp( roughnessFactor, 0.0, 1.0 ) );
`;

const CUTE_GRADE_SPECULAR = /* glsl */ `
material.specularColor *= mix( 1.0, 0.16, gCuteNatural );
material.specularF90 *= mix( 1.0, 0.35, gCuteNatural );
`;

const CUTE_GRADE_LIGHT = /* glsl */ `
{
  float cuteLum = dot( reflectedLight.directDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) );
  float cuteT = clamp( cuteLum, 0.0, 1.0 );
  float cuteBand =
      smoothstep( 0.10, 0.26, cuteT ) * 0.36
    + smoothstep( 0.34, 0.50, cuteT ) * 0.32
    + smoothstep( 0.62, 0.80, cuteT ) * 0.32;
  // Ratio form: the band is a target luminance, so highlights above the top
  // band are left alone instead of being crushed by an absolute remap.
  float cuteRatio = clamp( cuteBand / max( cuteT, 1.0e-3 ), 0.45, 1.55 );
  reflectedLight.directDiffuse *= mix( 1.0, cuteRatio, uCuteToonMix );

  float cuteRim = pow( clamp( 1.0 - dot( geometryNormal, geometryViewDir ), 0.0, 1.0 ), 3.0 );
  reflectedLight.indirectDiffuse += uCuteRimColor * ( cuteRim * uCuteRimStrength );
}
`;

/**
 * Installs the grade on a standard material, composing with any patch the caller
 * already set (terrain and grass both bring their own vertex/albedo work).
 */
export function applyCuteGrade(
  material: THREE.MeshStandardMaterial,
  options: CuteGradeOptions = {},
): void {
  const roughRange = options.roughRange ?? [0.55, 0.82];
  const uniforms: Record<string, THREE.IUniform> = {
    uCuteHueBias: { value: options.hueBias ?? 0.55 },
    uCuteSatBoost: { value: options.satBoost ?? 1.45 },
    uCuteToonMix: { value: options.toonMix ?? 0.55 },
    uCuteRimStrength: { value: options.rimStrength ?? 0.35 },
    uCuteRimColor: { value: new THREE.Color(options.rimColor ?? 0xbfe4ff) },
    uCuteRoughRange: { value: new THREE.Vector2(roughRange[0], roughRange[1]) },
  };

  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CUTE_GRADE_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${CUTE_GRADE_ALBEDO}`)
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>\n${CUTE_GRADE_ROUGHNESS}`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>\n${CUTE_GRADE_SPECULAR}`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${CUTE_GRADE_LIGHT}`,
      );
  };

  const key = options.key ?? 'cuteGrade';
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
}

/**
 * Art-directed replacement for the Kenney nature palette, keyed by the kit's own
 * material names.
 *
 * The shipped `baseColorFactor` values are hue-rotated and desaturated — not a
 * colour-space bug on our side, the numbers really are wrong. As authored, the
 * kit renders a mint-turquoise landscape on peach soil:
 *
 * | material     | ships as        | displays as    | used by |
 * |--------------|-----------------|----------------|---------|
 * | `grass`      | 0.17/0.85/0.72  | `#73eddd` teal | 35      |
 * | `leafsGreen` | 0.16/0.79/0.67  | `#70e6d6` teal | 13      |
 * | `leafsDark`  | 0.17/0.65/0.67  | `#72d3d5` cyan | 5       |
 * | `dirt`       | 0.89/0.51/0.34  | `#f2be9e` peach| 19      |
 * | `stone`      | 0.72/0.89/0.91  | `#ddf2f5` ice  | 6       |
 *
 * Every vegetation material is remapped here to a natural green ramp, earth to
 * brown and stone to grey, keeping the kit's flat storybook look but in colours
 * a meadow actually has. Blossoms stay bright — they are the accent the eye is
 * meant to land on.
 *
 * Hex is sRGB; `THREE.Color` converts it into the linear working space that a
 * vertex-colour attribute carries, matching what `baseColorFactor` supplies.
 */
const NATURE_PALETTE: Readonly<Record<string, number>> = {
  // Foliage ramp: ground cover reads lightest, canopies deepen with height.
  grass: 0x8cc63f,
  leafsGreen: 0x66ac3f,
  leafsDark: 0x3f8a4a,
  leafsFall: 0xef8b2c,
  // Bark and cut timber.
  woodBark: 0x8b5a3c,
  woodBarkDark: 0x6b422c,
  wood: 0xc08a4e,
  woodDark: 0x97663a,
  woodInner: 0xdcb887,
  woodBirch: 0xe9e2d2,
  // Worked and broken earth.
  dirt: 0x9c6b45,
  dirtDark: 0x7d5334,
  stone: 0xb6b9bd,
  stoneDark: 0x8d9196,
  // Blossoms and produce — saturated on purpose.
  colorRed: 0xe8544b,
  colorRedDark: 0xc03a33,
  colorPurple: 0x9b6cd4,
  colorYellow: 0xf6c62d,
  colorTan: 0xdfb388,
  corn: 0xe8b447,
};

/**
 * The ten stray `_defaultMat` primitives, which ship on pure white and blow out
 * under the daylight sun. Each is pointed at the palette entry for the surface
 * it actually sits on, so re-grading the palette carries them along instead of
 * leaving nine hardcoded hexes to drift out of sync.
 */
const NATURE_MATERIAL_ALIASES: Readonly<Record<string, keyof typeof NATURE_PALETTE>> = {
  'path_stone/_defaultMat': 'stone',
  'rock_largeB/_defaultMat': 'stone',
  'rock_tallA/_defaultMat': 'stone',
  'rock_tallB/_defaultMat': 'stone',
  'sign/_defaultMat': 'woodDark',
  'tent_smallClosed/_defaultMat': 'woodDark',
  'tree_detailed/_defaultMat': 'woodBark',
  // Mushroom stalks: pale is right, just not paper white.
  'mushroom_red/_defaultMat': 'woodBirch',
  'mushroom_tan/_defaultMat': 'woodBirch',
};

/**
 * Per-model art calls that must *not* apply kit-wide, keyed `model/material`.
 *
 * Wheat reuses `woodInner`, the kit's pale cut-timber cream. That is correct on
 * a log's end grain but a whole field of it reads as white plastic sticks, so
 * the crop — and only the crop — is warmed to harvest gold.
 */
const NATURE_MATERIAL_OVERRIDES: Readonly<Record<string, number>> = {
  'crops_wheatStageB/woodInner': 0xd8a53c,
  'crops_wheatStageB/_defaultMat': 0xc08f2e,
};

/** Lazily converted so each colour costs one sRGB -> linear conversion. */
const colorCache = new Map<number, THREE.Color>();

function cached(hex: number): THREE.Color {
  let color = colorCache.get(hex);
  if (!color) {
    color = new THREE.Color(hex);
    colorCache.set(hex, color);
  }
  return color;
}

/**
 * Resolves a nature material to its graded colour, most specific first:
 * per-model override, then stray-primitive alias, then the kit-wide palette.
 * Returns undefined for anything unmapped, leaving the GLB's own colour intact.
 */
function nativeMaterialColor(modelId: string, materialName: string): THREE.Color | undefined {
  const key = `${modelId}/${materialName}`;
  const override = NATURE_MATERIAL_OVERRIDES[key];
  if (override !== undefined) return cached(override);

  const alias = NATURE_MATERIAL_ALIASES[key];
  if (alias !== undefined) return cached(NATURE_PALETTE[alias]);

  const palette = NATURE_PALETTE[materialName];
  return palette === undefined ? undefined : cached(palette);
}

/**
 * Wraps a procedural `BufferGeometry` as a colour-baked `ModelAsset`.
 *
 * Structures with no CC0 source (barns, silos, windmills — see ASSETS.md) are
 * authored from primitives and then flow through exactly the same batching path
 * as the Kenney kit, so they cost no extra draw call and no extra material.
 */
export function assetFromGeometry(
  id: string,
  geometry: THREE.BufferGeometry,
  colorHex: number,
): ModelAsset {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const index = geometry.getIndex();
  // `THREE.Color` converts sRGB hex into the linear working space, matching the
  // `baseColorFactor` values the Kenney materials already carry.
  const color = new THREE.Color(colorHex);

  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }

  const indices = index
    ? Uint32Array.from({ length: index.count }, (_, i) => index.getX(i))
    : Uint32Array.from({ length: position.count }, (_, i) => i);

  geometry.computeBoundingBox();
  const box = geometry.boundingBox as THREE.Box3;

  const asset: ModelAsset = {
    id,
    kit: 'nature',
    position: Float32Array.from(position.array),
    normal: normal ? Float32Array.from(normal.array) : new Float32Array(position.count * 3),
    color: colors,
    uv: null,
    index: indices,
    // Vertex-coloured, so there is no atlas cell to classify and no kit shader
    // to feed. Procedural venue shells carry their own palette.
    surface: null,
    triangles: indices.length / 3,
    size: box.max.clone().sub(box.min),
    min: box.min.clone(),
  };
  geometry.dispose();
  return asset;
}

/**
 * Concatenates placed `ModelAsset`s into a single geometry.
 *
 * This is the whole draw-call strategy: a chunk of meadow with 300 props, or a
 * city block with 8 buildings, ends up as one mesh. `THREE.InstancedMesh` would
 * save memory but cannot be culled per instance, and these models are tiny
 * (16-5246 triangles), so merging wins on the metric that is actually budgeted.
 */
export class GeometryBatch {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly extras: number[] = [];
  private readonly traits: number[] = [];
  private readonly indices: number[] = [];
  private vertexCount = 0;
  private triangleCount = 0;
  private readonly traited = { roof: 0, wall: 0, plain: 0 };

  private readonly normalMatrix = new THREE.Matrix3();
  private readonly vector = new THREE.Vector3();

  constructor(private readonly mode: 'color' | 'uv') {}

  get triangles(): number {
    return this.triangleCount;
  }

  get isEmpty(): boolean {
    return this.triangleCount === 0;
  }

  /**
   * Vertices of traited adds by role.
   *
   * Published rather than kept private because "the classifier found no wall on
   * this kit" is silent otherwise: the buildings still render, still batch and
   * still pass every budget row — they simply keep the atlas colour, which looks
   * exactly like a material that has not been tuned yet. `plain` is windows,
   * doors and trim and is *supposed* to be large.
   */
  get traitedVertices(): { roof: number; wall: number; plain: number } {
    return { ...this.traited };
  }

  /**
   * `trait` is what turns a model into a *building*: without it the geometry
   * renders exactly as the kit authored it. Street furniture, planters and the
   * skyline backdrop pass nothing and are therefore untouched by the roof and
   * wall shader, which is what stops a tree's canopy — the dominant up-facing
   * surface of its model — from being shingled.
   */
  add(asset: ModelAsset, matrix: THREE.Matrix4, trait?: KitTrait): void {
    const extra = this.mode === 'color' ? asset.color : asset.uv;
    if (!extra) {
      throw new Error(`Asset "${asset.id}" has no ${this.mode} data for this batch`);
    }

    this.normalMatrix.getNormalMatrix(matrix);
    const base = this.vertexCount;
    const count = asset.position.length / 3;

    for (let i = 0; i < count; i += 1) {
      this.vector
        .set(asset.position[i * 3], asset.position[i * 3 + 1], asset.position[i * 3 + 2])
        .applyMatrix4(matrix);
      this.positions.push(this.vector.x, this.vector.y, this.vector.z);

      this.vector
        .set(asset.normal[i * 3], asset.normal[i * 3 + 1], asset.normal[i * 3 + 2])
        .applyMatrix3(this.normalMatrix)
        .normalize();
      this.normals.push(this.vector.x, this.vector.y, this.vector.z);
    }

    if (this.mode === 'color') {
      for (let i = 0; i < count * 3; i += 1) this.extras.push(extra[i]);
    } else {
      for (let i = 0; i < count * 2; i += 1) this.extras.push(extra[i]);

      // Always written, even for un-traited adds: one material draws the whole
      // batch, so every vertex in it has to carry the attribute the program
      // declares. Role 0 is the "leave this alone" path.
      const surface = trait ? asset.surface : null;
      for (let i = 0; i < count; i += 1) {
        const role = surface ? surface[i] : 0;
        if (role === ROLE_ROOF) {
          this.traits.push(ROLE_ROOF, trait!.roof);
          this.traited.roof += 1;
        } else if (role === ROLE_WALL) {
          this.traits.push(ROLE_WALL, trait!.wall);
          this.traited.wall += 1;
        } else {
          this.traits.push(0, 0);
          if (trait) this.traited.plain += 1;
        }
      }
    }

    for (let i = 0; i < asset.index.length; i += 1) {
      this.indices.push(base + asset.index[i]);
    }

    this.vertexCount += count;
    this.triangleCount += asset.triangles;
  }

  /** Returns null when nothing was added, so callers can skip empty chunks. */
  build(): THREE.BufferGeometry | null {
    if (this.triangleCount === 0) return null;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Float32Array.from(this.positions), 3),
    );
    geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(this.normals), 3));
    if (this.mode === 'color') {
      geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(this.extras), 3));
    } else {
      geometry.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(this.extras), 2));
      geometry.setAttribute(
        'kitTrait',
        new THREE.BufferAttribute(Float32Array.from(this.traits), 2),
      );
    }
    geometry.setIndex(
      new THREE.BufferAttribute(
        this.vertexCount > 65535 ? Uint32Array.from(this.indices) : Uint16Array.from(this.indices),
        1,
      ),
    );
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

/** Loads Kenney GLBs once and hands out bake-ready geometry plus per-kit materials. */
export class AssetLibrary {
  private readonly loader: GLTFLoader;
  private readonly assets = new Map<string, ModelAsset>();
  private readonly materials = new Map<KitId, THREE.MeshStandardMaterial>();
  private readonly atlases = new Map<KitId, THREE.Texture>();
  private readonly missing = new Set<string>();

  constructor(loadingManager?: THREE.LoadingManager) {
    this.loader = new GLTFLoader(loadingManager);
  }

  /** Ids that failed to load — surfaced through diagnostics rather than swallowed. */
  get missingIds(): string[] {
    return [...this.missing];
  }

  async load(kit: KitId, ids: readonly string[]): Promise<void> {
    const unique = [...new Set(ids)];
    await Promise.all(unique.map((id) => this.loadOne(kit, id)));
  }

  get(kit: KitId, id: string): ModelAsset | null {
    return this.assets.get(`${kit}/${id}`) ?? null;
  }

  /** Throws for ids the caller declared but never loaded — a placement bug, not data. */
  require(kit: KitId, id: string): ModelAsset {
    const asset = this.get(kit, id);
    if (!asset) throw new Error(`Model "${kit}/${id}" was never loaded`);
    return asset;
  }

  material(kit: KitId): THREE.MeshStandardMaterial {
    const existing = this.materials.get(kit);
    if (existing) return existing;

    const material = usesVertexColor(kit)
      ? new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.86,
          metalness: 0,
          dithering: true,
        })
      : new THREE.MeshStandardMaterial({
          map: this.atlases.get(kit) ?? null,
          roughness: 0.74,
          metalness: 0,
          dithering: true,
        });
    material.name = `kit-${kit}`;
    // Props and buildings speak the same language as the ground. Vegetation runs
    // the full grade; the city kits keep a little more of their own roughness so
    // brick and glass do not all read as the same matte plastic.
    applyCuteGrade(
      material,
      usesVertexColor(kit)
        ? { rimStrength: 0.35, roughRange: [0.58, 0.84] }
        : {
            toonMix: 0.42,
            rimStrength: 0.26,
            satBoost: 1.28,
            roughRange: [0.42, 0.86],
            // The kit patch adds an attribute and three varyings on top of the
            // grade, so its source is a different program from the plain grade
            // and must not share the plain grade's cache key.
            key: 'cuteGrade|kit',
          },
    );
    if (!usesVertexColor(kit)) applyKitSurfaces(material);
    this.materials.set(kit, material);
    return material;
  }

  dispose(): void {
    for (const material of this.materials.values()) material.dispose();
    for (const atlas of this.atlases.values()) atlas.dispose();
    this.materials.clear();
    this.atlases.clear();
    this.assets.clear();
  }

  private async loadOne(kit: KitId, id: string): Promise<void> {
    const key = `${kit}/${id}`;
    if (this.assets.has(key)) return;

    try {
      const gltf = await this.loader.loadAsync(`${MODEL_ROOT}/${kit}/${id}.glb`);
      this.assets.set(key, this.bake(kit, id, gltf.scene));
    } catch (error) {
      this.missing.add(key);
      console.warn(`Model "${key}" failed to load; it will be skipped.`, error);
    }
  }

  private bake(kit: KitId, id: string, root: THREE.Object3D): ModelAsset {
    const wantsColor = usesVertexColor(kit);
    const positions: number[] = [];
    const normals: number[] = [];
    const extras: number[] = [];
    const indices: number[] = [];
    let vertexCount = 0;
    let triangles = 0;

    const matrix = new THREE.Matrix4();
    const normalMatrix = new THREE.Matrix3();
    const vector = new THREE.Vector3();
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

    root.updateMatrixWorld(true);
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;

      const geometry = mesh.geometry;
      const material = (
        Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
      ) as THREE.MeshStandardMaterial;

      // Every model in a city kit embeds its own copy of the shared atlas; keep
      // the first and let the rest be disposed, so the kit costs one texture.
      if (!wantsColor && material.map) {
        if (!this.atlases.has(kit)) {
          this.atlases.set(kit, material.map);
        } else if (this.atlases.get(kit) !== material.map) {
          material.map.dispose();
        }
      }

      const bakedColor =
        (wantsColor ? nativeMaterialColor(id, material.name) : undefined) ?? material.color;

      matrix.copy(mesh.matrixWorld);
      normalMatrix.getNormalMatrix(matrix);

      const position = geometry.getAttribute('position');
      const normal = geometry.getAttribute('normal');
      const uv = geometry.getAttribute('uv');
      const base = vertexCount;

      for (let i = 0; i < position.count; i += 1) {
        vector.set(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(matrix);
        positions.push(vector.x, vector.y, vector.z);
        min.min(vector);
        max.max(vector);

        if (normal) {
          vector
            .set(normal.getX(i), normal.getY(i), normal.getZ(i))
            .applyMatrix3(normalMatrix)
            .normalize();
          normals.push(vector.x, vector.y, vector.z);
        } else {
          normals.push(0, 1, 0);
        }

        if (wantsColor) {
          // `material.color` is already in the linear working space, which is
          // exactly what a vertex-colour attribute is expected to carry.
          extras.push(bakedColor.r, bakedColor.g, bakedColor.b);
        } else if (uv) {
          extras.push(uv.getX(i), uv.getY(i));
        } else {
          extras.push(0, 0);
        }
      }

      const index = geometry.getIndex();
      if (index) {
        for (let i = 0; i < index.count; i += 1) indices.push(base + index.getX(i));
        triangles += index.count / 3;
      } else {
        for (let i = 0; i < position.count; i += 1) indices.push(base + i);
        triangles += position.count / 3;
      }

      vertexCount += position.count;
      geometry.dispose();
    });

    if (vertexCount === 0) {
      throw new Error(`Model "${kit}/${id}" contained no meshes`);
    }

    const position = Float32Array.from(positions);
    const normal = Float32Array.from(normals);
    const uv = wantsColor ? null : Float32Array.from(extras);
    const index = Uint32Array.from(indices);

    return {
      id,
      kit,
      position,
      normal,
      color: wantsColor ? Float32Array.from(extras) : null,
      uv,
      index,
      surface: uv ? classifyKitSurfaces(position, normal, uv, index) : null,
      triangles,
      size: max.clone().sub(min),
      min: min.clone(),
    };
  }
}
