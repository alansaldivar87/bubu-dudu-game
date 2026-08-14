import { createSeededRandom } from '../utils/random';
import {
  CITY_STREETS,
  authoredHighwayDistanceAt,
  cityLineClass,
  cityParkRect,
  cityStreetOffsetAt,
  roadProfile,
} from './RoadNetwork';
import { SEED_OFFSET } from './seeds';
import type { VenueKind } from './VenueCatalogue';
import { CITY, WORLD } from './worldMap';

/**
 * Zoning — which block is allowed to be what, and the alleys that follow from it.
 *
 * ## Why this is its own module
 *
 * `DOWNTOWN_RADIUS` used to be the entire zoning system: one distance test that
 * picked a cell size and nothing else. Everything downtown got the same 30.00
 * cell whether it was a town hall or a corner shop, and nothing anywhere had a
 * back. That is what made the core read as one grey grid — a district of
 * free-standing boxes, each surrounded by its own moat of nothing.
 *
 * ROAD_AND_ZONING §D replaces it with a **pure function of the block centre**
 * returning one of four zones, and one enforced consequence: a commercial block
 * gets a service alley bisecting its larger interior, and a commercial plot is
 * only legal if it has rear access onto that alley plus a kerbside bay and a
 * loading bay. Shops therefore stand shoulder to shoulder in a shallow strip
 * with a real back lane behind them, which is what a high street actually is.
 *
 * ## Why it is not inside `CityDistrict.ts`
 *
 * The alleys are **real `lane`-class roads in the road graph**, not decorative
 * strips (§D.3) — that is what buys them the ribbon, the distance field, the
 * collision, the flattened terrain and the walk graph for free. So
 * `RoadNetwork.buildGraph()` has to read the block table, and `CityDistrict`
 * imports `RoadNetwork`. A zoning module inside `CityDistrict` would close that
 * loop the wrong way round.
 *
 * ## The two invariants that keep the circular import safe
 *
 * `RoadNetwork` imports `alleySegments()` from here and this module imports
 * `CITY` from `worldMap`, so all three sit in one ESM cycle. Exactly as in
 * `RoadNetwork`'s own header:
 *
 * 1. **Nothing here may read an imported binding at module-evaluation time.**
 *    Every use of `CITY`, `CITY_STREETS` and `roadProfile` is inside a function
 *    body, and the block table is lazily memoised.
 * 2. **Nothing here may call anything that needs the road graph.** `buildGraph()`
 *    calls `alleySegments()`, so a `highwayDistanceAt()` in the block table would
 *    recurse forever. The highway veto measures against the authored polylines
 *    via `authoredHighwayDistanceAt`, which is graph-free by construction.
 */

export type Zone = 'civic' | 'commercial' | 'residential' | 'park';

/** §D.1: the four blocks touching the boulevard crossing are the civic core. */
const CIVIC_RADIUS = 40.0;

/**
 * §D.1 keeps the constant — the commercial radius is still 96.00 — it just stops
 * being the whole of zoning. Derived rather than written as 96 so it stays right
 * if the district rectangle moves.
 *
 * A function, not a `const`, for invariant 1 in this module's header: a
 * top-level `Math.hypot(CITY.halfX, ...)` reads `CITY` while `worldMap` is still
 * evaluating and throws `Cannot access 'CITY' before initialization`. It did,
 * the first time this file ran.
 */
export function downtownRadius(): number {
  return Math.min(96, 0.55 * Math.hypot(CITY.halfX, CITY.halfZ));
}

/**
 * Target street frontage per zone (§D.1), replacing the single
 * suburban/downtown cell pair. Civic gets one plot per block because a town hall
 * facing a plaza is the point; commercial and residential subdivide at 15.00.
 */
const TARGET_FRONTAGE: Readonly<Record<Zone, number>> = {
  civic: 24.0,
  commercial: 15.0,
  residential: 15.0,
  park: 0,
};

/** §D.5: a marked bay is 6.00 long by 2.20 wide, with 1.00 clear at each end. */
const BAY_LENGTH = 6.0;
const BAY_WIDTH = 2.2;
const BAY_END_CLEARANCE = 1.0;
/** §D.5 rule 1: rear alley frontage a commercial plot must hold to be legal. */
const MIN_ALLEY_ACCESS = 8.0;
/** §D.5 rule 2. */
const MIN_FRONTAGE = 8.0;
const MIN_DEPTH = 8.0;
/** §D.5: 60 % of the loading bays carry a parked car. */
const BAY_OCCUPANCY = 0.6;

/**
 * §1.6 half the highway right-of-way. A commercial block whose interior the
 * highway passes through cannot have an alley: §D.4 requires both alley mouths
 * to be public *street* junctions and forbids dead ends, and an alley crossing a
 * 22 m/s carriageway at grade is neither. Such a block downgrades wholesale.
 */
const HIGHWAY_PLOT_CLEARANCE = 8.4;

/** Which zones each named venue may stand in (§D.6). */
export const VENUE_ZONES: Readonly<Record<VenueKind, readonly Zone[]>> = {
  // The four buildings that should face a plaza anyway.
  townhall: ['civic'],
  school: ['civic'],
  library: ['civic'],
  clinic: ['civic'],
  // The high-street cast: shallow shopfronts on the 9.00-deep strips.
  bakery: ['commercial'],
  cafe: ['commercial'],
  icecream: ['commercial'],
  florist: ['commercial'],
  toys: ['commercial'],
  post: ['commercial'],
  petshop: ['commercial'],
  music: ['commercial'],
  salon: ['commercial'],
  arcade: ['commercial'],
  police: ['commercial', 'civic'],
  // Big boxes: too deep for a 9.00 strip, so they take the district edge.
  grocer: ['residential'],
  fire: ['residential'],
  bank: ['residential', 'civic'],
  station: ['residential'],
  gym: ['residential'],
  // The pavilion belongs in Bellflower Park, which is content and lands with
  // §G C9 in phase 4. Until then it takes a residential plot rather than going
  // unplaced — a missing venue is a hole in the town, not a deferral.
  pavilion: ['park', 'residential'],
  home: ['residential'],
  apartment: ['residential'],
};

export interface AlleyLine {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  /** Which interior dimension the alley bisects — NOT the direction it runs. */
  readonly axis: 'x' | 'z';
  /** Stable route tag, mirroring `st:x:<v>` / `hwy:<n>` in the road graph. */
  readonly route: string;
}

export interface CityBlock {
  readonly index: number;
  /** Lattice cell indices. */
  readonly bx: number;
  readonly bz: number;
  /** Interior rectangle, after each bounding line's own setback (§A.3). */
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
  /** The four bounding lattice centre lines the interior was set back from. */
  readonly lineX0: number;
  readonly lineX1: number;
  readonly lineZ0: number;
  readonly lineZ1: number;
  readonly centreX: number;
  readonly centreZ: number;
  readonly interiorX: number;
  readonly interiorZ: number;
  readonly zone: Zone;
  /** True when §D.1 nominated `commercial` or `civic` and the veto overruled it. */
  readonly highwayVetoed: boolean;
  /** True when this block was pulled into the civic core to replace a vetoed one. */
  readonly civicPromoted: boolean;
  readonly alley: AlleyLine | null;
  /** Depth of each building strip either side of the alley; 0 without one. */
  readonly stripDepth: number;
}

export interface PlotBay {
  readonly x: number;
  readonly z: number;
  /** Along the bay's long axis. */
  readonly yaw: number;
  readonly occupied: boolean;
}

export interface ZonedPlot {
  readonly x: number;
  readonly z: number;
  /** Model +Z faces the street. */
  readonly yaw: number;
  /** Along the street; a footprint's WIDTH has to fit this. */
  readonly frontage: number;
  /** Street to rear boundary; a footprint's DEPTH has to fit this. */
  readonly depth: number;
  readonly zone: Zone;
  readonly block: number;
  readonly sector: number;
  /** Distance from the district centre; venues claim the nearest plots first. */
  readonly rank: number;
  readonly seed: number;
  /** True when the highway right-of-way intrudes: the plot stays a yard. */
  readonly highwayBlocked: boolean;
  /** Kerbside bay (§D.5 rule 3), null off a parking-band street. */
  readonly kerbBay: PlotBay | null;
  /** Alley loading bay (§D.5 rule 4), null without an alley. */
  readonly alleyBay: PlotBay | null;
  /** Length of rear boundary coincident with the alley ROW (§D.5 rule 1). */
  readonly alleyAccess: number;
  /** §D.5: the zone this plot was BORN in, before any downgrade. */
  readonly zonedAs: Zone;
}

export interface ZoningTotals {
  readonly blocks: number;
  readonly civic: number;
  readonly commercial: number;
  readonly residential: number;
  readonly park: number;
  readonly plots: number;
  readonly commercialPlots: number;
  readonly downgraded: number;
  readonly violations: number;
  readonly kerbBays: number;
  readonly alleyBays: number;
  readonly alleys: number;
  /** Blocks the highway veto pushed out of `commercial` / `civic`. */
  readonly highwayVetoed: number;
  /** Blocks promoted into the civic core to replace a vetoed one. */
  readonly civicPromoted: number;
  /** Plots the highway right-of-way swallowed; they stay yards. */
  readonly highwayBlocked: number;
}

// ---------------------------------------------------------------------------
// Zone assignment
// ---------------------------------------------------------------------------

/**
 * Bellflower Park's super-block (§C.4) — x in [-246, -150], z in [-208, -112].
 *
 * `RoadNetwork` owns it, because it is the road graph that has to truncate the
 * park's two interior lines out of the super-block; zoning is the second
 * consumer, not the author. Two derivations of the same rectangle would
 * eventually disagree, and the disagreement would read as a street running
 * through a lawn.
 */
const parkRect = cityParkRect;

/**
 * §D.1, verbatim: a pure function of the block centre. No randomness, no state,
 * unit-testable — which is the whole reason zoning stopped being a radius test
 * buried inside the plot loop.
 */
export function zoneOfBlock(cx: number, cz: number): Zone {
  const park = parkRect();
  if (park && cx >= park.x0 && cx <= park.x1 && cz >= park.z0 && cz <= park.z1) return 'park';
  const d = Math.hypot(cx - CITY.centerX, cz - CITY.centerZ);
  if (d <= CIVIC_RADIUS) return 'civic';
  if (d <= downtownRadius()) return 'commercial';
  return 'residential';
}

/** Half the right-of-way of the lattice line at `value` (§A.3). */
function setbackFor(axis: 'x' | 'z', value: number): number {
  return roadProfile(cityLineClass(axis, value)).rightOfWay / 2;
}

/** Sample spacing for the curve hull. 24 samples across a 48 m face. */
const HULL_STEP = 2.0;

/**
 * How far a bowed line reaches INTO the block it bounds, over one face (§B.4).
 *
 * Plot enumeration cannot read a line's value as a coordinate any more: a curved
 * line is at `value + offset(s)`, and the offset varies along the face. It takes
 * the **conservative hull** instead — the worst excursion into the block over 24
 * deterministic samples, never an average — because a plot placed against the
 * mean of a bow is a plot whose corner stands in the road at one end of it.
 *
 * `side` is +1 for the block's low-coordinate boundary (a positive offset eats
 * into the block) and -1 for its high one. Returns a non-negative number of
 * metres to add to the setback; 0 for every straight line, which is ten of the
 * twelve.
 */
function curveHull(
  axis: 'x' | 'z',
  value: number,
  from: number,
  to: number,
  side: 1 | -1,
): number {
  let worst = 0;
  const steps = Math.max(1, Math.ceil((to - from) / HULL_STEP));
  for (let i = 0; i <= steps; i += 1) {
    const offset = cityStreetOffsetAt(axis, value, from + ((to - from) * i) / steps) * side;
    if (offset > worst) worst = offset;
  }
  return worst;
}

/**
 * Which interior does the service alley halve (§D.3)?
 *
 * Two tests, in this order:
 *
 * 1. **Serviceable.** Bisecting `x` fronts every shop on the block's two x
 *    lines, so those lines must both carry a kerbside parking band — §D.5
 *    rule 3 spends no new corridor width, it takes the band the profile
 *    already has. An axis whose fronting lines lack one is not a shape
 *    preference to weigh, it is an illegal plot to refuse.
 * 2. **Shape.** Between two serviceable axes, halve the larger interior: the
 *    strips come out shallow and the frontage long.
 *
 * With neither axis serviceable the block keeps the shape answer and its plots
 * downgrade to residential downstream, which is the §D.5 failure path — never
 * a silent rejection that would punch a hole in the street wall.
 */
function bisectAxis(block: {
  interiorX: number;
  interiorZ: number;
  lineX0: number;
  lineX1: number;
  lineZ0: number;
  lineZ1: number;
}): 'x' | 'z' {
  const servable = (axis: 'x' | 'z'): boolean => {
    const [a, b] =
      axis === 'x' ? [block.lineX0, block.lineX1] : [block.lineZ0, block.lineZ1];
    return parkingBandCentre(axis, a) !== null && parkingBandCentre(axis, b) !== null;
  };
  const byShape: 'x' | 'z' = block.interiorX >= block.interiorZ ? 'x' : 'z';
  const other: 'x' | 'z' = byShape === 'x' ? 'z' : 'x';
  if (servable(byShape)) return byShape;
  if (servable(other)) return other;
  return byShape;
}

/** Does the highway right-of-way reach into this interior rectangle? */
function highwayIntrudes(x0: number, x1: number, z0: number, z1: number): boolean {
  const step = 2.0;
  for (let x = x0; x <= x1 + 1e-6; x = Math.min(x + step, x1 + 1e-9)) {
    for (let z = z0; z <= z1 + 1e-6; z = Math.min(z + step, z1 + 1e-9)) {
      if (authoredHighwayDistanceAt(x, z) < HIGHWAY_PLOT_CLEARANCE) return true;
      if (z >= z1) break;
    }
    if (x >= x1) break;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The block table
// ---------------------------------------------------------------------------

let blockCache: CityBlock[] | null = null;

/**
 * Two passes, because the veto is not a per-block decision.
 *
 * Pass 1 nominates a zone from the block centre (§D.1) and lets the highway
 * overrule it. Pass 2 repairs the civic core, and it has to be separate: the
 * Meadow Highway climbs x = -126 straight out of the town square, which is the
 * middle of the civic ring, so the veto ate two of the four civic blocks and
 * left the town hall and the school with nowhere legal to stand. Restoring the
 * count by promoting the nearest surviving commercial block is a global choice —
 * no single block can make it — so it cannot live inside the enumeration loop.
 *
 * The alley is derived last, once the zone has stopped moving. Deriving it in
 * pass 1 would cut a service lane through a block that pass 2 then promoted to
 * civic, and `alleySegments()` feeds the road graph — a stale alley there is a
 * road to nowhere, not a cosmetic mistake.
 */
function buildBlocks(): CityBlock[] {
  const { x: linesX, z: linesZ } = CITY_STREETS;
  const alleyRow = roadProfile('lane').rightOfWay;

  type Draft = Omit<CityBlock, 'zone' | 'highwayVetoed' | 'civicPromoted' | 'alley' | 'stripDepth'> & {
    zone: Zone;
    highwayVetoed: boolean;
    civicPromoted: boolean;
    intruded: boolean;
    distance: number;
  };
  const drafts: Draft[] = [];

  // --- Pass 1: nominate, then veto ------------------------------------------

  for (let bz = 0; bz < linesZ.length - 1; bz += 1) {
    for (let bx = 0; bx < linesX.length - 1; bx += 1) {
      // The setback is measured from where the line actually RUNS, not from its
      // nominal value: `CITY_STREETS` keeps the nominal numbers because they are
      // each line's identity (and every mask-extent consumer still wants them),
      // so the bow has to be added here.
      const faceZ0 = linesZ[bz];
      const faceZ1 = linesZ[bz + 1];
      const faceX0 = linesX[bx];
      const faceX1 = linesX[bx + 1];
      const x0 =
        faceX0 + setbackFor('x', faceX0) + curveHull('x', faceX0, faceZ0, faceZ1, 1);
      const x1 =
        faceX1 - setbackFor('x', faceX1) - curveHull('x', faceX1, faceZ0, faceZ1, -1);
      const z0 =
        faceZ0 + setbackFor('z', faceZ0) + curveHull('z', faceZ0, faceX0, faceX1, 1);
      const z1 =
        faceZ1 - setbackFor('z', faceZ1) - curveHull('z', faceZ1, faceX0, faceX1, -1);
      const interiorX = x1 - x0;
      const interiorZ = z1 - z0;
      if (interiorX < 6 || interiorZ < 6) continue;

      const centreX = (x0 + x1) / 2;
      const centreZ = (z0 + z1) / 2;
      drafts.push({
        index: drafts.length,
        bx,
        bz,
        x0,
        x1,
        z0,
        z1,
        lineX0: linesX[bx],
        lineX1: linesX[bx + 1],
        lineZ0: linesZ[bz],
        lineZ1: linesZ[bz + 1],
        centreX,
        centreZ,
        interiorX,
        interiorZ,
        zone: zoneOfBlock(centreX, centreZ),
        highwayVetoed: false,
        civicPromoted: false,
        intruded: highwayIntrudes(x0, x1, z0, z1),
        distance: Math.hypot(centreX - CITY.centerX, centreZ - CITY.centerZ),
      });
    }
  }

  const civicNominated = drafts.filter((d) => d.zone === 'civic').length;
  for (const draft of drafts) {
    if (!draft.intruded) continue;
    if (draft.zone !== 'commercial' && draft.zone !== 'civic') continue;
    draft.zone = 'residential';
    draft.highwayVetoed = true;
  }

  // --- Pass 2: put the civic core back ---------------------------------------

  let missing = civicNominated - drafts.filter((d) => d.zone === 'civic').length;
  if (missing > 0) {
    const candidates = drafts
      .filter((d) => d.zone === 'commercial' && !d.intruded)
      .sort((a, b) => a.distance - b.distance || a.index - b.index);
    for (const draft of candidates) {
      if (missing <= 0) break;
      draft.zone = 'civic';
      draft.civicPromoted = true;
      missing -= 1;
    }
  }

  // --- Derive the alleys from the settled zones ------------------------------

  return drafts.map((draft) => {
    let alley: AlleyLine | null = null;
    let stripDepth = 0;
    if (draft.zone === 'commercial') {
      // §D.3: bisect the LARGER interior, so the strips come out shallow and
      // the frontage long — a shopfront row, not a pair of deep sheds.
      //
      // Shape is the preference, not the rule. Bisecting one axis puts every
      // shopfront on the OTHER pair of streets, and §D.5 rule 3 requires each
      // shop to take a kerbside bay out of the street it fronts — so an axis
      // whose fronting lines have no parking band cannot produce a legal
      // commercial plot at all. The boulevard is exactly that: four travel
      // lanes and a planted median, no kerbside band anywhere in the profile.
      // The straight lattice hid this (the two blocks that could hit it were
      // wider than they were deep, so shape already picked the other axis);
      // curving x = -150 shaved 4.00 off their interiorX, flipped the shape
      // test, and put four shopfronts on the boulevard with nowhere to park.
      // Shape decides between two legal axes; it does not get to pick an
      // illegal one.
      const axis = bisectAxis(draft);
      stripDepth = ((axis === 'x' ? draft.interiorX : draft.interiorZ) - alleyRow) / 2;
      // The mouth has to land on where the bounding street RUNS, not on its
      // nominal value — otherwise a bowed street leaves the alley ending up to
      // 4 m short of (or 4 m past) the carriageway, and `buildGraph` would
      // either weld a junction into open pavement or fail to weld one at all.
      alley =
        axis === 'x'
          ? {
              ax: draft.centreX,
              az: draft.lineZ0 + cityStreetOffsetAt('z', draft.lineZ0, draft.centreX),
              bx: draft.centreX,
              bz: draft.lineZ1 + cityStreetOffsetAt('z', draft.lineZ1, draft.centreX),
              axis,
              route: `alley:x:${draft.centreX}:${draft.bz}`,
            }
          : {
              ax: draft.lineX0 + cityStreetOffsetAt('x', draft.lineX0, draft.centreZ),
              az: draft.centreZ,
              bx: draft.lineX1 + cityStreetOffsetAt('x', draft.lineX1, draft.centreZ),
              bz: draft.centreZ,
              axis,
              route: `alley:z:${draft.centreZ}:${draft.bx}`,
            };
    }
    const { intruded: _intruded, distance: _distance, ...block } = draft;
    return { ...block, alley, stripDepth };
  });
}

export function cityBlocks(): readonly CityBlock[] {
  if (!blockCache) blockCache = buildBlocks();
  return blockCache;
}

/**
 * The alleys, as raw segments for `RoadNetwork.buildGraph()` to promote into
 * `lane` edges. Endpoints sit on the bounding streets' centre lines, so each
 * mouth becomes a real junction node with a deck, a stop control and — for the
 * two collinear pairs that meet on a boulevard — one shared four-way crossing.
 */
export function alleySegments(): readonly AlleyLine[] {
  const out: AlleyLine[] = [];
  for (const block of cityBlocks()) if (block.alley) out.push(block.alley);
  return out;
}

// ---------------------------------------------------------------------------
// Plots
// ---------------------------------------------------------------------------

function cellHash(bx: number, bz: number, cx: number, cz: number): number {
  let hash = 2166136261;
  for (const value of [bx, bz, cx, cz]) {
    hash ^= value + 0x9e3d;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function sectorOf(x: number, z: number): number {
  return (x < CITY.centerX ? 0 : 1) + (z < CITY.centerZ ? 0 : 2);
}

/** Yaw that turns a model's +Z front towards (dx, dz), snapped to the grid. */
function faceYaw(dx: number, dz: number): number {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? Math.PI / 2 : -Math.PI / 2;
  return dz >= 0 ? 0 : Math.PI;
}

function plotCount(extent: number, zone: Zone): number {
  const target = TARGET_FRONTAGE[zone] || 15;
  return Math.max(1, Math.min(3, Math.round(extent / target)));
}

/**
 * Lateral offset from a street's centre line to the middle of its kerbside
 * parking band, or null on a class that has none. §D.5 rule 3 spends no new
 * corridor width: the bay is the `street` profile's existing 2.20 band.
 */
function parkingBandCentre(axis: 'x' | 'z', line: number): number | null {
  const profile = roadProfile(cityLineClass(axis, line));
  // Walk outward from the centre line. Profiles are symmetric, so the second
  // half of the band list is one side of the road; `ceil` steps over a centred
  // median (the arterial's) rather than counting half of it as offset.
  let offset = 0;
  for (let i = Math.ceil(profile.bands.length / 2); i < profile.bands.length; i += 1) {
    const b = profile.bands[i];
    if (b.kind === 'sidewalk' || b.kind === 'verge') break;
    if (b.kind === 'parking') return offset + b.width / 2;
    offset += b.width;
  }
  return null;
}

/**
 * Does the highway reach into this plot? Tests the plot RECTANGLE.
 *
 * The first draft tested the circumscribed circle — `distance < halfDiagonal +
 * clearance` — and it condemned the civic block at (-127.75, -137.75). That
 * plot is 26.50 square, so its half-diagonal is 18.74; the Meadow Highway ends
 * 25.80 away at the town square; 18.74 + 8.40 > 25.80, so a plot the highway
 * never comes within 25 units of was declared unbuildable and the town hall
 * went homeless. Worse, it disagreed with `highwayIntrudes`, which samples the
 * block rectangle — the block table said "buildable" and the plot table said
 * "yard" about the same ground. One test, one rectangle, one answer.
 */
function highwayBlocks(x: number, z: number, halfX: number, halfZ: number): boolean {
  return highwayIntrudes(x - halfX, x + halfX, z - halfZ, z + halfZ);
}

let plotCache: ZonedPlot[] | null = null;

function buildPlots(): ZonedPlot[] {
  const blocks = cityBlocks();
  const laneHalfTravel = roadProfile('lane').carriageway / 2;
  const random = createSeededRandom(WORLD.seed + SEED_OFFSET.alleys);
  const out: ZonedPlot[] = [];

  for (const block of blocks) {
    if (block.zone === 'park') continue;

    // --- commercial: two strips either side of the alley --------------------
    if (block.alley) {
      // `bisect` names the halved dimension, so it is also the ACROSS axis of
      // both strips; frontage is measured along the other one.
      const bisect = block.alley.axis;
      const alongLow = bisect === 'x' ? block.z0 : block.x0;
      const alongHigh = bisect === 'x' ? block.z1 : block.x1;
      const count = plotCount(alongHigh - alongLow, 'commercial');
      const frontage = (alongHigh - alongLow) / count;
      const depth = block.stripDepth;
      const alleyCentre = bisect === 'x' ? block.centreX : block.centreZ;
      const baysFit = frontage >= BAY_LENGTH + 2 * BAY_END_CLEARANCE;

      for (const side of [-1, 1] as const) {
        // side -1 = the low-coordinate strip, fronting the low bounding street.
        const outerEdge =
          side < 0 ? (bisect === 'x' ? block.x0 : block.z0) : bisect === 'x' ? block.x1 : block.z1;
        const streetLine =
          side < 0
            ? bisect === 'x'
              ? block.lineX0
              : block.lineZ0
            : bisect === 'x'
              ? block.lineX1
              : block.lineZ1;
        const across = outerEdge - side * (depth / 2);
        const bandCentre = parkingBandCentre(bisect, streetLine);
        // The parking band on the plot's side of the fronting street.
        const kerbAcross = streetLine - side * (bandCentre ?? 0);
        // §D.5 rule 4: loading bay on the alley surface, 2.20 of the 6.40
        // shared width, leaving 4.20 clear to pass at 3.5 m/s.
        const bayAcross = alleyCentre + side * (laneHalfTravel - BAY_WIDTH / 2);

        for (let i = 0; i < count; i += 1) {
          const along = alongLow + (i + 0.5) * frontage;
          const x = bisect === 'x' ? across : along;
          const z = bisect === 'x' ? along : across;

          // §D.5 rule 3: the kerbside bay spends no new corridor width — it is
          // the `street` profile's existing 2.20 parking band, in front of the
          // shop rather than wherever a car happened to stop.
          const kerbBay: PlotBay | null =
            bandCentre === null || !baysFit
              ? null
              : {
                  x: bisect === 'x' ? kerbAcross : along,
                  z: bisect === 'x' ? along : kerbAcross,
                  yaw: bisect === 'x' ? 0 : Math.PI / 2,
                  occupied: random() < BAY_OCCUPANCY,
                };

          // Staggered half a bay on the high-side strip so opposing shops never
          // face each other's bay across a 6.40 alley.
          const bayAlong =
            alongLow +
            i * frontage +
            BAY_END_CLEARANCE +
            BAY_LENGTH / 2 +
            (side < 0 ? 0 : BAY_LENGTH / 2);
          const alleyBay: PlotBay | null = !baysFit
            ? null
            : {
                x: bisect === 'x' ? bayAcross : bayAlong,
                z: bisect === 'x' ? bayAlong : bayAcross,
                yaw: bisect === 'x' ? Math.PI / 2 : 0,
                occupied: random() < BAY_OCCUPANCY,
              };

          out.push({
            x,
            z,
            yaw: bisect === 'x' ? faceYaw(side, 0) : faceYaw(0, side),
            frontage,
            depth,
            zone: 'commercial',
            zonedAs: 'commercial',
            block: block.index,
            sector: sectorOf(x, z),
            rank: Math.hypot(x - CITY.centerX, z - CITY.centerZ),
            seed: cellHash(block.bx, block.bz, i, side),
            highwayBlocked: highwayBlocks(
              x,
              z,
              (bisect === 'x' ? depth : frontage) / 2,
              (bisect === 'x' ? frontage : depth) / 2,
            ),
            kerbBay,
            alleyBay,
            // A strip plot's rear boundary IS its frontage: the strip is a
            // rectangle with the street on one long side and the alley on the
            // other. That is the whole point of bisecting the larger interior.
            alleyAccess: frontage,
          });
        }
      }
      continue;
    }

    // --- civic / residential: the cell grid, per-zone target -----------------
    const cellsX = plotCount(block.interiorX, block.zone);
    const cellsZ = plotCount(block.interiorZ, block.zone);
    const cellX = block.interiorX / cellsX;
    const cellZ = block.interiorZ / cellsZ;
    const single = cellsX === 1 && cellsZ === 1;

    for (let cz = 0; cz < cellsZ; cz += 1) {
      for (let cx = 0; cx < cellsX; cx += 1) {
        const x = block.x0 + (cx + 0.5) * cellX;
        const z = block.z0 + (cz + 0.5) * cellZ;
        const yaw = single
          ? faceYaw(CITY.centerX - x, CITY.centerZ - z)
          : faceYaw(x - block.centreX, z - block.centreZ);
        // Frontage runs across the facing direction, depth along it.
        const facesX = Math.abs(Math.cos(yaw)) > 0.5;
        const frontage = facesX ? cellZ : cellX;
        const depth = facesX ? cellX : cellZ;
        out.push({
          x,
          z,
          yaw,
          frontage,
          depth,
          zone: block.zone,
          zonedAs: block.zone,
          block: block.index,
          sector: sectorOf(x, z),
          rank: Math.hypot(x - CITY.centerX, z - CITY.centerZ),
          seed: cellHash(block.bx, block.bz, cx, cz),
          highwayBlocked: highwayBlocks(x, z, cellX / 2, cellZ / 2),
          kerbBay: null,
          alleyBay: null,
          alleyAccess: 0,
        });
      }
    }
  }

  // §D.5: at least one bay in every alley stays empty. An alley that reads as
  // blocked is an alley a five-year-old will not enter, and that is the whole
  // feature lost to a bad dice roll.
  for (const block of blocks) {
    if (!block.alley) continue;
    const mine = out.filter((plot) => plot.block === block.index && plot.alleyBay);
    if (mine.length > 0 && mine.every((plot) => plot.alleyBay?.occupied)) {
      const last = mine[mine.length - 1];
      const index = out.indexOf(last);
      out[index] = { ...last, alleyBay: { ...last.alleyBay!, occupied: false } };
    }
  }

  return out;
}

/** Is a commercial plot legal under §D.5? All four tests, in spec order. */
function legalCommercial(plot: ZonedPlot): boolean {
  if (plot.alleyAccess < MIN_ALLEY_ACCESS) return false;
  if (plot.frontage < MIN_FRONTAGE || plot.depth < MIN_DEPTH) return false;
  if (!plot.kerbBay) return false;
  if (!plot.alleyBay) return false;
  return true;
}

export function cityPlots(): readonly ZonedPlot[] {
  if (plotCache) return plotCache;
  // §D.5 failure path: downgrade, never silently reject. Rejecting punches a
  // hole in the street wall, which §3's frontage-continuity rule forbids.
  plotCache = buildPlots().map((plot) =>
    plot.zone === 'commercial' && !legalCommercial(plot)
      ? { ...plot, zone: 'residential' as Zone }
      : plot,
  );
  return plotCache;
}

let totalsCache: ZoningTotals | null = null;

export function zoningTotals(): ZoningTotals {
  if (totalsCache) return totalsCache;
  const blocks = cityBlocks();
  const plots = cityPlots();
  const count = (zone: Zone): number => blocks.filter((b) => b.zone === zone).length;
  totalsCache = {
    blocks: blocks.length,
    civic: count('civic'),
    commercial: count('commercial'),
    residential: count('residential'),
    park: count('park'),
    plots: plots.length,
    commercialPlots: plots.filter((p) => p.zone === 'commercial').length,
    downgraded: plots.filter((p) => p.zonedAs === 'commercial' && p.zone !== 'commercial').length,
    // The hard invariant (§D.5): a plot still flying the commercial flag with no
    // alley edge or fewer than two bays. Asserted like `scaleClamped`.
    violations: plots.filter((p) => p.zone === 'commercial' && !legalCommercial(p)).length,
    kerbBays: plots.filter((p) => p.zone === 'commercial' && p.kerbBay).length,
    alleyBays: plots.filter((p) => p.zone === 'commercial' && p.alleyBay).length,
    alleys: blocks.filter((b) => b.alley).length,
    highwayVetoed: blocks.filter((b) => b.highwayVetoed).length,
    civicPromoted: blocks.filter((b) => b.civicPromoted).length,
    highwayBlocked: plots.filter((p) => p.highwayBlocked).length,
  };
  return totalsCache;
}

/** §F.2 test hook: the whole zoning decision, block by block. */
export function zoningReport(): {
  blocks: {
    cx: number;
    cz: number;
    zone: Zone;
    interiorX: number;
    interiorZ: number;
    alleyAxis: 'x' | 'z' | null;
    stripDepth: number;
    highwayVetoed: boolean;
    civicPromoted: boolean;
    plots: number;
    /** Of those plots, how many the highway right-of-way reaches into. */
    blocked: number;
  }[];
  totals: ZoningTotals;
} {
  const plots = cityPlots();
  return {
    blocks: cityBlocks().map((block) => ({
      cx: block.centreX,
      cz: block.centreZ,
      zone: block.zone,
      interiorX: block.interiorX,
      interiorZ: block.interiorZ,
      alleyAxis: block.alley?.axis ?? null,
      stripDepth: block.stripDepth,
      highwayVetoed: block.highwayVetoed,
      civicPromoted: block.civicPromoted,
      plots: plots.filter((plot) => plot.block === block.index).length,
      blocked: plots.filter((plot) => plot.block === block.index && plot.highwayBlocked).length,
    })),
    totals: zoningTotals(),
  };
}
