import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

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
  /** Local-space bounds, used to size props against the world and each other. */
  readonly size: THREE.Vector3;
  readonly min: THREE.Vector3;
};

function usesVertexColor(kit: KitId): boolean {
  return kit === 'nature';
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
  private readonly indices: number[] = [];
  private vertexCount = 0;
  private triangleCount = 0;

  private readonly normalMatrix = new THREE.Matrix3();
  private readonly vector = new THREE.Vector3();

  constructor(private readonly mode: 'color' | 'uv') {}

  get triangles(): number {
    return this.triangleCount;
  }

  get isEmpty(): boolean {
    return this.triangleCount === 0;
  }

  add(asset: ModelAsset, matrix: THREE.Matrix4): void {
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

    return {
      id,
      kit,
      position: Float32Array.from(positions),
      normal: Float32Array.from(normals),
      color: wantsColor ? Float32Array.from(extras) : null,
      uv: wantsColor ? null : Float32Array.from(extras),
      index: Uint32Array.from(indices),
      triangles,
      size: max.clone().sub(min),
      min: min.clone(),
    };
  }
}
