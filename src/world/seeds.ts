/**
 * The world's seed streams, in one table.
 *
 * Every deterministic system draws `createSeededRandom(WORLD.seed + SEED_OFFSET.x)`
 * (CLAUDE.md: `Math.random()` is banned in gameplay code). The offsets used to be
 * bare literals scattered through the placers — `WORLD.seed + 4201` here,
 * `+ 3301` there — which made two questions unanswerable without grepping:
 * *is this offset already taken?* and *what does this stream drive?*
 *
 * The numbers are the ones already in the field. Changing any of them reshuffles
 * a system's output and invalidates every capture baselined against it, so they
 * are append-only: add a new offset, never repurpose an old one.
 *
 * Spec: ROAD_AND_ZONING §G H3.
 */
export const SEED_OFFSET = {
  /** Interior furnishing (`InteriorKit`) and the kit-model plot rolls. */
  interiors: 3301,
  /** Which named venue lands on which plot (`placeVenues`). */
  venues: 4201,
  /** The backdrop skyline outside the lattice. */
  skyline: 5107,
  /** Planters and street trees down the pavement. */
  streetFurniture: 6113,
  /**
   * Alley dressing and loading-bay occupancy (§D.4/§D.5). Separate from the kit
   * stream so re-rolling a shopfront cannot silently empty an alley — the "at
   * least one free bay per alley" rule is a safety property, not a cosmetic one.
   */
  alleys: 7307,
  /**
   * Roof and wall colour + construction (`KitSurfaces`, ART_BIBLE §7.3/§7.4).
   *
   * Its own stream on purpose: the façade scheme has to be re-rollable — it is
   * the most visible thing in the district and the one most likely to be tuned —
   * without moving a single building, and sharing `interiors` would have meant
   * every colour tweak reshuffled the whole town's model choice with it.
   */
  facades: 8419,
} as const;

export type SeedStream = keyof typeof SEED_OFFSET;
