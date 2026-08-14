import type { FurnitureSlot, RoadNetwork } from './RoadNetwork';

/**
 * The town's bus-stop plan — ONE deterministic function of the road network,
 * consumed by two systems that must agree exactly:
 *
 * - [RoadSigns.ts](./RoadSigns.ts) builds the street furniture (flag, bench,
 *   shelter) at each stop and reserves the kerb so the §3 cadence yields.
 * - [TrafficSystem.ts](../systems/TrafficSystem.ts) maps each stop onto its
 *   serving lane so the rainbow microbus brakes, dwells and boards there.
 *
 * No RNG anywhere: like `furnitureSlots`, the plan is a pure function of the
 * span table, so both consumers can call it independently and get the same
 * stops without sharing state or a seed stream.
 *
 * Stops go on STREET spans only. The street's innermost right-hand travel band
 * is kerb-adjacent, so a bus at its lane offset stops right at the stop's kerb;
 * an arterial's lane hugs the median (2.70 from centre), which would have the
 * bus boarding passengers across a parking lane. Highways have no kerb at all.
 *
 * Side convention (see the handedness note where TrafficSystem builds lanes):
 * `offsetPoint` with a positive lateral lands LEFT of the t-increasing
 * direction, so a slot with `side = -1` is the RIGHT kerb of the t-increasing
 * lane — that lane serves it. `side = +1` is served by the t-decreasing lane.
 */

export interface BusStop extends FurnitureSlot {
  /** Stable id — index in the plan, used to pair queues with dwelling buses. */
  readonly id: number;
  /** Arc length along the stop's edge, metres (t * edge.length). */
  readonly s: number;
}

/** Kerb margin paid at intersection-deck span ends (clear of the crosswalk landing). */
const DECK_MARGIN = 4.0;
/** Smaller buffer at mid-kerb tessellation seams. */
const PLAIN_MARGIN = 2.0;
/** A span must offer this much clear kerb to host a shelter plus a stopped bus. */
const MIN_USABLE = 16;
/** Every Nth qualifying (span, side) station gets a stop; the rest stay plain kerb. */
const STATION_STRIDE = 4;
/** §3: furniture-zone props sit +0.60 from the curb face (matches FURNITURE_OFFSET). */
const KERB_OFFSET = 0.6;

let cache: { network: RoadNetwork; stops: readonly BusStop[] } | null = null;

export function planBusStops(network: RoadNetwork): readonly BusStop[] {
  if (cache && cache.network === network) return cache.stops;

  const stops: BusStop[] = [];
  const point = { x: 0, z: 0 };
  let station = -1;

  for (const span of network.spans()) {
    if (span.profile !== 'street') continue;
    const edge = network.edges[span.edge];
    if (!edge || edge.length <= 0) continue;
    const startMargin = span.startDeck ? DECK_MARGIN : PLAIN_MARGIN;
    const endMargin = span.endDeck ? DECK_MARGIN : PLAIN_MARGIN;
    const usable = span.s1 - span.s0 - startMargin - endMargin;
    if (usable < MIN_USABLE) continue;

    const profile = network.profile(span.profile);
    const lateral = profile.carriageway / 2 + KERB_OFFSET;
    const tangentX = (edge.points[2] - edge.points[0]) / edge.length;
    const tangentZ = (edge.points[3] - edge.points[1]) / edge.length;

    for (const side of [-1, 1] as const) {
      station += 1;
      if (station % STATION_STRIDE !== 0) continue;
      // Staggered: the two kerbs of one span never host stops face to face.
      const u = side === -1 ? 0.38 : 0.62;
      const s = span.s0 + startMargin + usable * u;
      const t = s / edge.length;
      network.offsetPoint(edge.id, t, lateral * side, point);
      stops.push({
        id: stops.length,
        edge: edge.id,
        t,
        s,
        side,
        position: { x: point.x, z: point.z },
        // Faces the carriageway — the inward normal for this side, exactly as
        // `furnitureSlots` computes it.
        yaw: Math.atan2(-tangentZ * side, tangentX * side),
        zone: 'furniture',
      });
    }
  }

  cache = { network, stops };
  return stops;
}
