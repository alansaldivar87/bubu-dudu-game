import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';
import { AssetLibrary, GeometryBatch, ModelAsset } from './AssetLibrary';
import { insideBuilding } from './BuildingFootprints';
import type { HittableKind, HittablePlacement } from './HittableProps';
import { clamp01, createFbm, smoothstep } from './noise';
import { cityParkRect, parkMaskAt } from './RoadNetwork';
import {
  FIELDS,
  WORLD,
  cityMaskAt,
  drynessAt,
  fieldMaskAt,
  fieldPlotAt,
  heightAt,
  plantableAt,
  roadDistanceAt,
  slopeAt,
} from './worldMap';

/**
 * Props are merged into fixed world chunks rather than instanced.
 *
 * 64 units is small enough that frustum culling throws most of the world away
 * and large enough that the whole map costs 64 draw calls in the worst case.
 */
export const CHUNK_SIZE = 64;
const CHUNKS_PER_AXIS = WORLD.size / CHUNK_SIZE;

/**
 * Reference height for every prop in the world, in world units.
 *
 * Bubu stands 1.25 to the top of his head (1.4 to the ear tips) and Dudu is
 * 1.09x that, so ~1.4 is the silhouette the player reads everything against.
 * Vegetation sizes below are written as a fraction of this on purpose — see
 * `Sizing`.
 */
const CHARACTER_HEIGHT = 1.4;

const TREE_BROADLEAF = [
  'tree_default',
  'tree_detailed',
  'tree_oak',
  'tree_tall',
  'tree_fat',
  'tree_plateau',
  'tree_blocks',
  'tree_simple',
  'tree_thin',
] as const;
const TREE_AUTUMN = ['tree_default_fall', 'tree_oak_fall', 'tree_simple_fall'] as const;
const TREE_CONIFER = [
  'tree_pineDefaultA',
  'tree_pineRoundA',
  'tree_pineTallA',
  'tree_pineSmallA',
  'tree_cone',
] as const;
const SHRUBS = ['plant_bush', 'plant_bushDetailed', 'plant_bushLarge', 'plant_bushSmall'] as const;
const TUFTS = [
  'grass',
  'grass_large',
  'grass_leafs',
  'grass_leafsLarge',
  'plant_flatShort',
  'plant_flatTall',
] as const;
const FLOWERS = [
  'flower_redA',
  'flower_redB',
  'flower_purpleA',
  'flower_purpleB',
  'flower_yellowA',
  'flower_yellowB',
] as const;
const ROCKS = [
  'rock_smallA',
  'rock_smallB',
  'rock_smallC',
  'rock_smallFlatA',
  'rock_smallFlatB',
  'rock_tallA',
  'rock_tallB',
  'rock_largeA',
  'rock_largeB',
  'stone_smallA',
  'stone_smallB',
  'stone_largeA',
] as const;
const DEADWOOD = [
  'log',
  'log_large',
  'log_stack',
  'stump_old',
  'stump_round',
  'stump_square',
  'mushroom_red',
  'mushroom_tan',
] as const;
const CLIFFS = ['cliff_rock', 'cliff_block_rock', 'cliff_blockSlope_rock', 'cliff_large_rock'] as const;
const CROPS_STANDING = ['crops_cornStageD', 'crops_cornStageC', 'crops_wheatStageB'] as const;
const CROPS_LOW = [
  'crops_leafsStageA',
  'crops_leafsStageB',
  'crop_carrot',
  'crop_turnip',
  'crop_melon',
  'crop_pumpkin',
] as const;
const CROP_ROWS = ['crops_dirtRow', 'crops_dirtDoubleRow', 'crops_dirtRowEnd', 'crops_dirtSingle'] as const;
const FENCES = ['fence_simple', 'fence_simpleHigh', 'fence_simpleLow', 'fence_planks'] as const;

/** Every nature model the scatter can place — loaded up front by `World`. */
export const NATURE_MODELS: readonly string[] = [
  ...TREE_BROADLEAF,
  ...TREE_AUTUMN,
  ...TREE_CONIFER,
  ...SHRUBS,
  ...TUFTS,
  ...FLOWERS,
  ...ROCKS,
  ...DEADWOOD,
  ...CLIFFS,
  ...CROPS_STANDING,
  ...CROPS_LOW,
  ...CROP_ROWS,
  ...FENCES,
  'fence_gate',
  'path_stone',
  'campfire_logs',
  'tent_smallClosed',
];

type SampleContext = {
  x: number;
  z: number;
  slope: number;
  dryness: number;
  city: number;
  field: number;
  roadDistance: number;
  /**
   * How far inside a city park this sample is, 0 outside. Every `weight` below
   * gates on `city`, and `cityMaskAt` is a flat 1.0 across the whole district
   * interior — including the 96 x 96 park. That is why Bellflower Hill landed
   * bald: the test that correctly keeps trees out of the streets rejected the
   * lawn with them. A park is city AND plantable, which no single scalar says.
   */
  park: number;
};

/**
 * How a layer converts its size roll into a scale factor.
 *
 * `height` is the one that matters for vegetation. The kit does not author its
 * plants to a consistent size — `grass` is 0.254 tall and `grass_leafsLarge` is
 * 0.143, so a shared multiplier makes two tufts of the same layer differ by
 * 1.8x. Sizing by target height instead means a layer states how tall its props
 * stand next to the characters and every model in it obeys, whatever the kit
 * thought.
 *
 * `scale` keeps the raw kit-relative multiplier for scenery whose height is not
 * the readable dimension: `rock_largeA` is 1.0 wide and 0.26 tall, so sizing it
 * by height would inflate it into a boulder the size of a house.
 */
type Sizing =
  | { fit: 'height'; min: number; max: number }
  | { fit: 'scale'; min: number; max: number };

type Layer = {
  id: string;
  /** Grid pitch for candidate points, in world units. */
  spacing: number;
  seed: number;
  size: Sizing;
  /** Max random lean off vertical, radians. */
  tilt: number;
  models: readonly string[];
  weight: (context: SampleContext) => number;
  /**
   * Weight inside a city park, ADDED to `weight` rather than replacing it and
   * already scaled by `context.park` at the call site.
   *
   * Added, not branched, because `weight` is already zero everywhere a park can
   * be — every layer gates on `city`, and a park is city 1.0 — so the sum needs
   * no `if` and cannot produce a seam at the park's feathered edge.
   *
   * **Absent means "does not belong in a municipal park", and that is a
   * deliberate answer for four of the seven layers**, not an omission: rocks,
   * outcrops and deadwood read as neglect on a mown lawn, and a park that
   * scatters fallen logs looks abandoned rather than green.
   */
  park?: (context: SampleContext) => number;
  pick?: (context: SampleContext, random: () => number) => string;
  /**
   * Props big enough to walk into become colliders. Receives the prop's actual
   * world-space footprint radius, so the returned radius stays correct however
   * the layer happens to be sized.
   */
  colliderRadius?: (footprintRadius: number) => number;
};

/**
 * Fraction of tree / deadwood slots diverted from the static chunk bake into
 * the live punchable layer (`HittableProps`). InstancedMesh draws every
 * instance every frame — no per-instance frustum culling — so these fractions
 * are the knob that keeps the live layer inside the mobile triangle budget
 * (~39k units of headroom at the time of writing).
 */
const LIVE_TREE_FRACTION = 0.15;
const LIVE_DEADWOOD_FRACTION = 0.5;

/**
 * The live layer draws once per distinct model, so live slots collapse onto one
 * canonical model per family. Chosen to preserve the slot's silhouette class:
 * conifer stays a pine, autumn stays orange, everything else becomes the
 * classic broadleaf; deadwood keeps mushroom / stump / log apart.
 */
function canonicalLiveModel(layerId: string, modelId: string): string {
  if (layerId === 'trees') {
    if ((TREE_CONIFER as readonly string[]).includes(modelId)) return 'tree_pineDefaultA';
    if ((TREE_AUTUMN as readonly string[]).includes(modelId)) return 'tree_default_fall';
    return 'tree_default';
  }
  if (modelId.startsWith('mushroom')) return 'mushroom_red';
  if (modelId.startsWith('stump')) return 'stump_round';
  return 'log';
}

const clusterNoise = createFbm(WORLD.seed + 4001, 3);
const scrubNoise = createFbm(WORLD.seed + 5003, 3);
const rockNoise = createFbm(WORLD.seed + 6007, 2);

function woodlandDensity(x: number, z: number): number {
  return clamp01(clusterNoise(x * 0.0062, z * 0.0062) * 0.5 + 0.5);
}

/**
 * Distance from Bellflower Hill's summit, or Infinity when there is no park.
 *
 * Derived from `cityParkRect()` rather than written down, because the dome in
 * `worldMap.landformsAt` is the circle inscribed in that rectangle and the two
 * are already documented as not being allowed to drift apart. Hard-coding
 * (-198, -160) here would be a third place to keep in step.
 */
function parkCrestDistance(x: number, z: number): number {
  const park = cityParkRect();
  if (!park) return Infinity;
  return Math.hypot(x - (park.x0 + park.x1) / 2, z - (park.z0 + park.z1) / 2);
}

const LAYERS: readonly Layer[] = [
  {
    id: 'trees',
    spacing: 10.5,
    seed: 21,
    // 2.6x - 5.7x the characters: tall enough to form a canopy overhead,
    // short enough that a chibi still reads as belonging to the same world.
    size: { fit: 'height', min: CHARACTER_HEIGHT * 2.6, max: CHARACTER_HEIGHT * 5.7 },
    tilt: 0.05,
    models: [...TREE_BROADLEAF, ...TREE_AUTUMN, ...TREE_CONIFER],
    weight: (c) => {
      if (c.city > 0.05 || c.field > 0.15 || c.roadDistance < 9 || c.slope > 0.45) return 0;
      const cluster = smoothstep(0.44, 0.84, woodlandDensity(c.x, c.z));
      const moist = smoothstep(0.6, -0.3, c.dryness);
      return clamp01(cluster * (0.3 + 0.7 * moist));
    },
    /**
     * A park's trees are PLANTED, so they read as planted: an even lawn density
     * instead of the woodland's clustered one, and thinning toward the crest so
     * the hill stays a hill you can see over rather than a wood you are inside.
     *
     * `crest` runs 0 at the skirt to 1 on the plateau, and its inner edge is
     * `PARK_PATH_INNER_RADIUS` — where the spiral stops climbing. So the summit
     * the path delivers you to is a clearing at 18 % of the skirt's density,
     * which is what makes 204.8 m of walking worth doing and what leaves the
     * crest free for the pavilion (§C.9).
     */
    park: (c) => {
      if (c.slope > 0.4) return 0;
      const crest = smoothstep(26, 12, parkCrestDistance(c.x, c.z));
      return 0.5 * (1 - 0.82 * crest);
    },
    pick: (c, random) => {
      const roll = random();
      // Conifers take the drier high ground, autumn broadleaf dots the middle.
      if (c.dryness > 0.18 || c.slope > 0.3) {
        return roll < 0.72
          ? TREE_CONIFER[Math.floor(random() * TREE_CONIFER.length)]
          : TREE_BROADLEAF[Math.floor(random() * TREE_BROADLEAF.length)];
      }
      if (roll < 0.14) return TREE_AUTUMN[Math.floor(random() * TREE_AUTUMN.length)];
      return TREE_BROADLEAF[Math.floor(random() * TREE_BROADLEAF.length)];
    },
    // The trunk, not the canopy — you can walk under the leaves.
    colliderRadius: (footprint) => footprint * 0.32,
  },
  {
    id: 'shrubs',
    spacing: 6.2,
    seed: 37,
    // Waist to just over the head: a bush is something a chibi can hide behind.
    size: { fit: 'height', min: CHARACTER_HEIGHT * 0.4, max: CHARACTER_HEIGHT * 0.78 },
    tilt: 0.08,
    models: [...SHRUBS],
    weight: (c) => {
      if (c.city > 0.1 || c.field > 0.4 || c.roadDistance < 7) return 0;
      const scrub = clamp01(scrubNoise(c.x * 0.011, c.z * 0.011) * 0.5 + 0.5);
      // Scrub fills the prairie where trees thin out.
      const dry = smoothstep(-0.4, 0.5, c.dryness);
      return clamp01(smoothstep(0.4, 0.8, scrub) * (0.25 + 0.6 * dry));
    },
    /**
     * Bedding, not scrub — so it keeps the wild layer's patchiness but at a
     * higher frequency, which is what makes a planted bed read as a bed rather
     * than as the meadow leaking over the kerb. No crest term: low planting on
     * the summit does not block the view the climb is for.
     */
    park: (c) => {
      const bed = clamp01(scrubNoise(c.x * 0.05 + 11, c.z * 0.05 - 27) * 0.5 + 0.5);
      return 0.55 * smoothstep(0.36, 0.72, bed);
    },
  },
  {
    id: 'tufts',
    /**
     * Halved in pitch — a quarter of the density — now that `GrassField` covers
     * rings 0 and 1 with real blades everywhere the player can stand
     * (WORLD_STANDARDS 7.3: the kit tuft layer MUST drop to <= 25% where the
     * grass field is active). Two ground-cover layers at full density is not
     * twice as lush, it is z-fighting foliage and a doubled triangle bill for
     * ground the blades already own. What survives is the *punctuation*: a
     * coarser leaf silhouette every few metres that the uniform blade field
     * cannot produce on its own.
     */
    spacing: 7.6,
    seed: 53,
    // Shin to knee. Previously up to 0.74 — half a character — which is why the
    // meadow read as overgrown rather than as ground the pair walk on.
    size: { fit: 'height', min: CHARACTER_HEIGHT * 0.16, max: CHARACTER_HEIGHT * 0.3 },
    tilt: 0.1,
    models: [...TUFTS],
    weight: (c) => {
      if (c.city > 0.2 || c.roadDistance < 5.5) return 0;
      // Everywhere, but noticeably thicker in the moist meadow.
      return clamp01(0.34 + 0.34 * smoothstep(0.5, -0.4, c.dryness) - c.field * 0.5);
    },
    /**
     * Sparse on purpose — a fifth of the meadow's rate. Park grass is MOWN, and
     * the tuft models are the coarse-leaf punctuation that reads as unmown; at
     * meadow density they would turn the lawn into rough. What this rate buys is
     * a silhouette break every few metres so the mown ground is not a flat plane
     * of one green, which is the same job the layer does out in the country.
     */
    park: () => 0.07,
  },
  {
    id: 'flowers',
    /**
     * Denser and much more widely spread than the tufts they replace. The
     * density checklist (ART_BIBLE 9, check 5) wants >= 6 distinct hues on
     * screen: the ground and the blades supply three greens and a straw, and
     * this layer's six models are the only saturated hero colours out in the
     * meadow. Under-scattering them is what left the open country reading as
     * one green field.
     */
    spacing: 4.3,
    seed: 71,
    // Deliberately a little taller than the tufts around them — blossoms have to
    // clear the grass or the meadow loses its colour entirely.
    size: { fit: 'height', min: CHARACTER_HEIGHT * 0.21, max: CHARACTER_HEIGHT * 0.36 },
    tilt: 0.12,
    models: [...FLOWERS],
    weight: (c) => {
      if (c.city > 0.2 || c.field > 0.5 || c.roadDistance < 4.5 || c.slope > 0.35) return 0;
      // Two patch bands at different frequencies: the wide one decides which
      // part of the meadow is in bloom, the tight one clusters the blossoms
      // inside it. A single band gives evenly-sprinkled confetti, which reads as
      // a texture rather than as flowers growing where flowers grow.
      const patch = clamp01(scrubNoise(c.x * 0.024 + 40, c.z * 0.024 - 15) * 0.5 + 0.5);
      const cluster = clamp01(scrubNoise(c.x * 0.14 - 12, c.z * 0.14 + 63) * 0.5 + 0.5);
      const bloom = smoothstep(0.4, 0.74, patch) * (0.35 + 0.85 * smoothstep(0.42, 0.82, cluster));
      return clamp01(bloom * smoothstep(0.72, -0.35, c.dryness));
    },
    /**
     * The park's loudest layer, and the only one that gets DENSER toward the
     * crest. The meadow version gates on `dryness` and on two noise bands so
     * blossom appears where blossom would grow; a flower bed is the opposite
     * claim — someone chose this spot — so the noise here only decides bed
     * shape, and the crest term makes the top of the climb the most colourful
     * place in the district. Bellflower Park is named after them.
     */
    park: (c) => {
      if (c.slope > 0.4) return 0;
      const bed = clamp01(scrubNoise(c.x * 0.07 - 63, c.z * 0.07 + 8) * 0.5 + 0.5);
      const crest = smoothstep(30, 10, parkCrestDistance(c.x, c.z));
      return (0.3 + 0.45 * crest) * smoothstep(0.3, 0.66, bed);
    },
  },
  {
    id: 'rocks',
    spacing: 13,
    seed: 97,
    size: { fit: 'scale', min: 2.2, max: 5.2 },
    tilt: 0.22,
    models: [...ROCKS],
    weight: (c) => {
      if (c.city > 0.1 || c.field > 0.3 || c.roadDistance < 7) return 0;
      const rocky = clamp01(rockNoise(c.x * 0.014, c.z * 0.014) * 0.5 + 0.5);
      // Rock breaks out of the hillsides.
      return clamp01(smoothstep(0.55, 0.9, rocky) * 0.6 + smoothstep(0.28, 0.55, c.slope) * 0.5);
    },
    colliderRadius: (footprint) => footprint * 0.7,
  },
  {
    id: 'outcrops',
    spacing: 34,
    seed: 131,
    size: { fit: 'scale', min: 4, max: 8 },
    tilt: 0.06,
    models: [...CLIFFS],
    weight: (c) => {
      if (c.city > 0.02 || c.field > 0.1 || c.roadDistance < 16) return 0;
      return smoothstep(0.34, 0.6, c.slope);
    },
    colliderRadius: (footprint) => footprint * 0.8,
  },
  {
    id: 'deadwood',
    spacing: 14,
    seed: 149,
    size: { fit: 'scale', min: 2.4, max: 3.6 },
    tilt: 0.14,
    models: [...DEADWOOD],
    weight: (c) => {
      if (c.city > 0.05 || c.field > 0.2 || c.roadDistance < 8) return 0;
      // Forest floor litter wherever woodland takes hold. (The old 0.6–0.9
      // band never overlapped an accepted roll — the layer placed ZERO props
      // world-wide, which also starved the live breakable pool.)
      return smoothstep(0.42, 0.72, woodlandDensity(c.x, c.z)) * 0.6;
    },
  },
];

/**
 * Scale that makes `asset` stand `height` units tall.
 *
 * Guarded because the kit contains near-flat pieces — `path_stone` is 0.05 tall
 * — which would otherwise divide out to an enormous scale.
 */
function scaleForHeight(asset: ModelAsset, height: number): number {
  return height / Math.max(asset.size.y, 1e-3);
}

type PlaceFn = (
  modelId: string,
  x: number,
  z: number,
  y: number,
  scale: number,
  yaw: number,
  tiltX?: number,
  tiltZ?: number,
  centerXZ?: boolean,
) => boolean;

export type ScatterCollider = { x: number; z: number; radius: number };

export type ScatterOutput = {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  colliders: ScatterCollider[];
  triangles: number;
  props: number;
  /** Slots diverted to the live punchable layer instead of the chunk bake. */
  hittables: HittablePlacement[];
};

type Chunk = { batch: GeometryBatch; centerX: number; centerZ: number };

function chunkIndex(x: number, z: number): number {
  const column = THREE.MathUtils.clamp(
    Math.floor((x + WORLD.half) / CHUNK_SIZE),
    0,
    CHUNKS_PER_AXIS - 1,
  );
  const row = THREE.MathUtils.clamp(
    Math.floor((z + WORLD.half) / CHUNK_SIZE),
    0,
    CHUNKS_PER_AXIS - 1,
  );
  return row * CHUNKS_PER_AXIS + column;
}

/**
 * Builds every natural prop in the world: woodland, prairie scrub, meadow
 * flowers, rock, farm crop rows and field fencing.
 *
 * Placement is a jittered grid per layer — cheap, deterministic, and free of the
 * clumping a pure random scatter produces. Each accepted prop is transformed
 * into world space and appended to its chunk's batch, so the entire nature kit
 * resolves to one mesh per populated chunk sharing a single material.
 */
export function buildScatter(library: AssetLibrary, density = 1): ScatterOutput {
  const chunks: Chunk[] = [];
  for (let row = 0; row < CHUNKS_PER_AXIS; row += 1) {
    for (let column = 0; column < CHUNKS_PER_AXIS; column += 1) {
      chunks.push({
        batch: new GeometryBatch('color'),
        centerX: -WORLD.half + (column + 0.5) * CHUNK_SIZE,
        centerZ: -WORLD.half + (row + 0.5) * CHUNK_SIZE,
      });
    }
  }

  const colliders: ScatterCollider[] = [];
  const hittables: HittablePlacement[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  const scaleVector = new THREE.Vector3();
  let props = 0;

  const placeAsset = (
    asset: ModelAsset,
    x: number,
    z: number,
    y: number,
    scale: number,
    yaw: number,
    tiltX = 0,
    tiltZ = 0,
    centerXZ = false,
  ): void => {
    euler.set(tiltX, yaw, tiltZ);
    quaternion.setFromEuler(euler);
    position.set(x, y, z);
    scaleVector.setScalar(scale);
    matrix.compose(position, quaternion, scaleVector);

    if (centerXZ) {
      // Some kit pieces (fence panels) are modelled off-origin; pull them back
      // so the placement point is the piece's own centre.
      const offsetX = -(asset.min.x + asset.size.x / 2);
      const offsetZ = -(asset.min.z + asset.size.z / 2);
      matrix.multiply(new THREE.Matrix4().makeTranslation(offsetX, 0, offsetZ));
    }

    chunks[chunkIndex(x, z)].batch.add(asset, matrix);
    props += 1;
  };

  const place: PlaceFn = (modelId, x, z, y, scale, yaw, tiltX, tiltZ, centerXZ) => {
    const asset = library.get('nature', modelId);
    if (!asset) return false;
    placeAsset(asset, x, z, y, scale, yaw, tiltX, tiltZ, centerXZ);
    return true;
  };

  // --- Jittered-grid layers -------------------------------------------------
  for (const layer of LAYERS) {
    const random = createSeededRandom(WORLD.seed + layer.seed);
    const spacing = layer.spacing / Math.max(0.2, Math.sqrt(density));
    const limit = WORLD.playableHalf + 8;

    for (let z = -limit; z <= limit; z += spacing) {
      for (let x = -limit; x <= limit; x += spacing) {
        // Draw the jitter unconditionally so the sequence stays independent of
        // which candidates get rejected — the layer is reproducible per seed.
        const jitterX = (random() - 0.5) * spacing * 0.9;
        const jitterZ = (random() - 0.5) * spacing * 0.9;
        const roll = random();
        const modelRoll = random();
        const modelRollB = random();
        const scaleRoll = random();
        const yawRoll = random();
        const tiltRollX = random() - 0.5;
        const tiltRollZ = random() - 0.5;

        const px = x + jitterX;
        const pz = z + jitterZ;
        if (Math.abs(px) > limit || Math.abs(pz) > limit) continue;

        const context: SampleContext = {
          x: px,
          z: pz,
          slope: slopeAt(px, pz),
          dryness: drynessAt(px, pz),
          city: cityMaskAt(px, pz),
          field: fieldMaskAt(px, pz),
          roadDistance: roadDistanceAt(px, pz),
          park: parkMaskAt(px, pz),
        };
        // Hard paving gate, applied centrally rather than per layer: a layer's
        // `roadDistance` threshold is an AESTHETIC spacing preference, and no
        // single scalar can express "off the pavement" for every profile at
        // once, which is how bushes ended up planted in the sidewalk. Placed
        // after every roll is drawn, so rejecting here cannot re-phase the
        // sequence and shift the rest of the layer.
        if (!plantableAt(px, pz)) continue;
        // Same idea one storey up: `plantableAt` knows about roads, nothing knew
        // about buildings. Every wild layer already rejects on `city`, so this
        // only bites in the two places the city mask does not cover — Bellflower
        // Park, where the pavilion stands on ground the park layer is free to
        // plant, and the district margin where the mask has feathered to 0.02
        // but the skyline pass is still dropping blocks.
        if (insideBuilding(px, pz)) continue;
        // Wild weight plus park weight. `weight` is already 0 anywhere `park`
        // is non-zero (every layer rejects on `city`, and a park is city 1.0),
        // so the sum needs no branch and produces no seam where the park mask
        // feathers out. See `Layer.park`.
        const parkWeight = layer.park && context.park > 0 ? layer.park(context) * context.park : 0;
        if (roll > layer.weight(context) + parkWeight) continue;

        // `pick` draws more than once; hand it the two rolls already reserved
        // for this candidate so model choice stays varied and deterministic.
        let pickCursor = 0;
        const pickRolls = [modelRoll, modelRollB];
        const modelId = layer.pick
          ? layer.pick(context, () => pickRolls[pickCursor++ % pickRolls.length])
          : layer.models[Math.floor(modelRoll * layer.models.length)];
        const asset = library.get('nature', modelId);
        if (!asset) continue;

        // Some slots go live (punchable) instead of into the static bake. The
        // selection reuses bits of scaleRoll rather than drawing a fresh roll —
        // an extra random() here would re-layout the entire layer.
        const liveRoll = (scaleRoll * 4096) % 1;
        const liveFraction =
          layer.id === 'trees'
            ? LIVE_TREE_FRACTION
            : layer.id === 'deadwood'
              ? LIVE_DEADWOOD_FRACTION
              : 0;
        const liveAsset =
          liveRoll < liveFraction
            ? library.get('nature', canonicalLiveModel(layer.id, modelId))
            : null;

        // Size and sink against whichever asset actually gets placed, so live
        // props stand exactly as tall as the baked prop they replaced would.
        const chosen = liveAsset ?? asset;
        const target = layer.size.min + scaleRoll * (layer.size.max - layer.size.min);
        const scale = layer.size.fit === 'height' ? scaleForHeight(chosen, target) : target;

        // Sink slightly so props never float over a triangle's low corner. Tied
        // to the prop's own height so a flower is not buried by a tree's offset.
        const y = heightAt(px, pz) - Math.min(0.12, chosen.size.y * scale * 0.05);
        const yaw = yawRoll * Math.PI * 2;
        const tiltX = tiltRollX * layer.tilt;
        const tiltZ = tiltRollZ * layer.tilt;

        if (liveAsset) {
          const kind: HittableKind = layer.id === 'trees' ? 'tree' : 'breakable';
          hittables.push({
            kind,
            model: liveAsset.id,
            x: px,
            y,
            z: pz,
            scale,
            yaw,
            tiltX,
            tiltZ,
            height: liveAsset.size.y * scale,
          });
          props += 1;
        } else {
          placeAsset(asset, px, pz, y, scale, yaw, tiltX, tiltZ);
        }

        if (layer.colliderRadius) {
          const footprint = Math.max(chosen.size.x, chosen.size.z) * scale * 0.5;
          colliders.push({ x: px, z: pz, radius: layer.colliderRadius(footprint) });
        }
      }
    }
  }

  buildFarmland(place);

  // --- Chunk meshes ---------------------------------------------------------
  const group = new THREE.Group();
  group.name = 'nature-scatter';
  const meshes: THREE.Mesh[] = [];
  const material = library.material('nature');
  let triangles = 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const geometry = chunks[i].batch.build();
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `nature-chunk-${i}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    meshes.push(mesh);
    triangles += chunks[i].batch.triangles;
  }

  return { group, meshes, colliders, triangles, props, hittables };
}

/**
 * Crop rows and field fencing.
 *
 * Unlike the natural layers these are laid out on a strict axis-aligned lattice
 * — a ploughed field reads as farmed precisely because the rows are regular.
 */
function buildFarmland(place: PlaceFn): void {
  const random = createSeededRandom(WORLD.seed + 907);

  for (const plot of FIELDS) {
    const inPlot = (x: number, z: number): boolean =>
      fieldPlotAt(x, z) === plot && roadDistanceAt(x, z) > 7 && cityMaskAt(x, z) < 0.05;

    if (plot.kind === 0) {
      // Ploughed: dense dirt rows with the occasional low crop on top.
      const rowPitch = 3.6;
      const alongPitch = 3.4;
      for (let z = -plot.halfZ; z <= plot.halfZ; z += rowPitch) {
        for (let x = -plot.halfX; x <= plot.halfX; x += alongPitch) {
          const px = plot.centerX + x;
          const pz = plot.centerZ + z;
          const roll = random();
          const modelRoll = random();
          const cropRoll = random();
          if (!inPlot(px, pz) || roll > 0.94) continue;
          const y = heightAt(px, pz);
          place(CROP_ROWS[Math.floor(modelRoll * CROP_ROWS.length)], px, pz, y, 3.5, 0);
          if (cropRoll < 0.22) {
            place(
              CROPS_LOW[Math.floor(cropRoll * 4.5) % CROPS_LOW.length],
              px,
              pz,
              y + 0.06,
              2.6,
              cropRoll * 6,
            );
          }
        }
      }
    } else if (plot.kind === 1) {
      // Standing crop: taller, sparser, still in readable rows.
      const rowPitch = 5.4;
      const alongPitch = 4.6;
      const crop = CROPS_STANDING[Math.floor(random() * CROPS_STANDING.length)];
      for (let z = -plot.halfZ; z <= plot.halfZ; z += rowPitch) {
        for (let x = -plot.halfX; x <= plot.halfX; x += alongPitch) {
          const px = plot.centerX + x + (random() - 0.5) * 0.7;
          const pz = plot.centerZ + z + (random() - 0.5) * 0.7;
          const roll = random();
          const scaleRoll = random();
          if (!inPlot(px, pz) || roll > 0.9) continue;
          place(crop, px, pz, heightAt(px, pz), 2.7 + scaleRoll * 0.6, roll * 0.6 - 0.3);
        }
      }
    }

    // Fence the perimeter of every plot. Panels are 1 unit wide before scaling.
    const fenceScale = 3.4;
    const step = fenceScale * 0.98;
    const fenceModel = plot.kind === 2 ? 'fence_planks' : 'fence_simple';
    const edges: readonly [number, number, number, number, number][] = [
      [-plot.halfX, -plot.halfZ, plot.halfX, -plot.halfZ, 0],
      [-plot.halfX, plot.halfZ, plot.halfX, plot.halfZ, 0],
      [-plot.halfX, -plot.halfZ, -plot.halfX, plot.halfZ, Math.PI / 2],
      [plot.halfX, -plot.halfZ, plot.halfX, plot.halfZ, Math.PI / 2],
    ];

    for (const [ax, az, bx, bz, yaw] of edges) {
      const length = Math.hypot(bx - ax, bz - az);
      const count = Math.max(1, Math.round(length / step));
      for (let i = 0; i < count; i += 1) {
        const t = (i + 0.5) / count;
        const px = plot.centerX + ax + (bx - ax) * t;
        const pz = plot.centerZ + az + (bz - az) * t;
        const gap = random();
        // Leave gateways where a road or track crosses the fence line.
        if (roadDistanceAt(px, pz) < 9 || gap < 0.05) continue;
        place(gap < 0.09 ? 'fence_gate' : fenceModel, px, pz, heightAt(px, pz), fenceScale, yaw, 0, 0, true);
      }
    }
  }
}
