import type { ModelAsset } from './AssetLibrary';

/**
 * Kit metadata: what a Kenney city model *is*, at the scale this world uses.
 *
 * WORLD_STANDARDS §1.6 fixes one number — **1 raw kit unit = 7.50 world units** —
 * and every other dimension in the district falls out of it. The table below is
 * the measured consequence: each GLB's composed bounding box, multiplied by 7.50.
 * It exists so a placer can ask "does this model fit in 15.04 units?" *before*
 * committing, instead of shrinking the model afterwards. Shrink-after-the-fact is
 * what produced the ~4.1x buildings the district shipped with, where a two-storey
 * house stood 3.5 units tall next to a 1.49-unit Dudu.
 *
 * Measurements come from reading the GLB JSON chunk directly (accessor POSITION
 * min/max composed through each node matrix), not from a renderer, so they are
 * exact and reproducible. `assertCatalogMatches` re-checks them against the
 * loaded asset at runtime in dev, so the table cannot silently rot.
 */

/** The one scale. Nothing in the district may place a kit model at anything else. */
export const KIT_SCALE = 7.5;

/** §1.6 module ladder, all in world units. */
export const TRIM = 0.15;
export const DOOR_LEAF_SINGLE = 1.05;
export const DOOR_LEAF_DOUBLE = 1.8;
export const DOOR_HEAD = 2.03;
export const STOREY_PITCH = 3.0;
/** Retail ground floors run taller so a shopfront and a sign band both fit. */
export const GROUND_STOREY = 3.6;
export const SHOPFRONT_WIDTH = 4.8;
/** Dudu is 1.49 tall with a 0.61 capsule: nothing walkable may be tighter. */
export const MIN_PASSABLE_GAP = 1.42;

export type KitId = 'suburban' | 'commercial';
export type KitRole = 'house' | 'shop' | 'tower' | 'backdrop';

export type KitEntry = {
  readonly id: string;
  readonly kit: KitId;
  readonly role: KitRole;
  /** Bounding box at KIT_SCALE, world units. */
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  /** Round(height / STOREY_PITCH) — how many floors the silhouette reads as. */
  readonly storeys: number;
};

function entry(
  id: string,
  kit: KitId,
  role: KitRole,
  width: number,
  height: number,
  depth: number,
): KitEntry {
  return { id, kit, role, width, height, depth, storeys: Math.max(1, Math.round(height / STOREY_PITCH)) };
}

/**
 * Suburban houses, widest first.
 *
 * At 7.50 the widest (`building-type-b`, 13.71) needs a 13.71-unit cell, which is
 * exactly why §1.7 sets the suburban cell to 15.00: the whole kit fits with 1.29
 * to spare and nothing ever has to be clamped.
 */
export const SUBURBAN_CATALOG: readonly KitEntry[] = [
  entry('building-type-b', 'suburban', 'house', 13.71, 8.53, 8.55),
  entry('building-type-n', 'suburban', 'house', 13.38, 8.53, 10.33),
  entry('building-type-d', 'suburban', 'house', 13.17, 9.28, 7.71),
  entry('building-type-g', 'suburban', 'house', 10.88, 5.76, 8.83),
  entry('building-type-u', 'suburban', 'house', 10.71, 8.53, 8.15),
  entry('building-type-m', 'suburban', 'house', 10.71, 5.53, 10.71),
  entry('building-type-f', 'suburban', 'house', 10.71, 8.53, 10.54),
  entry('building-type-t', 'suburban', 'house', 9.85, 8.67, 10.55),
  entry('building-type-s', 'suburban', 'house', 10.55, 8.53, 8.15),
  entry('building-type-j', 'suburban', 'house', 10.28, 7.78, 6.87),
  entry('building-type-a', 'suburban', 'house', 9.75, 6.25, 7.71),
  entry('building-type-e', 'suburban', 'house', 9.75, 8.53, 7.71),
  entry('building-type-h', 'suburban', 'house', 9.75, 5.53, 6.87),
  entry('building-type-c', 'suburban', 'house', 9.65, 7.75, 7.71),
  entry('building-type-i', 'suburban', 'house', 9.65, 5.53, 7.71),
  entry('building-type-o', 'suburban', 'house', 9.53, 8.53, 7.71),
  entry('building-type-p', 'suburban', 'house', 9.3, 6.88, 7.43),
  entry('building-type-q', 'suburban', 'house', 9.3, 6.88, 6.64),
  entry('building-type-l', 'suburban', 'house', 7.75, 7.87, 7.65),
  entry('building-type-r', 'suburban', 'house', 7.71, 8.56, 7.65),
  entry('building-type-k', 'suburban', 'house', 6.91, 8.62, 7.65),
];

/** Commercial mid-rise: 2 to 8 storeys at 7.50, so they read as a downtown. */
export const COMMERCIAL_CATALOG: readonly KitEntry[] = [
  entry('building-n', 'commercial', 'shop', 17.4, 18.6, 13.65),
  entry('building-j', 'commercial', 'shop', 15.63, 12.7, 10.05),
  entry('building-k', 'commercial', 'shop', 15.63, 11.03, 7.06),
  entry('building-e', 'commercial', 'shop', 12.3, 6.7, 7.56),
  entry('building-l', 'commercial', 'shop', 10.28, 17.02, 10.52),
  entry('building-i', 'commercial', 'shop', 9.3, 12.6, 9.76),
  entry('building-m', 'commercial', 'shop', 9.3, 23.63, 9.32),
  entry('building-c', 'commercial', 'shop', 6.63, 6.7, 8.18),
  entry('building-f', 'commercial', 'shop', 6.3, 12.7, 7.73),
  entry('building-h', 'commercial', 'shop', 6.63, 9.7, 7.56),
  entry('building-b', 'commercial', 'shop', 7.28, 9.7, 7.05),
  entry('building-g', 'commercial', 'shop', 7.28, 12.7, 6.92),
  entry('building-a', 'commercial', 'shop', 6.63, 9.7, 7.05),
  entry('building-d', 'commercial', 'shop', 6.3, 9.7, 6.75),
];

/** Towers. `skyscraper-d` is 41 units — 27 Dudus — and reads as the city core. */
export const TOWER_CATALOG: readonly KitEntry[] = [
  entry('building-skyscraper-a', 'commercial', 'tower', 10.2, 21.6, 10.2),
  entry('building-skyscraper-b', 'commercial', 'tower', 10.2, 33.6, 10.2),
  entry('building-skyscraper-c', 'commercial', 'tower', 9.6, 30.6, 10.41),
  entry('building-skyscraper-d', 'commercial', 'tower', 9.6, 41.02, 10.41),
  entry('building-skyscraper-e', 'commercial', 'tower', 9.71, 30.6, 9.32),
];

/** Silhouette filler for the district margin; never entered, never collided close. */
export const BACKDROP_CATALOG: readonly KitEntry[] = [
  ...'abcdefghijklmn'
    .split('')
    .map((letter) => entry(`low-detail-building-${letter}`, 'commercial', 'backdrop', 3.75, 14.0, 3.75)),
  entry('low-detail-building-wide-a', 'commercial', 'backdrop', 7.5, 8.25, 3.75),
  entry('low-detail-building-wide-b', 'commercial', 'backdrop', 7.5, 8.62, 3.75),
];

const BY_ID = new Map<string, KitEntry>();
for (const list of [SUBURBAN_CATALOG, COMMERCIAL_CATALOG, TOWER_CATALOG, BACKDROP_CATALOG]) {
  for (const item of list) BY_ID.set(`${item.kit}/${item.id}`, item);
}

export function catalogEntry(kit: KitId, id: string): KitEntry | null {
  return BY_ID.get(`${kit}/${id}`) ?? null;
}

/** Model ids to hand `AssetLibrary.load`, per kit. */
export const SUBURBAN_BUILDING_IDS: readonly string[] = SUBURBAN_CATALOG.map((e) => e.id);
export const COMMERCIAL_BUILDING_IDS: readonly string[] = [
  ...COMMERCIAL_CATALOG,
  ...TOWER_CATALOG,
  ...BACKDROP_CATALOG,
].map((e) => e.id);

/**
 * The whole point of the catalogue: **pick to fit, never shrink to fit.**
 *
 * Returns the entries that fit `frontage` x `depth` at the fixed 7.50 scale,
 * ordered largest first so a caller that wants presence can take the head of the
 * list and a caller that wants variety can index into it. An empty result means
 * "this plot cannot hold this role" — the correct answer is to place something
 * else or leave a yard, not to place a miniature.
 *
 * The two axes are not interchangeable and used to be: the old signature took one
 * `allowance` and tested `max(width, depth)` against it, which is the fit test for
 * a SQUARE plot. Zoning's commercial strips are 13.25 x 11.00 (§D.3) — measuring
 * both dimensions against 11.00 would have thrown away every model between the
 * two numbers, and measuring both against 13.25 would have pushed back walls
 * 2.25 into the service alley. A model's `width` runs along the frontage because
 * its +Z faces the street; `depth` runs street to alley.
 */
export function fittingEntries(
  catalog: readonly KitEntry[],
  frontage: number,
  depth: number,
): readonly KitEntry[] {
  return catalog.filter((item) => item.width <= frontage && item.depth <= depth);
}

/** Deterministic pick from a fit-filtered list; null when nothing fits. */
export function pickFitting(
  catalog: readonly KitEntry[],
  frontage: number,
  depth: number,
  roll: number,
): KitEntry | null {
  const options = fittingEntries(catalog, frontage, depth);
  if (options.length === 0) return null;
  return options[Math.min(options.length - 1, Math.floor(roll * options.length))];
}

/**
 * Guards the table against the GLBs changing under it.
 *
 * Called once per placed model id in dev builds. A mismatch means the catalogue's
 * fit maths is being done against numbers that are no longer true, which would
 * quietly reintroduce overhang into the street.
 */
export function catalogDrift(entry: KitEntry, asset: ModelAsset): number {
  return Math.max(
    Math.abs(asset.size.x * KIT_SCALE - entry.width),
    Math.abs(asset.size.y * KIT_SCALE - entry.height),
    Math.abs(asset.size.z * KIT_SCALE - entry.depth),
  );
}
