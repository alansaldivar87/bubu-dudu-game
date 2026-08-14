/**
 * The registry behind `NpcSystemOptions.anchors`.
 *
 * `PlacedVenue.anchors` has been emitted for every venue since the catalogue
 * landed and read by nobody; `NpcDirector.anchorNode` has queried an
 * `AnchorRegistry` that was never passed. This is that registry — a uniform grid
 * over the anchor points, with claims so two townsfolk never take the same stool.
 *
 * Three things this file exists to get right:
 *
 * 1. **`'social'` is a GROUP, not a kind.** `NpcDirector.anchorNode` queries
 *    `'social'` ([NpcDirector.ts:1394](../systems/NpcDirector.ts)), but the seven
 *    `AnchorPoint['kind']` values do not include it. A registry keyed strictly on
 *    kind returns 0 forever and the seam looks wired while doing nothing — the
 *    worst possible failure, because it is invisible. `KIND_GROUPS` resolves the
 *    alias here so N needs no edit.
 * 2. **Generations, because interiors are evicted.** `InteriorSystem` streams
 *    rooms in and out (stage 2 registers their anchors through `addAnchors`). A
 *    baker holding a claim on a counter that has since been torn down must get a
 *    clean `false`, not a ghost claim on a reused slot. The generation rides in
 *    the high bits of `AnchorHandle.id`, so `AnchorHandle` needs no new field and
 *    N's interface is untouched.
 * 3. **Zero allocation on query.** One pooled handle per slot, handed out by
 *    reference. `anchorNode` runs on every re-plan for up to 90 agents.
 *
 * Determinism: `query` walks cells in a fixed `cx`-then-`cz` order and each cell
 * in insertion order, so the candidate list for a given position is identical
 * across runs. The caller's rng draw is what varies, which is the point (§5.1).
 */

import type { AnchorHandle, AnchorRegistry } from '../systems/NpcDirector';
import type { AnchorPoint, VenueRegistry } from './VenueCatalogue';

/**
 * Aliases `NpcDirector` (and, later, the business sim) may query by name. A kind
 * not listed here is matched literally, so `query('bench', …)` still works.
 *
 * `'social'` deliberately excludes `counter`, `desk` and `door`: those are places
 * of WORK and thresholds. A townsperson sent to "somewhere social" who ends up
 * behind a shop counter reads as a bug even though nothing crashed.
 */
const KIND_GROUPS: Record<string, readonly AnchorPoint['kind'][]> = {
  social: ['bench', 'easel', 'queue'],
  work: ['counter', 'desk'],
};

/**
 * Grid pitch, in world units. Venue anchors cluster hard (four or five inside one
 * shopfront), so the grid is coarse on purpose: it exists to keep a 60–80 gu
 * `anchorNode` query from scanning the whole town, not to separate stools.
 */
const CELL = 16;

/** Slot index occupies the low bits of a handle id; the generation rides above. */
const SLOT_BITS = 16;
const SLOT_MASK = (1 << SLOT_BITS) - 1;

export interface AnchorIndexDiagnostics {
  /** Live anchors, across all owners. */
  readonly anchors: number;
  /** Slots currently claimed at least once. */
  readonly claimed: number;
  /** Total seats taken (an anchor with `capacity: 3` can contribute 3). */
  readonly occupancy: number;
  readonly owners: number;
  readonly cells: number;
  /**
   * Lifetime `query` calls, and how many returned at least one anchor.
   *
   * These two exist because of how this seam fails. A mis-keyed query — the
   * `'social'` alias being the live example — returns 0 every time while the
   * anchor count, the owner count and the cell count all look perfectly healthy,
   * and the caller's fallback quietly papers over it. `queries` climbing with
   * `hits` pinned at 0 is that bug, visible without a debugger.
   */
  readonly queries: number;
  readonly hits: number;
}

export interface AnchorIndex extends AnchorRegistry {
  /**
   * Register a group of anchors under `owner`. Re-registering the same owner
   * replaces its previous set — the natural call for an interior that rebuilds.
   */
  addAnchors(owner: string, anchors: readonly AnchorPoint[]): void;
  /** Drop `owner`'s anchors and invalidate every handle anyone still holds. */
  removeAnchors(owner: string): void;
  diagnostics(): AnchorIndexDiagnostics;
}

interface Slot {
  owner: string;
  /** Mutable so a slot can be recycled; the generation bump is what protects it. */
  handle: AnchorHandle;
  live: boolean;
}

export function createAnchorIndex(): AnchorIndex {
  const slots: Slot[] = [];
  /** Parallel to `slots`, indexed by slot. Typed because these are the hot fields. */
  let capacity = new Uint16Array(64);
  let claimed = new Uint16Array(64);
  let generation = new Uint16Array(64);
  const freeSlots: number[] = [];
  const owners = new Map<string, number[]>();
  /** Cell key -> slot indices, in insertion order. */
  const cells = new Map<number, number[]>();
  let queries = 0;
  let hits = 0;

  function grow(needed: number): void {
    if (needed <= capacity.length) return;
    let size = capacity.length;
    while (size < needed) size *= 2;
    const nextCapacity = new Uint16Array(size);
    const nextClaimed = new Uint16Array(size);
    const nextGeneration = new Uint16Array(size);
    nextCapacity.set(capacity);
    nextClaimed.set(claimed);
    nextGeneration.set(generation);
    capacity = nextCapacity;
    claimed = nextClaimed;
    generation = nextGeneration;
  }

  function cellKey(x: number, z: number): number {
    // Bias by 512 cells so negative world coordinates (half the map) do not
    // collide with positive ones through the multiply.
    const cx = Math.floor(x / CELL) + 512;
    const cz = Math.floor(z / CELL) + 512;
    return cx * 1024 + cz;
  }

  function handleId(slot: number, gen: number): number {
    // Plain arithmetic, not `<<`: a 16-bit generation shifted left by 16 overflows
    // the sign bit of a 32-bit bitwise op and comes back negative.
    return slot + gen * (SLOT_MASK + 1);
  }

  function decode(id: number): { slot: number; gen: number } {
    const slot = id & SLOT_MASK;
    return { slot, gen: Math.floor(id / (SLOT_MASK + 1)) };
  }

  /** True when `handle` still refers to the anchor it was minted for. */
  function resolve(handle: AnchorHandle): number {
    const { slot, gen } = decode(handle.id);
    if (slot >= slots.length) return -1;
    const entry = slots[slot];
    if (!entry.live) return -1;
    if (generation[slot] !== gen) return -1;
    return slot;
  }

  function insert(owner: string, point: AnchorPoint): number {
    const slot = freeSlots.pop() ?? slots.length;
    grow(slot + 1);
    const gen = generation[slot];
    const handle: AnchorHandle = {
      id: handleId(slot, gen),
      kind: point.kind,
      x: point.x,
      y: point.y,
      z: point.z,
      yaw: point.yaw,
    };
    // `capacity: 0` would make an anchor permanently unclaimable while still
    // being returned by `query`, which reads as "the bench is always full".
    // Treat it as one seat — the catalogue means "a place to stand".
    capacity[slot] = Math.max(1, point.capacity);
    claimed[slot] = 0;
    const entry: Slot = { owner, handle, live: true };
    if (slot < slots.length) slots[slot] = entry;
    else slots.push(entry);

    const key = cellKey(point.x, point.z);
    const bucket = cells.get(key);
    if (bucket) bucket.push(slot);
    else cells.set(key, [slot]);
    return slot;
  }

  function evict(slot: number): void {
    const entry = slots[slot];
    if (!entry.live) return;
    entry.live = false;
    // Bump BEFORE the slot can be handed out again: every handle minted against
    // the old generation now fails `resolve`, which is the whole contract.
    generation[slot] = (generation[slot] + 1) & 0xffff;
    claimed[slot] = 0;
    capacity[slot] = 0;
    const key = cellKey(entry.handle.x, entry.handle.z);
    const bucket = cells.get(key);
    if (bucket) {
      const at = bucket.indexOf(slot);
      if (at >= 0) bucket.splice(at, 1);
      if (bucket.length === 0) cells.delete(key);
    }
    freeSlots.push(slot);
  }

  return {
    query(kind: string, x: number, z: number, radius: number, out: AnchorHandle[]): number {
      queries += 1;
      const kinds = KIND_GROUPS[kind];
      const r2 = radius * radius;
      const minCx = Math.floor((x - radius) / CELL);
      const maxCx = Math.floor((x + radius) / CELL);
      const minCz = Math.floor((z - radius) / CELL);
      const maxCz = Math.floor((z + radius) / CELL);
      let found = 0;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const bucket = cells.get((cx + 512) * 1024 + (cz + 512));
          if (!bucket) continue;
          for (const slot of bucket) {
            const entry = slots[slot];
            // Full anchors are omitted rather than returned-and-rejected: the
            // caller picks one at random from what comes back, and including
            // seats it cannot have makes it walk to an occupied bench.
            if (claimed[slot] >= capacity[slot]) continue;
            const point = entry.handle;
            if (kinds ? !kinds.includes(point.kind as AnchorPoint['kind']) : point.kind !== kind) {
              continue;
            }
            const dx = point.x - x;
            const dz = point.z - z;
            if (dx * dx + dz * dz > r2) continue;
            out.push(point);
            found += 1;
          }
        }
      }
      if (found > 0) hits += 1;
      return found;
    },

    claim(handle: AnchorHandle): boolean {
      const slot = resolve(handle);
      if (slot < 0) return false;
      if (claimed[slot] >= capacity[slot]) return false;
      claimed[slot] += 1;
      return true;
    },

    release(handle: AnchorHandle): void {
      const slot = resolve(handle);
      // A stale handle releasing into a recycled slot would hand a free seat to
      // whoever holds it now, so a generation mismatch is silently dropped.
      if (slot < 0) return;
      if (claimed[slot] > 0) claimed[slot] -= 1;
    },

    addAnchors(owner: string, anchors: readonly AnchorPoint[]): void {
      const existing = owners.get(owner);
      if (existing) {
        for (const slot of existing) evict(slot);
        existing.length = 0;
      }
      const list = existing ?? [];
      for (const point of anchors) list.push(insert(owner, point));
      owners.set(owner, list);
    },

    removeAnchors(owner: string): void {
      const existing = owners.get(owner);
      if (!existing) return;
      for (const slot of existing) evict(slot);
      owners.delete(owner);
    },

    diagnostics(): AnchorIndexDiagnostics {
      let anchors = 0;
      let claimedSlots = 0;
      let occupancy = 0;
      for (let slot = 0; slot < slots.length; slot += 1) {
        if (!slots[slot].live) continue;
        anchors += 1;
        if (claimed[slot] > 0) claimedSlots += 1;
        occupancy += claimed[slot];
      }
      return {
        anchors,
        claimed: claimedSlots,
        occupancy,
        owners: owners.size,
        cells: cells.size,
        queries,
        hits,
      };
    },
  };
}

/**
 * Load every placed venue's anchors, one owner per venue so stage 2's interiors
 * can replace a venue's set without disturbing its neighbours.
 */
export function indexVenueAnchors(registry: VenueRegistry): AnchorIndex {
  const index = createAnchorIndex();
  for (const venue of registry.all()) {
    if (venue.anchors.length > 0) index.addAnchors(venue.spec.id, venue.anchors);
  }
  return index;
}
