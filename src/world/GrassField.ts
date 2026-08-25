import * as THREE from 'three';
import { isMobileViewport } from '../core/device';
import { createSeededRandom } from '../utils/random';
import { applyCuteGrade } from './AssetLibrary';
import { insideBuilding } from './BuildingFootprints';
import { clamp01 } from './noise';
import type { Terrain } from './Terrain';
import { WORLD, drynessAt } from './worldMap';

/**
 * Real grass.
 *
 * Until now the meadow was a texture: a photoscanned lawn painted onto a
 * heightfield, which from a chase camera 8 units up reads as lino. This adds the
 * layer the ground was missing — individual blades near the player, clump cards
 * further out, blossoms threaded through both — sized against the characters and
 * kept inside a hard triangle ceiling.
 *
 * ### Shape of the system
 *
 * Three concentric rings, each one `InstancedBufferGeometry` and therefore one
 * draw call. Not `THREE.InstancedMesh` (WORLD_STANDARDS 6.3 rule 5): that type
 * owns a `mat4` per instance, 64 bytes to say what 13 floats say here, and it
 * hides the per-instance attributes the wind and the colour ramp need.
 *
 * | ring | radius   | primitive               | why                                |
 * |------|----------|-------------------------|------------------------------------|
 * | 0    | 0-26     | 5-triangle tapered blade| you can see individual blades       |
 * | 1    | 21-56    | same blade, 1.4x larger | silhouette still reads, half density|
 * | 2    | 52-110   | alpha-tested clump card | 2 triangles for a whole tuft        |
 * | -    | beyond   | nothing                 | terrain grade carries it            |
 *
 * ### Placement is world-anchored, not player-anchored
 *
 * Instances are generated per fixed world cell, seeded by the cell's integer
 * coordinates, so a blade is at the same place whichever direction you walk in
 * from. A player-local scatter is far cheaper and completely unusable: the whole
 * field slides with you.
 *
 * Rings rebuild only when the focus has drifted past their own threshold (8 / 16
 * / 32 units) and at most one ring rebuilds per frame, so the cost is a ~1.5ms
 * buffer refill roughly every two seconds of walking rather than every frame.
 *
 * ### Rules this obeys
 *
 * - `castShadow` false, `receiveShadow` true. Shadow-casting grass doubles the
 *   triangle cost for a shadow map that resolves to noise at this blade width.
 * - `transparent` is **false**. Alpha-tested cards only — sorted transparency in
 *   a field of 4,400 quads is a correctness problem and a fill-rate problem.
 * - `boundingSphere` is written by hand on every rebuild. An
 *   `InstancedBufferGeometry` whose base geometry is a 0.3-unit blade computes a
 *   0.3-unit bounding sphere at the origin, and the entire field gets culled.
 * - Wind is a deterministic function of `uTime` and per-instance phase, and is
 *   switched off entirely under reduced motion so `--freeze` captures are stable.
 */

/** Reference silhouette: Bubu is 1.25 to the crown, 1.40 to the ear tips. */
const CHARACTER_HEIGHT = 1.4;

/**
 * WORLD_STANDARDS 1.6 vegetation table: 0.13-0.24 x CHARACTER_HEIGHT.
 * Deliberately shorter than the kit's tufts (0.16-0.30x) so the two layers read
 * as one ground cover rather than as two competing scales.
 */
const BLADE_HEIGHT_MIN = CHARACTER_HEIGHT * 0.13;
const BLADE_HEIGHT_MAX = CHARACTER_HEIGHT * 0.24;

/** ART_BIBLE 6 palette. */
const DEEP_LEAF = 0x4f9e44;
const CUTE_GRASS = 0x8cd264;
const MEADOW_GOLD = 0xc9d96a;
const BLOOM_HUES = [0xf7b2c1, 0xffd866, 0xc6b6f0, 0xfff8f0] as const;

/** Below this much grass in the splat mask, nothing grows: road, pavement, tilled soil. */
const GRASS_MASK_FLOOR = 0.42;

type RingSpec = {
  id: string;
  /** Stream seed; distinct per ring so rings do not stack blades on each other. */
  seed: number;
  inner: number;
  outer: number;
  /** World cell the placement RNG is keyed to. Smaller = less wasted sampling. */
  cellSize: number;
  /** Candidate points drawn per cell, before rejection. */
  perCell: number;
  /** Hard instance ceiling — this is what makes the triangle budget a promise. */
  capacity: number;
  heightMin: number;
  heightMax: number;
  /** Half-width at the blade's base, world units. */
  widthMin: number;
  widthMax: number;
  bloomChance: number;
  card: boolean;
  /** Focus drift, in world units, that forces a rebuild. */
  rebuildDistance: number;
};

const DESKTOP_RINGS: readonly RingSpec[] = [
  {
    id: 'near',
    seed: 9311,
    inner: 0,
    outer: 26,
    cellSize: 8,
    perCell: 420,
    capacity: 13600,
    heightMin: BLADE_HEIGHT_MIN,
    heightMax: BLADE_HEIGHT_MAX,
    widthMin: 0.024,
    widthMax: 0.034,
    bloomChance: 0.14,
    card: false,
    rebuildDistance: 8,
  },
  {
    id: 'mid',
    seed: 9337,
    inner: 21,
    outer: 56,
    cellSize: 16,
    perCell: 175,
    capacity: 5600,
    heightMin: BLADE_HEIGHT_MAX * 0.85,
    heightMax: BLADE_HEIGHT_MAX * 1.45,
    widthMin: 0.038,
    widthMax: 0.058,
    bloomChance: 0.055,
    card: false,
    rebuildDistance: 16,
  },
  {
    id: 'far',
    seed: 9371,
    inner: 52,
    outer: 110,
    cellSize: 32,
    perCell: 160,
    capacity: 4400,
    heightMin: 0.34,
    heightMax: 0.62,
    widthMin: 0.36,
    widthMax: 0.6,
    bloomChance: 0,
    card: true,
    rebuildDistance: 32,
  },
];

/**
 * Mobile drops ring 2 entirely — WORLD_STANDARDS 6.2 budgets grass rings 0 and 1
 * only — and pulls the other two in to 60% radius at under half the density.
 */
const MOBILE_RINGS: readonly RingSpec[] = [
  { ...DESKTOP_RINGS[0], outer: 16, perCell: 200, capacity: 5700, rebuildDistance: 6 },
  { ...DESKTOP_RINGS[1], inner: 13, outer: 34, perCell: 92, capacity: 1560, rebuildDistance: 12 },
];

export type GrassFieldOptions = {
  /** Multiplies every ring's instance ceiling. 1 desktop; ~0.45 is the mobile row. */
  density?: number;
  /** Force the mobile ring set instead of sniffing the viewport. */
  mobile?: boolean;
};

export type GrassUpdateContext = {
  /** Frame time in seconds. Omit and the wind stays still — see `update`. */
  elapsed?: number;
  reducedMotion?: boolean;
};

/** Shape published on `WorldStats.grass` (WORLD_STANDARDS 5.3). */
export type GrassStats = {
  instances: number;
  visibleTiles: number;
  drawCalls: number;
  triangles: number;
  density: number;
  /**
   * Blades the building gate refused on the last rebuild of each resident ring.
   *
   * Published because the alternative is inferring it: a capture that shows grass
   * indoors and a capture that shows a room the meadow never reached look the
   * same from the outside, and the instance count alone cannot tell them apart.
   * Zero here while `footprints` is non-zero means the gate ran against an empty
   * registry — the ordering bug this whole module exists to prevent.
   */
  blockedByBuilding: number;
};

export type GrassField = {
  group: THREE.Group;
  /**
   * Re-centres the field on `focus` and advances the wind.
   *
   * Wind only runs when `context.elapsed` is supplied and reduced motion is off.
   * The default is deliberately motionless: an un-wired `update` that quietly
   * animated off `performance.now()` would make every `--freeze` capture differ
   * from the last one, and a flaky baseline is worse than a still meadow.
   */
  update(focus: THREE.Vector3, context?: GrassUpdateContext): void;
  /**
   * Marks every ring stale so the next `update` re-lays it.
   *
   * Needed because the field is seeded in the `Terrain` constructor, which runs
   * before a single building exists — the rings built at that moment cannot know
   * about a town hall that has not been placed yet, and `refresh` skips any ring
   * whose focus has not drifted past its rebuild distance. Without this, the
   * blades planted through the floor at world-build time stay there for as long
   * as the player never walks far enough away to trigger a natural rebuild.
   */
  invalidate(): void;
  getStats(): GrassStats;
  dispose(): void;
};

type Ring = {
  spec: RingSpec;
  geometry: THREE.InstancedBufferGeometry;
  mesh: THREE.Mesh;
  origin: THREE.InstancedBufferAttribute;
  orient: THREE.InstancedBufferAttribute;
  vary: THREE.InstancedBufferAttribute;
  kind: THREE.InstancedBufferAttribute;
  trianglesPerInstance: number;
  centerX: number;
  centerZ: number;
  built: boolean;
  count: number;
  cells: number;
  /** Candidates `insideBuilding` rejected the last time this ring was filled. */
  blocked: number;
};

/**
 * Integer hash for the per-cell RNG seed.
 *
 * Not a random source — a deterministic address. Every actual random draw goes
 * through `createSeededRandom`, per the determinism rule; this only decides
 * which stream a given world cell reads from.
 */
function cellSeed(stream: number, ci: number, cj: number): number {
  let h = (stream ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (ci + 0x7f4a7c15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (cj + 0xc2b2ae35), 0xc2b2ae35) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

/**
 * A tapered blade: 7 vertices, 5 triangles, authored in a unit box so one
 * instance attribute can scale it to any height and width.
 *
 * `position.x` is a signed half-width factor and `position.y` is the height
 * fraction, which is why the vertex shader can bend it without a skeleton.
 */
function createBladeGeometry(): THREE.BufferGeometry {
  const profile: readonly [number, number][] = [
    [1.0, 0.0],
    [0.72, 0.42],
    [0.4, 0.76],
    [0.0, 1.0],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  for (const [halfWidth, t] of profile) {
    for (const side of [-1, 1]) {
      positions.push(halfWidth * side, t, 0);
      uvs.push(side * 0.5 + 0.5, t);
      normals.push(0, 0, 1);
      // The tip is a single point; do not emit it twice.
      if (halfWidth === 0) break;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);
  return geometry;
}

/** A single quad; the tuft silhouette is cut out of it by `alphaTest`. */
function createCardGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3),
  );
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  geometry.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3),
  );
  geometry.setIndex([0, 1, 2, 1, 3, 2]);
  return geometry;
}

const GRASS_VERTEX_PARS = /* glsl */ `
attribute vec3 iOrigin;
attribute vec4 iOrient;   // cos(yaw), sin(yaw), height, half-width
attribute vec4 iVary;     // hue jitter, dryness, wind phase, resting bend
attribute vec2 iKind;     // 0 blade / 1 bloom / 2 card, bloom colour index

uniform float uTime;
uniform float uWind;

// Packed into two interpolators rather than six scalars. Same data, a third of
// the varying slots, and no dangling single-float varyings for the driver to
// pack badly.
varying vec4 vGrassA;   // height along blade, side u, hue jitter, dryness
varying vec2 vGrassB;   // kind (0 blade / 1 bloom / 2 card), bloom colour index

#define vGrassT     vGrassA.x
#define vGrassSide  vGrassA.y
#define vGrassHue   vGrassA.z
#define vGrassDry   vGrassA.w
#define vGrassKind  vGrassB.x
#define vGrassBloom vGrassB.y

vec3 gGrassPosition;
vec3 gGrassNormal;

void grassCompute() {
  float t = position.y;
  float kind = iKind.x;
  float bloom = step( 0.5, kind ) * ( 1.0 - step( 1.5, kind ) );
  float card = step( 1.5, kind );

  // A bloom is the same blade fattened toward the tip, so a wildflower costs no
  // extra geometry, no extra draw call and no second code path.
  //
  // It does need to stand above the sward. Measured on the live page: at plain
  // blade height the four bloom hues covered ~470 screen pixels of a 1280x720
  // meadow frame -- present in the buffer, invisible to a player. Stem and head
  // both scale, and the head profile stays wide.
  float height = iOrient.z * mix( 1.0, 1.5, bloom );
  float halfWidth = iOrient.w * mix( 1.0, 1.35, bloom );

  float widthProfile = mix( 1.0, mix( 0.7, 3.1, smoothstep( 0.42, 0.86, t ) ), bloom );
  vec3 local = vec3( position.x * halfWidth * widthProfile, t * height, 0.0 );

  // Two bands: a fast per-blade sway and a slow travelling gust, both pure
  // functions of world position and phase, so there is no state to desync.
  float sway = sin( uTime * 1.7 + iVary.z + iOrigin.x * 0.31 + iOrigin.z * 0.24 );
  float gust = sin( uTime * 0.41 + iOrigin.x * 0.019 + iOrigin.z * 0.015 ) * 0.5 + 0.5;
  float lean = ( iVary.w + sway * uWind * ( 0.22 + 0.78 * gust ) * ( 1.0 - card * 0.7 ) ) * t * t;
  local.z += lean * height;
  // Shorten as it leans so a bent blade keeps roughly its own arc length.
  local.y -= lean * lean * height * 0.32;

  float c = iOrient.x;
  float s = iOrient.y;
  gGrassPosition = vec3( local.x * c - local.z * s, local.y, local.x * s + local.z * c ) + iOrigin;

  // Heavily up-biased: a field of blades has to shade as one soft mass, not as
  // ten thousand separately lit slivers. The fragment stage un-flips it on back
  // faces so a double-sided blade is never lit from underneath.
  vec3 n = normalize( vec3( position.x * 0.55, 1.25, -0.85 ) );
  gGrassNormal = vec3( n.x * c - n.z * s, n.y, n.x * s + n.z * c );

  vGrassA = vec4( t, uv.x, iVary.x, iVary.y );
  vGrassB = vec2( kind, iKind.y );
}
`;

const GRASS_FRAGMENT_PARS = /* glsl */ `
uniform vec3 uBaseColor;
uniform vec3 uTipColor;
uniform vec3 uDryColor;
uniform vec3 uBloomA;
uniform vec3 uBloomB;
uniform vec3 uBloomC;
uniform vec3 uBloomD;

// Layout mirrors GRASS_VERTEX_PARS; keep the two in step.
varying vec4 vGrassA;
varying vec2 vGrassB;

#define vGrassT     vGrassA.x
#define vGrassSide  vGrassA.y
#define vGrassHue   vGrassA.z
#define vGrassDry   vGrassA.w
#define vGrassKind  vGrassB.x
#define vGrassBloom vGrassB.y
`;

const GRASS_FRAGMENT_MAP = /* glsl */ `
float grassCard = step( 1.5, vGrassKind );
float grassBloom = step( 0.5, vGrassKind ) * ( 1.0 - grassCard );

if ( grassCard > 0.5 ) {
  // Three tapered blades cut out of one quad. Procedural, so a whole LOD tier
  // costs zero texture memory and zero extra binds.
  float alpha = 0.0;
  for ( int i = 0; i < 3; i ++ ) {
    float fi = float( i );
    float centre = 0.26 + fi * 0.24;
    float sweep = ( fi - 1.0 ) * 0.17;
    float halfW = ( 0.095 - fi * 0.014 ) * ( 1.0 - vGrassT * 0.9 );
    float d = abs( vGrassSide - ( centre + sweep * vGrassT * vGrassT ) );
    alpha = max( alpha, step( d, halfW ) );
  }
  diffuseColor.a *= alpha;
}

vec3 grassColor = mix( uBaseColor, uTipColor, smoothstep( 0.05, 0.95, vGrassT ) );
grassColor = mix( grassColor, uDryColor, clamp( vGrassDry, 0.0, 1.0 ) * 0.6 );
// +/-15% per-blade hue jitter, weighted so it reads as hue rather than brightness.
grassColor *= vec3(
  1.0 - vGrassHue * 0.16,
  1.0 + vGrassHue * 0.07,
  1.0 - vGrassHue * 0.22 );

if ( grassBloom > 0.5 ) {
  vec3 head = uBloomA;
  if ( vGrassBloom > 2.5 ) head = uBloomD;
  else if ( vGrassBloom > 1.5 ) head = uBloomC;
  else if ( vGrassBloom > 0.5 ) head = uBloomB;
  // Starts lower and saturates sooner, so the head is a solid block of its own
  // hue instead of a green blade with a tinted tip. Colour count is the point.
  grassColor = mix( grassColor, head, smoothstep( 0.34, 0.58, vGrassT ) );
}

// Darken toward the root. This one line is what turns a field of lit spikes
// into something that reads as depth between the blades.
grassColor *= mix( 0.5, 1.0, smoothstep( 0.0, 0.38, vGrassT ) );

diffuseColor.rgb *= grassColor;
`;

const GRASS_FRAGMENT_LIGHT = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
{
  // Cheap translucency: blades facing away from the sun still glow when the sun
  // is behind them, which is most of what makes real grass read as thin.
  vec3 grassSunDir = normalize( directionalLights[ 0 ].direction );
  float grassTrans = pow( clamp( - dot( grassSunDir, geometryViewDir ), 0.0, 1.0 ), 3.0 );
  reflectedLight.directDiffuse +=
    directionalLights[ 0 ].color * ( grassTrans * vGrassT * 0.25 ) * diffuseColor.rgb;
}
#endif
`;

/**
 * Builds the grass field around `terrain`.
 *
 * The terrain is the authority on both questions grass has to ask — how high is
 * the ground here, and is this ground even grass — so it is the only dependency.
 */
export function buildGrassField(terrain: Terrain, options: GrassFieldOptions = {}): GrassField {
  const mobile = options.mobile ?? isMobileViewport();
  const density = options.density ?? 1;
  const specs = mobile ? MOBILE_RINGS : DESKTOP_RINGS;

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uWind: { value: 0 },
    uBaseColor: { value: new THREE.Color(DEEP_LEAF) },
    uTipColor: { value: new THREE.Color(CUTE_GRASS) },
    uDryColor: { value: new THREE.Color(MEADOW_GOLD) },
    uBloomA: { value: new THREE.Color(BLOOM_HUES[0]) },
    uBloomB: { value: new THREE.Color(BLOOM_HUES[1]) },
    uBloomC: { value: new THREE.Color(BLOOM_HUES[2]) },
    uBloomD: { value: new THREE.Color(BLOOM_HUES[3]) },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    metalness: 0,
    side: THREE.DoubleSide,
    // Cards only; blades always write alpha 1. `transparent` stays false.
    alphaTest: 0.35,
    dithering: true,
  });
  material.name = 'grass';
  material.alphaToCoverage = true;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GRASS_VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', 'grassCompute();\nvec3 objectNormal = gGrassNormal;')
      .replace('#include <begin_vertex>', 'vec3 transformed = gGrassPosition;');

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GRASS_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', GRASS_FRAGMENT_MAP)
      // DOUBLE_SIDED flips the interpolated normal on back faces, which would
      // light half the field from below. The blade normal is up-biased by
      // construction, so undoing the flip is exactly a sign test.
      .replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\nnormal = normal.y < 0.0 ? -normal : normal;',
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${GRASS_FRAGMENT_LIGHT}`,
      );
  };
  applyCuteGrade(material, {
    // Already authored on the palette, so the grade only has to hold the line.
    satBoost: 1.2,
    hueBias: 0.35,
    toonMix: 0.5,
    rimStrength: 0.22,
    roughRange: [0.68, 0.92],
    key: 'cuteGrade|grass',
  });

  const bladeBase = createBladeGeometry();
  const cardBase = createCardGeometry();

  const group = new THREE.Group();
  group.name = 'grass-field';
  const rings: Ring[] = [];

  for (const spec of specs) {
    const capacity = Math.max(64, Math.round(spec.capacity * density));
    const base = spec.card ? cardBase : bladeBase;
    const geometry = new THREE.InstancedBufferGeometry();
    // Cloned rather than shared: two geometries pointing at one attribute would
    // free the same GPU buffer twice on dispose.
    for (const name of ['position', 'uv', 'normal'] as const) {
      geometry.setAttribute(name, (base.getAttribute(name) as THREE.BufferAttribute).clone());
    }
    geometry.setIndex((base.getIndex() as THREE.BufferAttribute).clone());
    geometry.instanceCount = 0;

    const make = (size: number): THREE.InstancedBufferAttribute => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
      attribute.setUsage(THREE.DynamicDrawUsage);
      return attribute;
    };
    const origin = make(3);
    const orient = make(4);
    const vary = make(4);
    const kind = make(2);
    geometry.setAttribute('iOrigin', origin);
    geometry.setAttribute('iOrient', orient);
    geometry.setAttribute('iVary', vary);
    geometry.setAttribute('iKind', kind);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `grass-${spec.id}`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    // Ring 0 always renders: it is a disc centred on the camera, so culling it
    // saves nothing, and it is the object whose onBeforeRender drives rebuilds.
    mesh.frustumCulled = spec.inner > 0;
    mesh.renderOrder = 1;
    group.add(mesh);

    rings.push({
      spec: { ...spec, capacity },
      geometry,
      mesh,
      origin,
      orient,
      vary,
      kind,
      trianglesPerInstance: spec.card ? 2 : 5,
      centerX: Number.NaN,
      centerZ: Number.NaN,
      built: false,
      count: 0,
      cells: 0,
      blocked: 0,
    });
  }

  bladeBase.dispose();
  cardBase.dispose();

  // --- Placement ------------------------------------------------------------

  /**
   * Dryness 0..1 on the same low-frequency grid the terrain's macro variation
   * map uses, baked once at construction.
   *
   * It reads `drynessAt` directly rather than decoding the variation texture:
   * that texture's red channel is `lerp(0.72, 1.06, dryness) * 0.5`, an encoding
   * owned by `worldMap.ts` that this file has no business knowing. One 128x128
   * bake is 16k noise evaluations once, against three noise octaves per blade per
   * rebuild — and the grass now dries out with the ground whatever the ground's
   * tint range is retuned to.
   */
  const drynessResolution = WORLD.variationResolution;
  const drynessGrid = new Float32Array(drynessResolution * drynessResolution);
  {
    const step = WORLD.size / drynessResolution;
    for (let row = 0; row < drynessResolution; row += 1) {
      const z = -WORLD.half + (row + 0.5) * step;
      for (let column = 0; column < drynessResolution; column += 1) {
        const x = -WORLD.half + (column + 0.5) * step;
        drynessGrid[row * drynessResolution + column] = clamp01(drynessAt(x, z) * 0.5 + 0.5);
      }
    }
  }

  const drynessLookup = (x: number, z: number): number => {
    const column = THREE.MathUtils.clamp(
      Math.floor(((x + WORLD.half) / WORLD.size) * drynessResolution),
      0,
      drynessResolution - 1,
    );
    const row = THREE.MathUtils.clamp(
      Math.floor(((z + WORLD.half) / WORLD.size) * drynessResolution),
      0,
      drynessResolution - 1,
    );
    return drynessGrid[row * drynessResolution + column];
  };

  const limit = WORLD.playableHalf;

  const fillRing = (ring: Ring, focusX: number, focusZ: number): void => {
    const spec = ring.spec;
    const cell = spec.cellSize;
    const inner2 = spec.inner * spec.inner;
    const outer2 = spec.outer * spec.outer;
    const origin = ring.origin.array as Float32Array;
    const orient = ring.orient.array as Float32Array;
    const vary = ring.vary.array as Float32Array;
    const kind = ring.kind.array as Float32Array;

    const minI = Math.floor((focusX - spec.outer) / cell);
    const maxI = Math.floor((focusX + spec.outer) / cell);
    const minJ = Math.floor((focusZ - spec.outer) / cell);
    const maxJ = Math.floor((focusZ + spec.outer) / cell);

    let count = 0;
    let cells = 0;
    let blocked = 0;

    outer: for (let cj = minJ; cj <= maxJ; cj += 1) {
      for (let ci = minI; ci <= maxI; ci += 1) {
        const random = createSeededRandom(cellSeed(spec.seed, ci, cj));
        cells += 1;
        for (let k = 0; k < spec.perCell; k += 1) {
          // The two placement rolls are always drawn so a cell's layout never
          // depends on the ring it happens to be sampled by; the appearance
          // rolls below are only drawn for candidates that survive, which is
          // where the rebuild cost actually goes.
          const x = (ci + random()) * cell;
          const z = (cj + random()) * cell;

          const dx = x - focusX;
          const dz = z - focusZ;
          const distance2 = dx * dx + dz * dz;
          if (distance2 < inner2 || distance2 > outer2) continue;
          if (x < -limit || x > limit || z < -limit || z > limit) continue;

          const grass = terrain.grassWeightAt(x, z);
          if (grass < GRASS_MASK_FLOOR) continue;

          const maskRoll = random();
          // Feather the edge of the mask instead of stopping dead at a road.
          if (grass < 0.85 && maskRoll > (grass - GRASS_MASK_FLOOR) / (0.85 - GRASS_MASK_FLOOR)) {
            continue;
          }

          const yawRoll = random();
          const sizeRoll = random();
          const hueRoll = random();
          const bendRoll = random();
          const bloomRoll = random();
          const bloomIndexRoll = random();

          // The meadow has no city gate of any kind — it reads the splat mask and
          // nothing else — which is why it, not the scatter layers, was the blade
          // growing through the town hall floor. Placed after every roll is drawn
          // so rejecting a candidate cannot re-phase the cell and re-lay the
          // meadow world-wide.
          if (insideBuilding(x, z)) {
            blocked += 1;
            continue;
          }

          const yaw = yawRoll * Math.PI * 2;
          const dry = drynessLookup(x, z);
          // Dry ground grows shorter grass, which is most of what sells the
          // meadow-to-prairie transition without a second material.
          const heightScale = 1 - dry * 0.28;
          const isBloom = bloomRoll < spec.bloomChance;

          const o3 = count * 3;
          origin[o3] = x;
          // Sunk 3cm so a blade never floats over a triangle's low corner.
          origin[o3 + 1] = terrain.sampleGroundHeight(x, z) - 0.03;
          origin[o3 + 2] = z;

          const o4 = count * 4;
          orient[o4] = Math.cos(yaw);
          orient[o4 + 1] = Math.sin(yaw);
          orient[o4 + 2] =
            (spec.heightMin + sizeRoll * (spec.heightMax - spec.heightMin)) * heightScale;
          orient[o4 + 3] = spec.widthMin + (1 - sizeRoll) * (spec.widthMax - spec.widthMin);

          vary[o4] = hueRoll * 2 - 1;
          vary[o4 + 1] = dry;
          vary[o4 + 2] = bendRoll * Math.PI * 2;
          vary[o4 + 3] = 0.12 + bendRoll * 0.34;

          const o2 = count * 2;
          kind[o2] = spec.card ? 2 : isBloom ? 1 : 0;
          kind[o2 + 1] = Math.floor(bloomIndexRoll * BLOOM_HUES.length);

          count += 1;
          if (count >= spec.capacity) break outer;
        }
      }
    }

    ring.count = count;
    ring.cells = cells;
    ring.blocked = blocked;
    ring.centerX = focusX;
    ring.centerZ = focusZ;
    ring.built = true;
    ring.geometry.instanceCount = count;

    ring.origin.needsUpdate = true;
    ring.orient.needsUpdate = true;
    ring.vary.needsUpdate = true;
    ring.kind.needsUpdate = true;

    // Mandatory: the base geometry is a 0.3-unit blade at the origin, so the
    // computed sphere would cull the entire ring on the first frame.
    const sphere = ring.geometry.boundingSphere ?? new THREE.Sphere();
    sphere.center.set(focusX, 0, focusZ);
    sphere.radius = spec.outer + spec.heightMax + 24;
    ring.geometry.boundingSphere = sphere;
    ring.geometry.boundingBox = null;
  };

  const focusPoint = new THREE.Vector3();
  let hasFocus = false;

  /** Rebuilds at most one ring, cheapest-drift-first, so no frame pays twice. */
  const refresh = (x: number, z: number): void => {
    for (const ring of rings) {
      if (
        ring.built &&
        Math.hypot(x - ring.centerX, z - ring.centerZ) < ring.spec.rebuildDistance
      ) {
        continue;
      }
      fillRing(ring, x, z);
      return;
    }
  };

  // Seeded at the origin so the field is populated before the first frame; the
  // first `update` (or the render hook below) moves it onto the real focus.
  refresh(0, 0);
  refresh(0, 0);
  if (rings.length > 2) refresh(0, 0);

  /**
   * Fallback driver, for as long as nothing calls `update`.
   *
   * The field is parented to the terrain, so it is in the scene from the first
   * frame whether or not the frame loop knows about it. Rather than sit inert
   * and un-centred until it is wired, it steers itself off the rendering camera.
   * The first real `update` call latches `hasFocus` and this stops firing —
   * there is no second, competing source of truth.
   *
   * Wind reads `elapsed` from the published diagnostics because that is the one
   * clock in the app that stops when the screenshot harness pauses the game;
   * driving it from `performance.now()` would make every `--freeze` capture
   * differ from the last, and a flaky baseline is worse than a still meadow.
   * Ring 0 is never frustum-culled, so this always fires.
   */
  rings[0].mesh.onBeforeRender = (_renderer, _scene, camera) => {
    if (hasFocus) return;
    const target = camera.getWorldDirection(scratchDirection);
    const x = camera.position.x + target.x * 14;
    const z = camera.position.z + target.z * 14;
    refresh(x, z);

    const elapsed = window.__THREE_GAME_DIAGNOSTICS__?.elapsed;
    const still = !Number.isFinite(elapsed ?? NaN);
    uniforms.uWind.value = still ? 0 : 1;
    if (!still) uniforms.uTime.value = elapsed as number;
  };

  return {
    group,

    update(focus: THREE.Vector3, context: GrassUpdateContext = {}): void {
      hasFocus = true;
      focusPoint.copy(focus);
      refresh(focus.x, focus.z);

      const still = context.reducedMotion === true || !Number.isFinite(context.elapsed ?? NaN);
      uniforms.uWind.value = still ? 0 : 1;
      if (!still) uniforms.uTime.value = context.elapsed as number;
    },

    invalidate(): void {
      for (const ring of rings) ring.built = false;
      // Re-lay immediately at the last known focus rather than waiting for the
      // next frame: `refresh` does at most one ring per call, and three frames of
      // half-rebuilt meadow is a visible pop.
      const x = hasFocus ? focusPoint.x : 0;
      const z = hasFocus ? focusPoint.z : 0;
      for (let i = 0; i < rings.length; i += 1) refresh(x, z);
    },

    getStats(): GrassStats {
      let instances = 0;
      let triangles = 0;
      let drawCalls = 0;
      let cells = 0;
      let blockedByBuilding = 0;
      for (const ring of rings) {
        instances += ring.count;
        triangles += ring.count * ring.trianglesPerInstance;
        cells += ring.cells;
        blockedByBuilding += ring.blocked;
        if (ring.count > 0) drawCalls += 1;
      }
      return {
        instances,
        visibleTiles: cells,
        drawCalls,
        triangles,
        density,
        blockedByBuilding,
      };
    },

    dispose(): void {
      for (const ring of rings) {
        ring.mesh.onBeforeRender = () => {};
        ring.geometry.dispose();
      }
      material.dispose();
      group.clear();
    },
  };
}

const scratchDirection = new THREE.Vector3();
