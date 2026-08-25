/**
 * "Is there a building standing here?" — the query nothing in the world could answer.
 *
 * Every ground-scatter layer already knows how to avoid a road: `plantableAt`
 * tests the road bands, `grassWeightAt` reads the splat mask. Neither of them has
 * ever known about a *building*, which is why the town hall grew grass through
 * its floor and the bakery had a shrub behind the counter. The zoning module's
 * plot rectangles are not a substitute: `CityDistrict` skips 10-20 % of plots by
 * dice roll, jitters what it does place, and fits a kit model that is smaller
 * than its plot — testing against plots would leave bald yards everywhere a
 * building was never built.
 *
 * So this is fed the *actual* placements, after the city is built, and answers
 * from a uniform hash grid. The scatter layers call it per candidate — tens of
 * thousands of times per rebuild — so the query has to be O(1), not a walk of
 * two hundred rectangles.
 *
 * Module-level state, deliberately: `buildGrassField` runs inside the `Terrain`
 * constructor, long before any building exists, and threading a registry through
 * that constructor to reach one `continue` statement would touch six signatures
 * to say something every scatter layer wants to ask. `clear()` exists so a world
 * rebuild does not inherit the last world's blocks.
 */

const CELL = 8;

type Footprint = {
  readonly x: number;
  readonly z: number;
  readonly hx: number;
  readonly hz: number;
  readonly cos: number;
  readonly sin: number;
};

/** What a placement has to look like to be registered. `CityDistrict` owns these. */
export interface FootprintSource {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly size: { readonly x: number; readonly z: number };
}

let footprints: Footprint[] = [];
let grid = new Map<number, number[]>();

function key(ci: number, cj: number): number {
  // Cell indices are small (the playable half is a few hundred metres), so a
  // 16-bit interleave is a plain integer key with no string allocation.
  return ((ci + 4096) << 13) | (cj + 4096);
}

/**
 * Replaces the registry with these placements.
 *
 * The margin is baked in here rather than at query time: a blade of grass whose
 * *root* is outside the wall still leans through it, and a shrub placed flush to
 * a plinth reads as growing out of the brickwork. Half a metre of skirt is what
 * it takes for the wall line to stay clean at gameplay camera height.
 */
export function registerBuildingFootprints(sources: readonly FootprintSource[]): void {
  footprints = [];
  grid = new Map();
  for (const source of sources) {
    const hx = source.size.x / 2 + 0.5;
    const hz = source.size.z / 2 + 0.5;
    const cos = Math.cos(source.yaw);
    const sin = Math.sin(source.yaw);
    const index = footprints.length;
    footprints.push({ x: source.x, z: source.z, hx, hz, cos, sin });

    // Bucket by the rotated box's world-axis-aligned bounds, so a 45°-yawed
    // building still lands in every cell it can possibly answer for.
    const ax = Math.abs(hx * cos) + Math.abs(hz * sin);
    const az = Math.abs(hx * sin) + Math.abs(hz * cos);
    const minI = Math.floor((source.x - ax) / CELL);
    const maxI = Math.floor((source.x + ax) / CELL);
    const minJ = Math.floor((source.z - az) / CELL);
    const maxJ = Math.floor((source.z + az) / CELL);
    for (let cj = minJ; cj <= maxJ; cj += 1) {
      for (let ci = minI; ci <= maxI; ci += 1) {
        const k = key(ci, cj);
        const bucket = grid.get(k);
        if (bucket) bucket.push(index);
        else grid.set(k, [index]);
      }
    }
  }
}

/** Drops every registered footprint. Call before rebuilding a world. */
export function clearBuildingFootprints(): void {
  footprints = [];
  grid = new Map();
}

/** True if (x, z) is under a building — nothing may be planted there. */
export function insideBuilding(x: number, z: number): boolean {
  const bucket = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!bucket) return false;
  for (const index of bucket) {
    const f = footprints[index];
    const dx = x - f.x;
    const dz = z - f.z;
    // Into the box's own frame; `sin` is negated because this is the inverse rotation.
    const localX = dx * f.cos + dz * f.sin;
    const localZ = -dx * f.sin + dz * f.cos;
    if (Math.abs(localX) <= f.hx && Math.abs(localZ) <= f.hz) return true;
  }
  return false;
}

/** How many footprints are registered. Diagnostics only. */
export function buildingFootprintCount(): number {
  return footprints.length;
}
