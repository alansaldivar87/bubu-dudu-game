import { alleySegments } from './Zoning';
import { distanceToSegment, smoothstep } from './noise';
import { CITY, cityMaskAt } from './worldMap';

/**
 * The road network — geometry, graph and analytics.
 *
 * Extracted from `worldMap.ts` by landing **L1** (WORLD_STANDARDS §7.5) so that
 * agent **R** owns roads without contending with the five other importers of
 * `worldMap.ts`. `worldMap.ts` re-exports `CITY_STREETS`, `roadDistanceAt` and
 * `roadMaskAt` unchanged, so every existing consumer compiles untouched.
 *
 * ## Two invariants that must survive every future edit
 *
 * 1. **`roadDistanceAt` MUST NOT call `heightAt`** (WORLD_STANDARDS §7.3). `heightAt`
 *    calls `roadDistanceAt`; ribbons sample height, height never samples road geometry.
 * 2. **Nothing in this module may read a `worldMap.ts` binding at module-evaluation
 *    time.** `worldMap` imports this file, so under a circular ESM graph this module
 *    is evaluated *first* and `CITY` is still in its temporal dead zone. Every use of
 *    `CITY` / `cityMaskAt` below is therefore inside a function body, and all derived
 *    state (`CITY_STREETS`, the graph, crosswalks, furniture, the sidewalk graph) is
 *    lazily memoised. Laziness also keeps world-build cost identical to the
 *    pre-extraction baseline: nothing beyond the distance field is computed unless a
 *    consumer asks for it.
 * 3. **`buildGraph` may only call zoning functions that do not need the graph.**
 *    `Zoning.ts` joined the cycle when the service alleys became `lane` edges
 *    (§D.3): this module reads `alleySegments()`, and that module reads
 *    `CITY_STREETS` / `roadProfile` / `authoredHighwayDistanceAt` back. All three
 *    are graph-free by construction. A `highwayDistanceAt` inside zoning would
 *    recurse through `buildGraph` forever, which is why the authored variant
 *    exists.
 */

// ---------------------------------------------------------------------------
// Shared types
//
// TODO(H/L2): §7.2 puts `Rng` / `Vec2` / `Bounds2` in `src/core/types.ts`. That file
// is owned by H and lands with L2, so they are declared locally here and re-pointed
// at the shared module then. They are structurally identical, so the swap is a
// one-line import change with no call-site churn.
// ---------------------------------------------------------------------------

export type Rng = () => number;
export type Vec2 = { x: number; z: number };
export interface Bounds2 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

// ---------------------------------------------------------------------------
// §7.3 seam types
// ---------------------------------------------------------------------------

export type RoadClass = 'highway' | 'arterial' | 'street' | 'lane' | 'path';
export type BandKind =
  | 'verge'
  | 'sidewalk'
  | 'curb'
  | 'gutter'
  | 'parking'
  | 'travel'
  | 'median'
  | 'shoulder';
export type Surface = 'asphalt' | 'concrete' | 'gravel' | 'grass';

export interface ProfileBand {
  readonly kind: BandKind;
  /** World units, §2.2. */
  readonly width: number;
  readonly surface: Surface;
  /** 0 road, +0.15 sidewalk (§1.6). */
  readonly heightOffset: number;
}

export interface MarkingPlan {
  readonly centreLine: 'none' | 'double-yellow-solid' | 'single-white-dashed';
  readonly laneLine: 'none' | 'white-dashed';
  readonly edgeLine: boolean;
  readonly parkingTicks: boolean;
}

export interface RoadProfile {
  readonly id: RoadClass;
  /** Left verge -> right verge, ordered; widths sum to `rightOfWay`. */
  readonly bands: readonly ProfileBand[];
  readonly carriageway: number;
  readonly rightOfWay: number;
  readonly curbHeight: number;
  readonly travelLanes: number;
  readonly markings: MarkingPlan;
  /** m/s, §2.2. */
  readonly speedLimit: number;
}

export type NodeControl = 'none' | 'stop' | 'signal';

export interface RoadNode {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  /** 3.00 (§2.5). */
  readonly cornerRadius: number;
  /** Edge ids incident to this node. */
  readonly approaches: readonly number[];
  readonly control: NodeControl;
  /** Deterministic phase offset in seconds, derived from id; drives signals + NPCs. */
  readonly signalOffset: number;
}

export interface RoadEdge {
  readonly id: number;
  readonly a: number;
  readonly b: number;
  /** x,z pairs. */
  readonly points: Float32Array;
  readonly profile: RoadClass;
  /** Arc length in world units. */
  readonly length: number;
  /**
   * Stable route id grouping edges into one named street: `hwy:<n>` for an
   * authored highway polyline, `st:x:<value>` / `st:z:<value>` for a lattice
   * line. Purely an identity tag — geometry and the distance field ignore it.
   * Display names live in [streetNames.ts](./streetNames.ts), not here.
   */
  readonly route: string;
}

export interface Crosswalk {
  readonly node: number;
  /** The approach it crosses. */
  readonly edge: number;
  readonly centre: Vec2;
  /** Along the crossing, unit length. */
  readonly tangent: Vec2;
  /** = carriageway. */
  readonly width: number;
  /** 3.60. */
  readonly depth: number;
}

export interface FurnitureSlot {
  readonly edge: number;
  /** 0..1 along the edge. */
  readonly t: number;
  readonly side: -1 | 1;
  /** Already offset from the curb face. */
  readonly position: Vec2;
  /** Faces the carriageway. */
  readonly yaw: number;
  readonly zone: 'furniture' | 'frontage' | 'gutter' | 'parking';
}

export interface SidewalkGraph {
  /** x,z pairs, on the through-zone centre line. */
  readonly nodes: Float32Array;
  readonly edges: Int32Array;
  /** CSR adjacency. */
  readonly offsets: Int32Array;
  nearestNode(x: number, z: number): number;
  /** A*, LRU-cached by (from,to). Returns the number of node ids written to `out`. */
  path(from: number, to: number, out: Int32Array): number;
  /** True when the adjacency slot steps across a carriageway. */
  isCrossing(edgeIndex: number): boolean;
  /**
   * Seconds a pedestrian arriving NOW must wait before stepping into this slot.
   * `signalPhase` is the controlling node's phase 0..1 (`RoadNetwork.signalPhase`).
   * 0 for non-crossing slots at any phase, and for crossings at stop-controlled
   * nodes (vehicles yield there). At a signal, the walk window for a crossing is
   * the conflicting street's red: it opens with the perpendicular green and
   * closes 1.5 s (the amber) before the conflicting green returns.
   */
  crosswalkPenalty(edgeIndex: number, signalPhase: number): number;
}

export interface RoadNetwork {
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  readonly bounds: Bounds2;
  profile(cls: RoadClass): RoadProfile;
  /** Distance to the nearest carriageway CENTRE LINE. MUST NOT call heightAt(). */
  distanceTo(x: number, z: number): number;
  /** 0..1 paved mask, feathered; drives the terrain splat asphalt channel. */
  maskAt(x: number, z: number): number;
  classAt(x: number, z: number): RoadClass | null;
  sample(edge: number, t: number, out: Vec2): { tangentX: number; tangentZ: number };
  offsetPoint(edge: number, t: number, lateral: number, out: Vec2): void;
  nearestEdge(x: number, z: number): { edge: number; t: number; lateral: number };
  crosswalks(): readonly Crosswalk[];
  furnitureSlots(): readonly FurnitureSlot[];
  sidewalkGraph(): SidewalkGraph;
  /** §2.5 intersection decks: trimmed legs + corner returns. Added by landing R. */
  intersections(): readonly RoadIntersection[];
  /** Ribbon spans: edge arc-length ranges with the intersection decks cut out. */
  spans(): readonly RoadSpan[];
  /** Near-collinear 2-leg nodes, where ribbons mitre instead of decking. */
  joints(): readonly RoadJoint[];
  /** Seconds-based phase for a node: 0..1 within the 19 s cycle (§2.6). */
  signalPhase(node: number, elapsed: number): number;
}

/**
 * One approach into an intersection: a direction the carriageway leaves the node
 * in, plus the arc length at which its ribbon starts.
 *
 * `trim` is the §2.5 corner-arc tangent point measured from the node centre. For
 * two orthogonal streets it is `5.40 (crossing half-width) + 3.00 (corner radius)
 * = 8.40`; for a skew crossing it grows with `1 / sin(angle)`, which is what keeps
 * a diagonal highway from slicing a wedge out of the cross street's ribbon.
 */
export interface IntersectionLeg {
  readonly edge: number;
  /** Parameter of the node along that edge, 0..1. */
  readonly t: number;
  /** Unit direction the carriageway leaves the node in. */
  readonly direction: Vec2;
  /**
   * `(-d.z, d.x)`. In this Y-up right-handed frame that is the RIGHT of
   * `direction` (check: direction (1,0) = east gives (0,1) = +z = south, and
   * south is on your right facing east). It was long documented as the
   * "left-hand normal", which is what put every signal mast on the wrong kerb.
   *
   * `direction` LEAVES the node, so a driver approaching has travel direction
   * `-direction` and their right is `-normal`. Near-side devices (stop signs)
   * therefore use `-normal`; far-side devices (signal masts, which serve the
   * driver travelling `+direction`) use `+normal`.
   */
  readonly normal: Vec2;
  readonly halfWidth: number;
  readonly sidewalkWidth: number;
  readonly curbHeight: number;
  readonly profile: RoadClass;
  readonly trim: number;
}

/**
 * The curb return between two adjacent legs (CCW order).
 *
 * The return is a quadratic Bezier from leg `from`'s left corner to leg `to`'s
 * right corner with `control` at the intersection of the two carriageway edge
 * lines. A quadratic through that control point is tangent to both edge lines at
 * its endpoints by construction, so the deck boundary meets each ribbon end with
 * G1 continuity and never self-intersects — which a fitted circular arc does as
 * soon as the two legs want different trims.
 *
 * `straight: true` marks the degenerate pair (the far side of a T-junction, where
 * the through street simply runs past the stem mouth): the two edge lines are the
 * same line, the boundary is a chord, and the sidewalk patch is a rectangle.
 */
export interface IntersectionCorner {
  readonly from: number;
  readonly to: number;
  readonly control: Vec2;
  /** Intersection of the two lot lines — the outer corner of the sidewalk patch. */
  readonly outer: Vec2;
  readonly straight: boolean;
}

export interface RoadIntersection {
  readonly node: number;
  readonly position: Vec2;
  readonly control: NodeControl;
  readonly cornerRadius: number;
  /** Sorted counter-clockwise by heading. */
  readonly legs: readonly IntersectionLeg[];
  readonly corners: readonly IntersectionCorner[];
}

/**
 * A node where exactly two near-collinear legs meet (a polyline bend). No deck:
 * both ribbons share one mitred cross-section, so the joint is watertight.
 * `normal` already carries the `1 / cos(half-turn)` widening.
 */
export interface RoadJoint {
  readonly node: number;
  readonly position: Vec2;
  readonly normal: Vec2;
}

/** An edge's arc-length range with the intersection decks cut out. */
export interface RoadSpan {
  readonly edge: number;
  readonly profile: RoadClass;
  readonly s0: number;
  readonly s1: number;
  readonly startNode: number;
  readonly endNode: number;
  /** True when this end butts onto an intersection deck (flat cross-section). */
  readonly startDeck: boolean;
  readonly endDeck: boolean;
}

// ---------------------------------------------------------------------------
// Profiles (§2.2 road classes, §2.1 cross-sections)
// ---------------------------------------------------------------------------

/** §2.5: corner arc radius, 1 storey. */
export const CORNER_RADIUS = 3.0;
/** §2.3: crosswalk crossing depth = sidewalk width, so the through zone continues. */
export const CROSSWALK_DEPTH = 3.6;
/** §2.6: green 8 + amber 2 + red 8 + all-red 1. */
export const SIGNAL_CYCLE_SECONDS = 19;

// ---------------------------------------------------------------------------
// Signal timing (§2.6) — THE canonical clock.
//
// §2.6's per-approach numbers (green 8 / amber 2 / red 8 / all-red 1) cannot both
// fit two approaches inside the 19 s cycle (8 + 2 + 1 per phase is 22). The cycle
// length is the harder constraint — it is what the NPC crossing logic and the
// vehicle entry queries key off — so the cycle stays exactly 19 s and amber gives
// up the 0.5: green 8.0, amber 1.5, half-cycle 9.5, two phases.
//
// Everything that reads a signal — the rendered lenses (RoadSigns), the sidewalk
// graph's crosswalk gating, and TrafficControl's vehicle queries — MUST go through
// `signalStateAt` with the node's `signalOffset` IN SECONDS. Two clocks that agree
// only sometimes is how a town crosses against its own red lights.
// ---------------------------------------------------------------------------

export type SignalState = 'green' | 'amber' | 'red';

export const SIGNAL_GREEN_SECONDS = 8.0;
export const SIGNAL_AMBER_SECONDS = 1.5;
/** Half the cycle: one axis's green + amber window. */
export const SIGNAL_PHASE_SECONDS = SIGNAL_CYCLE_SECONDS / 2;

/**
 * Which signal phase a street axis is in. Axis 0 is the east-west approaches
 * (|direction.x| >= |direction.z|), axis 1 north-south; axis 0 goes first.
 * Deterministic: same node offset, same clock, same state — no RNG, no memory.
 *
 * @param offsetSeconds the node's `signalOffset`, in SECONDS (0..19).
 */
export function signalStateAt(axis: 0 | 1, offsetSeconds: number, elapsed: number): SignalState {
  const cycle = SIGNAL_CYCLE_SECONDS;
  let t = (elapsed + offsetSeconds) % cycle;
  if (t < 0) t += cycle;
  const local = t - axis * SIGNAL_PHASE_SECONDS;
  const phase = ((local % cycle) + cycle) % cycle;
  if (phase < SIGNAL_GREEN_SECONDS) return 'green';
  if (phase < SIGNAL_GREEN_SECONDS + SIGNAL_AMBER_SECONDS) return 'amber';
  return 'red';
}

/** Signal axis of a direction in the xz plane: 0 east-west, 1 north-south. */
export function signalAxisOf(directionX: number, directionZ: number): 0 | 1 {
  return Math.abs(directionX) >= Math.abs(directionZ) ? 0 : 1;
}

const band = (
  kind: BandKind,
  width: number,
  surface: Surface,
  heightOffset = 0,
): ProfileBand => ({ kind, width, surface, heightOffset });

const NO_MARKINGS: MarkingPlan = {
  centreLine: 'none',
  laneLine: 'none',
  edgeLine: false,
  parkingTicks: false,
};

const PROFILES: Readonly<Record<RoadClass, RoadProfile>> = {
  highway: {
    id: 'highway',
    bands: [
      band('verge', 3.0, 'grass'),
      band('shoulder', 1.8, 'asphalt'),
      band('travel', 3.6, 'asphalt'),
      band('travel', 3.6, 'asphalt'),
      band('shoulder', 1.8, 'asphalt'),
      band('verge', 3.0, 'grass'),
    ],
    carriageway: 10.8,
    rightOfWay: 16.8,
    curbHeight: 0,
    travelLanes: 2,
    markings: {
      centreLine: 'double-yellow-solid',
      laneLine: 'none',
      edgeLine: true,
      parkingTicks: false,
    },
    speedLimit: 22.0,
  },
  arterial: {
    id: 'arterial',
    bands: [
      band('sidewalk', 5.0, 'concrete', 0.15),
      band('travel', 3.2, 'asphalt'),
      band('travel', 3.2, 'asphalt'),
      // Planted, not paved. This is the entire visual difference between a wide
      // road and a boulevard, and it is also the safety story: a 0.15 raised
      // refuge splits the 15.00 crossing into two 7.50 halves (1.4 s each at the
      // 5.20 walk, against an 8.0 s walk phase), and it physically prevents a
      // left turn out of a mid-block mouth. WORLD_STANDARDS §2.2 amended to match.
      band('median', 2.2, 'grass', 0.15),
      band('travel', 3.2, 'asphalt'),
      band('travel', 3.2, 'asphalt'),
      band('sidewalk', 5.0, 'concrete', 0.15),
    ],
    carriageway: 15.0,
    rightOfWay: 25.0,
    curbHeight: 0.15,
    travelLanes: 4,
    markings: {
      // No centre line: on a DIVIDED road the median is the divider, and u = 0 is
      // 2.20 of raised grass — a double-yellow there would be painted onto the
      // planter. §2.3's "never yellow between same-direction lanes" leaves the
      // two lanes each side to a white dash instead.
      centreLine: 'none',
      laneLine: 'white-dashed',
      edgeLine: true,
      parkingTicks: false,
    },
    // 8.0, not §2.2's original 11.0: 11.0 m/s is 40 km/h down the main street of
    // a town whose player is five. 8.0 (29 km/h) still reads as distinctly faster
    // than the 7.0 street and far slower than the 22.0 highway.
    speedLimit: 8.0,
  },
  street: {
    id: 'street',
    bands: [
      band('sidewalk', 3.6, 'concrete', 0.15),
      band('parking', 2.2, 'asphalt'),
      band('travel', 3.2, 'asphalt'),
      band('travel', 3.2, 'asphalt'),
      band('parking', 2.2, 'asphalt'),
      band('sidewalk', 3.6, 'concrete', 0.15),
    ],
    carriageway: 10.8,
    rightOfWay: 18.0,
    curbHeight: 0.15,
    travelLanes: 2,
    markings: {
      centreLine: 'double-yellow-solid',
      laneLine: 'none',
      edgeLine: true,
      parkingTicks: true,
    },
    speedLimit: 7.0,
  },
  lane: {
    id: 'lane',
    bands: [
      band('verge', 0.8, 'grass'),
      band('travel', 3.2, 'asphalt'),
      band('travel', 3.2, 'asphalt'),
      band('verge', 0.8, 'grass'),
    ],
    carriageway: 6.4,
    rightOfWay: 8.0,
    curbHeight: 0,
    travelLanes: 2,
    markings: NO_MARKINGS,
    speedLimit: 3.5,
  },
  path: {
    id: 'path',
    bands: [band('sidewalk', 2.6, 'gravel')],
    // A path has no carriageway; §2.2 leaves the column blank.
    carriageway: 0,
    rightOfWay: 2.6,
    curbHeight: 0,
    travelLanes: 0,
    markings: NO_MARKINGS,
    speedLimit: 0,
  },
};

export function roadProfile(cls: RoadClass): RoadProfile {
  return PROFILES[cls];
}

// ---------------------------------------------------------------------------
// Authored geometry
// ---------------------------------------------------------------------------

type Polyline = readonly (readonly [number, number])[];

/**
 * Highways linking city -> north meadow -> farm belt. The meadow vantage
 * (-8, 30) — the spawn point before it moved downtown — sits ~20 units off
 * the main road.
 *
 * Routing rules (learned the hard way — the old skew diagonal produced trims
 * of 21–26 that swallowed neighbouring junctions and pushed sidewalks across
 * carriageways):
 * - A leg meeting a corner of wedge angle θ needs trim ≈ 8.4 / tan(θ/2), so
 *   every lattice crossing is orthogonal (θ = 90°, trim 8.4) and mid-block —
 *   24 units from the flanking lattice nodes, far beyond trimA + trimB + 1.2.
 * - Consecutive waypoints turn < ~31.8° so bends stay mitred joints
 *   (COLLINEAR_DOT) instead of spawning tiny 2-leg deck nodes.
 * - Branch nodes sit where the through-route is near-straight and the branch
 *   leaves on a side that keeps every wedge below 180° (no reflex corners).
 * - The north arc clears the avenue stubs (which end at z = 8) and the
 *   farmstead yard at (74, 66) by well over the highway's half right-of-way.
 */
const HIGHWAYS: readonly Polyline[] = [
  // Meadow Highway: T-merge on Custard Blvd mid-block, climb x = -126 crossing
  // Toffee & Gingersnap at 90°, then arc east across the north meadow to the
  // farm belt.
  [
    [-126, -112],
    [-126, -4],
    [-122, 10],
    [-112, 24],
    [-98, 34],
    [-80, 42],
    [-58, 48],
    [-34, 52],
    [-16, 54],
    [8, 44],
    [28, 34],
    [52, 33],
    [88, 44],
    [120, 76],
  ],
  // Prairie Highway: branches north where the arc runs straight past (-16, 54).
  [
    [-16, 54],
    [0, 82],
    [8, 114],
    [2, 150],
    [-6, 184],
  ],
  // Ridgeline Highway: branches southeast at the (88, 44) farm-belt node.
  [
    [88, 44],
    [126, 26],
    [150, -2],
    [166, -40],
    [160, -96],
  ],
] as const;

/** Half the highway carriageway — §1.6 carriageway module 10.80 = 2 x 5.40. */
export const HIGHWAY_HALF_WIDTH = 5.4;

/** Street centre-lines of the city lattice, clipped to the district rectangle. */
function latticeLines(center: number, half: number): number[] {
  const lines: number[] = [];
  const count = Math.ceil(half / CITY.blockSize);
  for (let i = -count; i <= count; i += 1) {
    const value = center + i * CITY.blockSize;
    // A line exactly on the rect edge is kept; anything beyond it would paint
    // asphalt into the surrounding meadow.
    if (Math.abs(value - center) <= half + 1e-6) lines.push(value);
  }
  return lines;
}

let latticeCache: { x: number[]; z: number[] } | null = null;

function lattice(): { x: number[]; z: number[] } {
  if (!latticeCache) {
    latticeCache = {
      x: latticeLines(CITY.centerX, CITY.halfX),
      z: latticeLines(CITY.centerZ, CITY.halfZ),
    };
  }
  return latticeCache;
}

/**
 * Bellflower Park's super-block: the north-west 2x2 of the lattice (§C.4).
 *
 * It lives here rather than in `Zoning` because both modules need it and only
 * one of them can own it: the road graph has to know which interior lines to
 * truncate, and zoning has to know which blocks are lawn. Deriving it from the
 * lattice rather than writing the rectangle out keeps it following the grid if
 * the district rectangle ever moves.
 */
export function cityParkRect(): { x0: number; x1: number; z0: number; z1: number } | null {
  const { x, z } = lattice();
  if (x.length < 3 || z.length < 3) return null;
  return { x0: x[0], x1: x[2], z0: z[0], z1: z[2] };
}

/**
 * How far INSIDE the park rectangle a point is, feathered, in [0,1].
 *
 * The counterpart to `cityMaskAt`, and the reason it has to exist: every scatter
 * layer gates on `city > 0.05..0.2`, and `cityMaskAt` returns a flat 1.0 across
 * the whole district interior. The park is district interior. So the park lawn
 * was rejected by the same test that (correctly) keeps trees out of the streets,
 * and Bellflower Hill landed bald.
 *
 * The feather is `ARTERIAL_ROW / 2 + 4`, so the mask reaches 0 at the widest
 * possible boundary kerb line and stays 0 for a further 4 m of verge. A planter
 * that only checked the rectangle would put trunks in the gutter of the four
 * streets that bound it.
 */
const PARK_MASK_FEATHER = PROFILES.arterial.rightOfWay / 2 + 4.0;

/**
 * How far past the keep-out the mask takes to saturate. Deliberately much
 * shorter than the keep-out itself: the rectangle is 96 m across, so its inset
 * only reaches 48, and ramping over another 16.5 would leave the mask below 1
 * everywhere outside a 30 x 30 core — a park whose planting never reaches full
 * density anywhere it can be seen from the street.
 */
const PARK_MASK_RAMP = 8.0;

export function parkMaskAt(x: number, z: number): number {
  const park = cityParkRect();
  if (!park) return 0;
  const inset = Math.min(x - park.x0, park.x1 - x, z - park.z0, park.z1 - z);
  if (inset <= PARK_MASK_FEATHER) return 0;
  // Linear, then saturated. A smoothstep would be prettier and would also push
  // the first ring of trees several metres further in, which on a lawn this
  // size is real park spent on nothing.
  return Math.min(1, (inset - PARK_MASK_FEATHER) / PARK_MASK_RAMP);
}

// ---------------------------------------------------------------------------
// Bellflower Park's spiral path (§C.9)
//
// The hill is a 17.0 % dome (`worldMap.landformsAt`). Nothing at that grade is
// walkable under §C.5's 8 % cap, so the path does not climb it — it WINDS round
// it, trading 36 m of radius for 1.5 turns of arc and paying 204.8 m of walking
// for a 2.91 m climb. That is the whole reason the path exists as authored
// geometry rather than as a straight line the ribbon happens to drape.
//
// It is a `path`-class road in the graph, not a decorative strip, for exactly
// the reason the service alleys are `lane`-class (§D.3): pushing it into `raw`
// buys the ribbon, the deck, the distance field, the walk network and NPC
// routing in one move, and every one of those systems stays ignorant that a
// footpath is a different kind of thing from a street.
// ---------------------------------------------------------------------------

/** Where the spiral stops. Inside this the crest is a plateau, not a path. */
const PARK_PATH_INNER_RADIUS = 12.0;
/** Angular sweep. 1.5 turns — see the grade note on `bellflowerPathPolyline`. */
const PARK_PATH_SWEEP = 3 * Math.PI;
/** Longest chord the resampler emits. */
const PARK_PATH_MAX_CHORD = 6.0;
/**
 * Shortest chord the resampler emits. Without it the forced final vertex lands
 * 2 cm from its anchor, and a 2 cm graph edge has an ill-conditioned direction:
 * its bearing swings freely, which showed up as a 21° joint on a polyline whose
 * turn cap is 11.5°. Under this length the vertex is dropped, except for the
 * terminal one, which REPLACES its predecessor so the spiral still ends on the
 * curve rather than one chord short of it.
 */
const PARK_PATH_MIN_CHORD = 1.0;
/**
 * The FIRST chord is longer, and the reason is the walk network, not the look.
 *
 * `buildSidewalkGraph` trims a shared-surface run back by the crossing road's
 * half right-of-way so its terminal node does not land in the carriageway — and
 * it drops the run outright when the trim is longer than the edge. A 6 m first
 * chord against a street's 9.00 half-ROW would therefore delete the run on the
 * one path edge that touches the junction, and with it the only link the corner
 * loop could have used: 205 m of drawn footpath, unreachable on foot. The lead
 * is derived from the profile rather than written out so it tracks §1.6.
 */
const PARK_PATH_LEAD_CHORD = PROFILES.street.rightOfWay / 2 + 4.0;
/**
 * Largest heading change between consecutive chords, radians. **This constant is
 * a grade control, not a smoothness preference.**
 *
 * A chord cuts INSIDE the arc it spans, so the radius along it dips by the
 * sagitta and comes back. Over a chord subtending angle `φ` the sagitta is
 * `r·φ²/8`, which means the radial rate at the chord's ENDS is inflated by
 * `4·sagitta/L = φ/2` above the curve's true `dr/dl`. The spiral's true radial
 * fraction is only 0.129, so at `φ = 0.35` the ends run at `0.129 + 0.175`,
 * i.e. 2.4× the true grade — and `gradeReport` samples the ribbon, not the
 * curve. That is what convicted 19 samples on the first cut of this path: the
 * design grade was 2.70 % and the built grade was 6.4 %.
 *
 * At 0.20 (11.5°) the inflation is 0.10, the built grade is 3.44 %, and the
 * joint is still well inside `COLLINEAR_DOT`'s 31.8° so every vertex mitres
 * instead of becoming a two-leg deck node. Raising it steepens the ribbon
 * without touching the terrain; see the H note in worldMap.ts's `landformsAt`.
 */
const PARK_PATH_MAX_TURN = 0.2;
/** Dense samples the resampler walks. Fine enough that chord error is < 1 cm. */
const PARK_PATH_SAMPLES = 720;

/**
 * The spiral, as a polyline, or null if the park does not exist.
 *
 * Parametrised on `s ∈ [0,1]` with **radius linear and angle cubic**:
 *
 *     r(s) = 48 − 36·s          θ(s) = 1.5·2π·s³
 *
 * The cubic angle is not decoration. `dθ/ds = 0` at `s = 0`, so the path's
 * tangent where it meets the street is purely RADIAL — it leaves the junction at
 * (−150, −160) heading due west, exactly continuing the `z = −160` street that
 * the park truncates, and the first 14 m stay within 2.5 m of that heading. A
 * spiral parametrised on angle instead would leave the junction TANGENTIALLY,
 * i.e. running 2.8 m off the `x = −150` carriageway and parallel to it, laying a
 * footpath down the middle of that street's pavement.
 *
 * Grade, sampled against the dome's analytic `|dh/dd| = H·t·sin(πd/R)·π/R`:
 * the CURVE peaks at 2.16 % near r = 16, where the dome is steepest (17.0 %),
 * because the spiral trades radius fastest exactly where the dome is shallowest.
 * The RIBBON is steeper than the curve it approximates — that gap is set by
 * `PARK_PATH_MAX_TURN`, and it is the number `gradeReport` actually measures.
 * Built peak is 3.44 % on the dome alone; the park's underlying terrain adds
 * ~3 %, which is why neither H nor the turn cap has much slack left.
 */
function bellflowerPathPolyline(): Polyline | null {
  const park = cityParkRect();
  if (!park) return null;
  const cx = (park.x0 + park.x1) / 2;
  const cz = (park.z0 + park.z1) / 2;
  const outer = Math.min(park.x1 - cx, park.z1 - cz);
  if (outer <= PARK_PATH_INNER_RADIUS + 1) return null;

  const at = (s: number): [number, number] => {
    const r = outer + (PARK_PATH_INNER_RADIUS - outer) * s;
    const theta = PARK_PATH_SWEEP * s * s * s;
    return [cx + r * Math.cos(theta), cz + r * Math.sin(theta)];
  };

  // Resampled adaptively rather than at a fixed step: a fixed angular step gives
  // 12 m chords at the rim and 2 m chords at the crest, and a fixed arc step
  // turns 68° per chord where the spiral tightens. Emitting on whichever budget
  // runs out first keeps both the chord length and the joint angle bounded.
  const points: [number, number][] = [at(0)];
  let anchor = points[0];
  let heading: number | null = null;
  let previous = anchor;
  for (let i = 1; i <= PARK_PATH_SAMPLES; i += 1) {
    const sample = at(i / PARK_PATH_SAMPLES);
    const budget = points.length === 1 ? PARK_PATH_LEAD_CHORD : PARK_PATH_MAX_CHORD;
    const chord = Math.hypot(sample[0] - anchor[0], sample[1] - anchor[1]);
    const bearing = Math.atan2(sample[1] - anchor[1], sample[0] - anchor[0]);
    // The lead chord answers to length only: capping its turn would split it and
    // reintroduce the short first edge it exists to prevent.
    const turn =
      heading === null
        ? 0
        : Math.abs(Math.atan2(Math.sin(bearing - heading), Math.cos(bearing - heading)));
    const last = i === PARK_PATH_SAMPLES;
    if (last || chord >= budget || turn >= PARK_PATH_MAX_TURN) {
      // Commit the PREVIOUS sample on an over-budget step so the emitted chord is
      // the last one that fit, not the first one that did not.
      const vertex = last ? sample : previous;
      if (Math.hypot(vertex[0] - anchor[0], vertex[1] - anchor[1]) >= PARK_PATH_MIN_CHORD) {
        points.push(vertex);
        heading = Math.atan2(vertex[1] - anchor[1], vertex[0] - anchor[0]);
        anchor = vertex;
      } else if (last && points.length > 1) {
        // Too short to stand on its own, but this is the end of the curve: slide
        // the last vertex onto it rather than leaving the spiral truncated.
        points[points.length - 1] = vertex;
      }
    }
    previous = sample;
  }
  return points;
}

// ---------------------------------------------------------------------------
// Curved streets (§B)
//
// A curved street is a POLYLINE of straight sub-segments, exactly like a
// highway. `RoadEdge.points` is 4 floats and `sampleEdge` / `offsetPoint` /
// `nearestEdge` / the ribbon loft / `TrafficSystem`'s constant lane vectors all
// depend on that; the edge representation does not change here and must not.
// ---------------------------------------------------------------------------

/** Two block pitches. The bow's sign flips every period, so the line snakes. */
const CURVE_PERIOD = 96.0;
/** Waypoint spacing along the nominal line. Sagitta at R 123 is 0.146 m. */
const CURVE_STEP = 12.0;
/** Where each axis's law starts relative to the district's low edge (§B.2). */
const CURVE_PHASE = { x: 24.0, z: 0.0 } as const;

/**
 * Lateral bow amplitude per line, in metres. Absent = dead straight.
 *
 * Four lines curve and the rest may not (§B.3). Permanently banned:
 *
 * - **`x = -102`, `z = -112`** — the boulevards. They are the two corridors down
 *   which a five-year-old can always see the town square, and `signalAxisOf`
 *   derives a signal's axis from its edge direction, so a curved signalised
 *   corridor could classify neighbouring junctions onto different axes and hand
 *   them conflicting greens. That is a real bug, not a taste call.
 * - **`x = -198`, `z = -160`** — the lines Bellflower Park truncates. Combining
 *   truncation with curvature is implementer burden for zero visual gain.
 * - **`z = -64`** — curving it would leave two blocks 22.50 on BOTH axes, which
 *   is too shallow for a shopfront strip either side of an 8.00 alley ROW, and
 *   those blocks would lose their commercial zoning outright (§B.4).
 */
const CURVE_AMPLITUDE: { readonly x: Readonly<Record<number, number>>; readonly z: Readonly<Record<number, number>> } = {
  x: { [-150]: 4.0, [-54]: -4.0 },
  z: { [-208]: 4.0, [-16]: -4.0 },
};

/**
 * The lateral offset of a curved lattice line at station `s` along it.
 *
 * `axis` is the line's OWN axis — an `'x'` line has a constant nominal x and
 * runs along z, so `s` is a z coordinate and the returned offset moves x.
 *
 * The law is a raised cosine whose **stationary points** land on the lattice
 * crossings. Note stationary, not zero: at successive crossings the line sits at
 * lateral 0, +A, 0, -A, 0 — it snakes through them — but its heading at every
 * one of them is exactly along the axis, so every crossing stays orthogonal, the
 * trim stays 8.40, and none of the intersection topology changes. That is the
 * entire trick, and it is why the amplitude can be visible without costing a
 * single deck.
 */
export function cityStreetOffsetAt(axis: 'x' | 'z', value: number, s: number): number {
  const amplitude = CURVE_AMPLITUDE[axis][value];
  if (!amplitude) return 0;
  const start = axis === 'x' ? CITY.centerZ - CITY.halfZ : CITY.centerX - CITY.halfX;
  const v = s - start - CURVE_PHASE[axis];
  const k = Math.floor(v / CURVE_PERIOD);
  const t = (v - k * CURVE_PERIOD) / CURVE_PERIOD;
  const sign = k % 2 === 0 ? 1 : -1;
  return amplitude * sign * (1 - Math.cos(2 * Math.PI * t)) * 0.5;
}

/** True when this lattice line bows. Exported for the diagnostics row. */
export function cityStreetCurved(axis: 'x' | 'z', value: number): boolean {
  return Boolean(CURVE_AMPLITUDE[axis][value]);
}

/**
 * The station intervals a lattice line actually occupies (§C.4).
 *
 * Every line runs between the OUTERMOST CROSS LINES — never to the district
 * half-extent, because those overshoots were dead ends and carried the whole
 * street-grade budget. On top of that, the park's two interior lines are cut out
 * of the super-block: `x = -198` keeps only its run north of the park and
 * `z = -160` only its run east of it. Both T-terminate on a public junction,
 * which §2.5 permits, so no dead end is created. A run shorter than one waypoint
 * step is dropped rather than emitted as a stub.
 */
function cityStreetRuns(axis: 'x' | 'z', value: number): [number, number][] {
  const { x: linesX, z: linesZ } = lattice();
  const along = axis === 'x' ? linesZ : linesX;
  const s0 = along[0];
  const s1 = along[along.length - 1];
  const park = cityParkRect();
  if (park) {
    const inside =
      axis === 'x' ? value > park.x0 && value < park.x1 : value > park.z0 && value < park.z1;
    if (inside) {
      const cut0 = axis === 'x' ? park.z0 : park.x0;
      const cut1 = axis === 'x' ? park.z1 : park.x1;
      const runs: [number, number][] = [];
      if (cut0 - s0 >= CURVE_STEP) runs.push([s0, cut0]);
      if (s1 - cut1 >= CURVE_STEP) runs.push([cut1, s1]);
      return runs;
    }
  }
  return [[s0, s1]];
}

/**
 * Where a line's END actually lands, once the cross line it stops on has bowed.
 *
 * `cityStreetRuns` names a run's ends by the cross line's NOMINAL value, because
 * that is the cross line's identity. A bowed cross line is not at its nominal
 * value: `z = -208` passes x = -102 at z = -212, so the boulevard stopped 4.00
 * short of it. The junction was never built, `x = -102` grew a dead-end stub in
 * open ground (§2.5 forbids exactly that), and the district quietly lost two
 * signalised T-junctions — six of its forty-two signal heads.
 *
 * One correction step is exact enough to be exact. Both bows are stationary at
 * a lattice crossing (§B), so moving the sample by the cross line's offset
 * changes this line's own offset by under 0.07 — a correction to the correction
 * two orders of magnitude below the 0.15 kerb it would be measured against.
 */
function cityStreetEnd(axis: 'x' | 'z', value: number, s: number): number {
  const cross: 'x' | 'z' = axis === 'x' ? 'z' : 'x';
  return s + cityStreetOffsetAt(cross, s, value + cityStreetOffsetAt(axis, value, s));
}

/**
 * A lattice line as world-space waypoints, bowed and truncated.
 *
 * Straight lines emit exactly two points, so the segment count — and with it
 * `buildGraph`'s O(n^2) pairwise pass and the distance field's bucket occupancy —
 * only grows for the four lines that actually curve. They still get their ends
 * corrected: a straight line has to meet a bowed cross line just as much as a
 * bowed one does.
 *
 * Interior waypoints stay on the nominal grid so one lands on every lattice
 * crossing, which keeps the chord error where the spec put it. Only the two end
 * waypoints move, and |offset| <= 4.00 against a 12.00 step, so they can never
 * overrun their neighbour and fold the polyline back on itself.
 */
function cityStreetPolyline(axis: 'x' | 'z', value: number, from: number, to: number): Vec2[] {
  const point = (s: number): Vec2 => {
    const offset = cityStreetOffsetAt(axis, value, s);
    return axis === 'x' ? { x: value + offset, z: s } : { x: s, z: value + offset };
  };
  const head = cityStreetEnd(axis, value, from);
  const tail = cityStreetEnd(axis, value, to);
  if (!cityStreetCurved(axis, value)) return [point(head), point(tail)];
  const points: Vec2[] = [];
  const steps = Math.max(1, Math.round((to - from) / CURVE_STEP));
  for (let i = 0; i <= steps; i += 1) points.push(point(from + ((to - from) * i) / steps));
  points[0] = point(head);
  points[points.length - 1] = point(tail);
  return points;
}

/**
 * Which profile a lattice line carries.
 *
 * The two lines through the district centre are the town's boulevards and run
 * the `arterial` profile; every other line is a `street`. These are exactly the
 * two lines `buildGraph` already singled out for signalisation, so the boulevards
 * are not a new idea — they are the idea the code already had, minus the profile.
 * The blocker was `CityDistrict`'s single 9.00 setback constant, which stood
 * buildings inside an arterial's 12.50 sidewalk edge; `setbackFor` retires it.
 *
 * Both lines stay dead straight, permanently. `signalAxisOf` derives a signal's
 * axis from its edge direction, so a curved signalised corridor could classify
 * two neighbouring junctions onto different axes and hand them conflicting
 * greens. Any edge on a signalised corridor must hold its heading within 22.5°
 * of its axis; straight lines satisfy that trivially.
 */
export function cityLineClass(axis: 'x' | 'z', value: number): RoadClass {
  const centre = axis === 'x' ? CITY.centerX : CITY.centerZ;
  return Math.abs(value - centre) < NODE_EPSILON ? 'arterial' : 'street';
}

/**
 * The city street grid, exported so the building placer works from the very
 * same lines the terrain paints asphalt along.
 *
 * Lazy accessors, not a plain object literal: see the module header — reading
 * `CITY` at module-evaluation time would explode under the circular import.
 */
export const CITY_STREETS: { readonly x: readonly number[]; readonly z: readonly number[] } = {
  get x(): readonly number[] {
    return lattice().x;
  },
  get z(): readonly number[] {
    return lattice().z;
  },
};

// ---------------------------------------------------------------------------
// Graph
//
// The graph is the single source of truth for road geometry: the analytic
// distance field below is derived from `edges[].points`, not from a parallel
// segment list. Edge geometry is therefore *exactly* the pre-extraction segment
// set — one edge per highway polyline sub-segment, one edge per full lattice
// line — which is what keeps `roadDistanceAt` / `roadMaskAt` bit-identical to the
// baseline and the rendered frame unchanged.
//
// TODO(R): §7.3 wants edges split at every node and `points` "already trimmed to
// node radii". Splitting a collinear lattice line into per-block edges re-associates
// the `distanceToSegment` arithmetic and shifts the field by a few ULPs, which can
// flip a prop that sits exactly on a scatter threshold — so it is deliberately NOT
// done in this pure-refactor landing. Nodes already include every interior
// intersection (`approaches` lists edges that pass *through* a node, not only edges
// that terminate at one), so the split is a local change inside `buildGraph()` when
// R lands the real ribbons and can re-baseline the captures.
// ---------------------------------------------------------------------------

interface NodeLeg {
  /** Edge id. */
  readonly edge: number;
  /** Parameter of the node along that edge, 0..1. */
  readonly t: number;
  /** Unit directions in which the edge leaves the node (1 for an end, 2 interior). */
  readonly directions: readonly Vec2[];
}

interface Graph {
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  readonly legs: readonly (readonly NodeLeg[])[];
  readonly bounds: Bounds2;
  /** Indexed [ax,az,bx,bz]* caches derived from `edges[].points`, partitioned by class. */
  readonly highwaySegments: SegmentIndex;
  readonly arterialSegments: SegmentIndex;
  readonly streetSegments: SegmentIndex;
  readonly laneSegments: SegmentIndex;
  /**
   * Footpaths, packed but held OUT of `CITY_CLASSES` on purpose. Nothing should
   * be pushed away from a footpath the way it is pushed away from a carriageway
   * — a lawn is supposed to come right up to a park path — so this index exists
   * for exactly one question, `footpathDistanceAt`, and no distance field,
   * splat or profile query may consult it.
   */
  readonly pathSegments: SegmentIndex;
}

const NODE_EPSILON = 1e-4;
/** How close to an edge's end a node has to be to BE that end, in metres. */
const ENDPOINT_EPSILON = 1e-3;

function nodeKey(x: number, z: number): string {
  return `${Math.round(x / NODE_EPSILON)}|${Math.round(z / NODE_EPSILON)}`;
}

/** Proper (non-parallel) intersection of two segments, or null. */
function segmentIntersection(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): Vec2 | null {
  const r0 = bx - ax;
  const r1 = bz - az;
  const s0 = dx - cx;
  const s1 = dz - cz;
  const denominator = r0 * s1 - r1 * s0;
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((cx - ax) * s1 - (cz - az) * s0) / denominator;
  const u = ((cx - ax) * r1 - (cz - az) * r0) / denominator;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { x: ax + r0 * t, z: az + r1 * t };
}

function buildGraph(): Graph {
  type RawSegment = {
    ax: number;
    az: number;
    bx: number;
    bz: number;
    profile: RoadClass;
    route: string;
  };
  const raw: RawSegment[] = [];

  for (let h = 0; h < HIGHWAYS.length; h += 1) {
    const line = HIGHWAYS[h];
    for (let i = 1; i < line.length; i += 1) {
      raw.push({
        ax: line[i - 1][0],
        az: line[i - 1][1],
        bx: line[i][0],
        bz: line[i][1],
        profile: 'highway',
        route: `hwy:${h}`,
      });
    }
  }

  const { x: linesX, z: linesZ } = lattice();
  // Each line runs between the OUTERMOST CROSS LINES, not to the district
  // half-extent. The east-west lines already did — their ends coincide with the
  // outermost north-south lines — but the north-south lines used to overshoot
  // the last cross street by 24.00 and stop in open ground.
  //
  // Those stubs were dead ends, which §2.5 forbids, and they were also the whole
  // street-grade budget: every sample above the 8 % cap on the district's streets
  // sat on one of them, peaking at 11.39 % on `x = −6`. They overshot into the
  // district mask's feather, where the damping term shears the macro field, so
  // they measured the edge of the mask rather than any landform.
  //
  // Each line is a POLYLINE now, not a single segment: `cityStreetRuns` cuts the
  // two park lines out of the super-block (§C.4) and `cityStreetPolyline` bows
  // the four curved ones (§B). A straight, untruncated line still yields exactly
  // one segment, so this costs nothing on the ten lines that do neither.
  const emitLine = (axis: 'x' | 'z', value: number): void => {
    const profile = cityLineClass(axis, value);
    for (const [from, to] of cityStreetRuns(axis, value)) {
      const points = cityStreetPolyline(axis, value, from, to);
      for (let i = 1; i < points.length; i += 1) {
        raw.push({
          ax: points[i - 1].x,
          az: points[i - 1].z,
          bx: points[i].x,
          bz: points[i].z,
          profile,
          route: `st:${axis}:${value}`,
        });
      }
    }
  };
  for (const x of linesX) emitLine('x', x);
  for (const z of linesZ) emitLine('z', z);

  // §D.3: the service alleys behind the commercial strips are REAL roads of the
  // `lane` class, not decorative strips. Pushing them into `raw` alongside the
  // lattice is the whole implementation: they get nodes, legs, trims, a deck at
  // each mouth, the distance field, terrain flattening, the asphalt splat, the
  // ribbon and vehicle routing for free, and every one of those systems stays
  // ignorant that an alley is a different kind of thing from a street.
  //
  // The alleys come from the zoning module, which is why this import is a cycle
  // — see that module's header for the two rules that keep it safe. The relevant
  // one here: `alleySegments()` must not need the graph, or this call recurses.
  for (const alley of alleySegments()) {
    raw.push({
      ax: alley.ax,
      az: alley.az,
      bx: alley.bx,
      bz: alley.bz,
      profile: 'lane',
      route: alley.route,
    });
  }

  // §C.9: the park's spiral, on the same terms as the alleys above. Its first
  // vertex is EXACTLY the `x = -150` / `z = -160` junction, so `addNode` folds it
  // into the existing node rather than creating a coincident twin, and the path
  // becomes a fourth leg on a junction that already had three.
  const parkPath = bellflowerPathPolyline();
  if (parkPath) {
    for (let i = 1; i < parkPath.length; i += 1) {
      raw.push({
        ax: parkPath[i - 1][0],
        az: parkPath[i - 1][1],
        bx: parkPath[i][0],
        bz: parkPath[i][1],
        profile: 'path',
        route: 'park:bellflower',
      });
    }
  }

  // --- node set: every endpoint plus every proper crossing -------------------
  const nodeIndex = new Map<string, number>();
  const nodeX: number[] = [];
  const nodeZ: number[] = [];
  const addNode = (x: number, z: number): number => {
    const key = nodeKey(x, z);
    const existing = nodeIndex.get(key);
    if (existing !== undefined) return existing;
    const id = nodeX.length;
    nodeIndex.set(key, id);
    nodeX.push(x);
    nodeZ.push(z);
    return id;
  };

  const endpointA: number[] = [];
  const endpointB: number[] = [];
  for (const segment of raw) {
    endpointA.push(addNode(segment.ax, segment.az));
    endpointB.push(addNode(segment.bx, segment.bz));
  }
  for (let i = 0; i < raw.length; i += 1) {
    for (let j = i + 1; j < raw.length; j += 1) {
      const p = segmentIntersection(
        raw[i].ax,
        raw[i].az,
        raw[i].bx,
        raw[i].bz,
        raw[j].ax,
        raw[j].az,
        raw[j].bx,
        raw[j].bz,
      );
      if (p) addNode(p.x, p.z);
    }
  }

  // --- edges -----------------------------------------------------------------
  const edges: RoadEdge[] = raw.map((segment, id) => ({
    id,
    a: endpointA[id],
    b: endpointB[id],
    points: new Float32Array([segment.ax, segment.az, segment.bx, segment.bz]),
    profile: segment.profile,
    length: Math.hypot(segment.bx - segment.ax, segment.bz - segment.az),
    route: segment.route,
  }));

  // --- legs: which edges touch which node, and in which directions ----------
  const legs: NodeLeg[][] = nodeX.map(() => []);
  for (const edge of edges) {
    const ax = edge.points[0];
    const az = edge.points[1];
    const bx = edge.points[2];
    const bz = edge.points[3];
    const dx = bx - ax;
    const dz = bz - az;
    const lengthSq = dx * dx + dz * dz;
    if (lengthSq === 0) continue;
    const edgeLength = Math.sqrt(lengthSq);
    const inverse = 1 / edgeLength;
    const ux = dx * inverse;
    const uz = dz * inverse;
    for (let id = 0; id < nodeX.length; id += 1) {
      if (distanceToSegment(nodeX[id], nodeZ[id], ax, az, bx, bz) > NODE_EPSILON) continue;
      const t = ((nodeX[id] - ax) * dx + (nodeZ[id] - az) * dz) / lengthSq;
      const directions: Vec2[] = [];
      // Endpoint test in METRES, not in t. `edge.points` is a Float32Array while
      // the node table is float64, so a node sitting exactly on an endpoint
      // reproduces with ~1e-5 m of coordinate error — and dividing that by a
      // SHORT edge turns it into a t error far larger than a 1e-6 relative
      // epsilon. On the 2.4 m chords of §C.9's park spiral that made 24 shared
      // vertices read as mid-edge: each grew a phantom third leg-direction,
      // which promoted a mitred bend into a full intersection with a deck, and
      // the deck's sidewalk patch painted a 10 m cream quad across the lawn.
      // 1 mm is three orders of magnitude above the float32 noise and three
      // below the smallest real T-junction offset.
      const fromA = t * edgeLength;
      const fromB = (1 - t) * edgeLength;
      if (fromA > ENDPOINT_EPSILON) directions.push({ x: -ux, z: -uz });
      if (fromB > ENDPOINT_EPSILON) directions.push({ x: ux, z: uz });
      legs[id].push({ edge: edge.id, t: Math.min(1, Math.max(0, t)), directions });
    }
  }

  const nodes: RoadNode[] = nodeX.map((x, id) => {
    let legCount = 0;
    const approaches: number[] = [];
    for (const leg of legs[id]) {
      approaches.push(leg.edge);
      legCount += leg.directions.length;
    }
    // §2.6 as written: signalise `arterial x arterial` and `arterial x street`,
    // stop-control everything else. This replaces the string-compare hack that
    // stood in for it while the network had no arterial class — a node used to be
    // signalised because it sat on a centre-line coordinate, and is now signalised
    // because a boulevard actually runs through it. The resulting signal set is
    // identical, which is the regression test.
    //
    // "arterial x street" means two MAJOR roads. Once the service alleys became
    // real edges (§D.3), `legCount >= 3 && touches an arterial` started
    // signalising every alley mouth on a boulevard — a full traffic signal for a
    // 3.5 m/s back lane, which is both absurd and a §2.6 violation. An alley
    // mouth is a stop, so the signal test counts only major leg-directions.
    const onBoulevard = approaches.some((edge) => edges[edge].profile === 'arterial');
    let majorLegs = 0;
    for (const leg of legs[id]) {
      if (edges[leg.edge].profile !== 'lane' && edges[leg.edge].profile !== 'path') {
        majorLegs += leg.directions.length;
      }
    }
    const control: NodeControl =
      legCount < 3 ? 'none' : onBoulevard && majorLegs >= 3 ? 'signal' : 'stop';
    return {
      id,
      x,
      z: nodeZ[id],
      cornerRadius: CORNER_RADIUS,
      approaches,
      control,
      signalOffset: deterministicOffset(id),
    };
  });

  // --- distance caches, derived from the edges -------------------------------
  const pack = (cls: RoadClass): SegmentIndex => {
    const members = edges.filter((edge) => edge.profile === cls);
    const out = new Float64Array(members.length * 4);
    for (let i = 0; i < members.length; i += 1) {
      out[i * 4] = members[i].points[0];
      out[i * 4 + 1] = members[i].points[1];
      out[i * 4 + 2] = members[i].points[2];
      out[i * 4 + 3] = members[i].points[3];
    }
    return buildSegmentIndex(out);
  };

  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const edge of edges) {
    for (let i = 0; i < edge.points.length; i += 2) {
      minX = Math.min(minX, edge.points[i]);
      maxX = Math.max(maxX, edge.points[i]);
      minZ = Math.min(minZ, edge.points[i + 1]);
      maxZ = Math.max(maxZ, edge.points[i + 1]);
    }
  }

  return {
    nodes,
    edges,
    legs,
    bounds: { minX, minZ, maxX, maxZ },
    highwaySegments: pack('highway'),
    arterialSegments: pack('arterial'),
    streetSegments: pack('street'),
    laneSegments: pack('lane'),
    pathSegments: pack('path'),
  };
}

/**
 * Signal phase offset in seconds, derived from the node id (§2.6) — deterministic,
 * so no seed stream is required and `src/world/seeds.ts` stays an L2 concern.
 */
function deterministicOffset(id: number): number {
  const hash = Math.imul(id + 1, 2654435761) >>> 0;
  return ((hash % 19_000) / 1000) % SIGNAL_CYCLE_SECONDS;
}

let graphCache: Graph | null = null;

function graph(): Graph {
  if (!graphCache) graphCache = buildGraph();
  return graphCache;
}

// ---------------------------------------------------------------------------
// Intersection topology (§2.5)
//
// Everything the ribbon builder needs to make two crossing roads read as one
// intersection instead of two overlapping quads:
//
//   1. every leg is trimmed back to its corner-arc tangent point, so no two
//      ribbons ever share a square millimetre of ground (no z-fighting, by
//      construction rather than by depth bias),
//   2. the hole they leave is filled by ONE deck polygon per node,
//   3. the curb returns are quadratic Beziers tangent to both carriageway edges,
//      and the sidewalk corner patch is the polygon between the return and the
//      two lot lines.
// ---------------------------------------------------------------------------

/** Below this the two legs are the same approach and share no corner. */
const MIN_CORNER_ANGLE = 0.20;
/** Two legs this anti-parallel are a bend, not an intersection: mitre them. */
const COLLINEAR_DOT = -0.85;
/** A skew crossing's trim grows as 1/sin; stop it running away. */
const MAX_TRIM = 26.0;

function sidewalkWidthOf(profile: RoadProfile): number {
  for (const b of profile.bands) if (b.kind === 'sidewalk') return b.width;
  return 0;
}

/** Intersection of two infinite lines given as point + direction, or null. */
function lineCross(
  px: number,
  pz: number,
  dx: number,
  dz: number,
  qx: number,
  qz: number,
  ex: number,
  ez: number,
): Vec2 | null {
  const denominator = dx * ez - dz * ex;
  if (Math.abs(denominator) < 1e-7) return null;
  const t = ((qx - px) * ez - (qz - pz) * ex) / denominator;
  return { x: px + dx * t, z: pz + dz * t };
}

interface Topology {
  readonly intersections: readonly RoadIntersection[];
  readonly joints: readonly RoadJoint[];
  readonly spans: readonly RoadSpan[];
  readonly byNode: ReadonlyMap<number, RoadIntersection>;
  readonly jointByNode: ReadonlyMap<number, RoadJoint>;
}

function buildTopology(): Topology {
  const roads = graph();
  const intersections: RoadIntersection[] = [];
  const joints: RoadJoint[] = [];
  const byNode = new Map<number, RoadIntersection>();
  const jointByNode = new Map<number, RoadJoint>();

  type Block = { s0: number; s1: number; node: number };
  const blocks: Block[][] = roads.edges.map(() => []);

  for (const node of roads.nodes) {
    type Raw = { edge: number; t: number; dir: Vec2; profile: RoadProfile };
    const raw: Raw[] = [];
    for (const leg of roads.legs[node.id]) {
      const profile = PROFILES[roads.edges[leg.edge].profile];
      for (const direction of leg.directions) {
        raw.push({ edge: leg.edge, t: leg.t, dir: direction, profile });
      }
    }
    if (raw.length < 2) continue;

    // A bend in a polyline: one mitred cross-section, no deck, no trim.
    if (raw.length === 2) {
      const dot = raw[0].dir.x * raw[1].dir.x + raw[0].dir.z * raw[1].dir.z;
      if (dot < COLLINEAR_DOT) {
        // Through direction: in along -d0, out along +d1.
        const inX = -raw[0].dir.x;
        const inZ = -raw[0].dir.z;
        const outX = raw[1].dir.x;
        const outZ = raw[1].dir.z;
        // Left normals of each, averaged, then widened by 1/cos(half turn).
        let mx = -inZ + -outZ;
        let mz = inX + outX;
        const length = Math.hypot(mx, mz);
        if (length > 1e-6) {
          mx /= length;
          mz /= length;
          const cos = mx * -inZ + mz * inX;
          const scale = Math.abs(cos) > 0.2 ? 1 / cos : 1;
          const joint: RoadJoint = {
            node: node.id,
            position: { x: node.x, z: node.z },
            normal: { x: mx * scale, z: mz * scale },
          };
          joints.push(joint);
          jointByNode.set(node.id, joint);
        }
        continue;
      }
    }

    raw.sort((a, b) => Math.atan2(a.dir.z, a.dir.x) - Math.atan2(b.dir.z, b.dir.x));

    const count = raw.length;
    const half = raw.map((r) => r.profile.carriageway / 2);
    const walk = raw.map((r) => sidewalkWidthOf(r.profile));
    const trims = raw.map((_, i) => half[i] + node.cornerRadius);
    const corners: IntersectionCorner[] = [];

    for (let i = 0; i < count; i += 1) {
      const j = (i + 1) % count;
      const a = raw[i];
      const b = raw[j];
      // Left normal of a, right normal of b: the two edges that bound this corner.
      const nax = -a.dir.z;
      const naz = a.dir.x;
      const nbx = b.dir.z;
      const nbz = -b.dir.x;

      const cross = a.dir.x * b.dir.z - a.dir.z * b.dir.x;
      const dot = a.dir.x * b.dir.x + a.dir.z * b.dir.z;
      const angle = Math.abs(Math.atan2(cross, dot));
      const degenerate = count > 2 && angle < MIN_CORNER_ANGLE;

      const c = degenerate
        ? null
        : lineCross(
            node.x + nax * half[i],
            node.z + naz * half[i],
            a.dir.x,
            a.dir.z,
            node.x + nbx * half[j],
            node.z + nbz * half[j],
            b.dir.x,
            b.dir.z,
          );
      const outer = degenerate
        ? null
        : lineCross(
            node.x + nax * (half[i] + walk[i]),
            node.z + naz * (half[i] + walk[i]),
            a.dir.x,
            a.dir.z,
            node.x + nbx * (half[j] + walk[j]),
            node.z + nbz * (half[j] + walk[j]),
            b.dir.x,
            b.dir.z,
          );

      if (!c) {
        // Parallel edge lines: the through street runs straight past the mouth.
        corners.push({
          from: i,
          to: j,
          control: { x: node.x + nax * half[i], z: node.z + naz * half[i] },
          outer: { x: node.x + nax * (half[i] + walk[i]), z: node.z + naz * (half[i] + walk[i]) },
          straight: true,
        });
        continue;
      }

      // Fillet centre: r from both edge lines, on the far side from the deck.
      let bx = nax + nbx;
      let bz = naz + nbz;
      const bl = Math.hypot(bx, bz);
      if (bl > 1e-6) {
        bx /= bl;
        bz /= bl;
        const denominator = bx * nax + bz * naz;
        if (Math.abs(denominator) > 1e-3) {
          const ox = c.x + (bx * node.cornerRadius) / denominator;
          const oz = c.z + (bz * node.cornerRadius) / denominator;
          const ti = (ox - node.x) * a.dir.x + (oz - node.z) * a.dir.z;
          const tj = (ox - node.x) * b.dir.x + (oz - node.z) * b.dir.z;
          if (Number.isFinite(ti)) trims[i] = Math.max(trims[i], Math.min(ti, MAX_TRIM));
          if (Number.isFinite(tj)) trims[j] = Math.max(trims[j], Math.min(tj, MAX_TRIM));
        }
      }

      corners.push({
        from: i,
        to: j,
        control: c,
        outer: outer ?? c,
        straight: false,
      });
    }

    const legs: IntersectionLeg[] = raw.map((r, i) => ({
      edge: r.edge,
      t: r.t,
      direction: r.dir,
      normal: { x: -r.dir.z, z: r.dir.x },
      halfWidth: half[i],
      sidewalkWidth: walk[i],
      curbHeight: r.profile.curbHeight,
      profile: r.profile.id,
      trim: trims[i],
    }));

    const intersection: RoadIntersection = {
      node: node.id,
      position: { x: node.x, z: node.z },
      control: node.control,
      cornerRadius: node.cornerRadius,
      legs,
      corners,
    };
    intersections.push(intersection);
    byNode.set(node.id, intersection);

    // Each leg blocks the arc length between the node and its trim point.
    for (const leg of legs) {
      const edge = roads.edges[leg.edge];
      const ux = (edge.points[2] - edge.points[0]) / (edge.length || 1);
      const uz = (edge.points[3] - edge.points[1]) / (edge.length || 1);
      const forward = leg.direction.x * ux + leg.direction.z * uz > 0;
      const s = leg.t * edge.length;
      blocks[leg.edge].push(
        forward
          ? { s0: s, s1: Math.min(edge.length, s + leg.trim), node: node.id }
          : { s0: Math.max(0, s - leg.trim), s1: s, node: node.id },
      );
    }
  }

  // --- spans: the edge minus its blocked intervals ---------------------------
  const spans: RoadSpan[] = [];
  const MIN_SPAN = 1.2;
  for (const edge of roads.edges) {
    const list = blocks[edge.id].slice().sort((p, q) => p.s0 - q.s0);
    const merged: { s0: number; s1: number; startNode: number; endNode: number }[] = [];
    for (const b of list) {
      const last = merged[merged.length - 1];
      if (last && b.s0 <= last.s1 + 1e-6) {
        if (b.s1 > last.s1) {
          last.s1 = b.s1;
          last.endNode = b.node;
        }
      } else {
        merged.push({ s0: b.s0, s1: b.s1, startNode: b.node, endNode: b.node });
      }
    }

    let cursor = 0;
    let startNode = edge.a;
    let startDeck = false;
    for (const m of merged) {
      if (m.s0 - cursor > MIN_SPAN) {
        spans.push({
          edge: edge.id,
          profile: edge.profile,
          s0: cursor,
          s1: m.s0,
          startNode,
          endNode: m.startNode,
          startDeck,
          endDeck: true,
        });
      }
      cursor = Math.max(cursor, m.s1);
      startNode = m.endNode;
      startDeck = true;
    }
    if (edge.length - cursor > MIN_SPAN) {
      spans.push({
        edge: edge.id,
        profile: edge.profile,
        s0: cursor,
        s1: edge.length,
        startNode,
        endNode: edge.b,
        startDeck,
        endDeck: false,
      });
    }
  }

  return { intersections, joints, spans, byNode, jointByNode };
}

let topologyCache: Topology | null = null;

function topology(): Topology {
  if (!topologyCache) topologyCache = buildTopology();
  return topologyCache;
}

export function roadIntersections(): readonly RoadIntersection[] {
  return topology().intersections;
}

export function roadSpans(): readonly RoadSpan[] {
  return topology().spans;
}

export function roadJoints(): readonly RoadJoint[] {
  return topology().joints;
}

/** §F.3 gate row: what bowing the lattice actually cost the graph. */
export interface RoadCurvatureReport {
  /** Edges belonging to a bowed lattice line. 0 before §B, and a straight-line regression detector after it. */
  readonly curvedEdges: number;
  /**
   * Worst heading change between two consecutive waypoints of one route, in
   * degrees. Hard gate: at 31.79 the joint stops being a mitre and becomes a
   * two-leg intersection with a deck, which on a street reads as a junction
   * that leads nowhere.
   */
  readonly maxTurnDeg: number;
  /** Which route holds `maxTurnDeg` — an authored `hwy:` corner is not a §B bow. */
  readonly maxTurnRoute: string;
  /** `maxTurnDeg` restricted to the lattice. This is the number §B controls. */
  readonly maxStreetTurnDeg: number;
  /**
   * Worst §2.5 leg trim in the network. Grows as `1 / sin(angle)` off square,
   * so it is the direct read-out of how much a bow skewed a crossing: 8.40 is
   * a perfectly orthogonal street x street.
   */
  readonly maxTrim: number;
}

/**
 * Measured, never predicted.
 *
 * The §B arithmetic says a bow's waypoints turn at most 5.59 degrees and a
 * crossing stays square because the cosine is stationary where the lattice
 * lines meet — but that derivation assumed only ONE of the two lines bows.
 * Where two do, the crossing angle moves, and the only honest way to know by
 * how much is to walk the graph that was actually built.
 */
export function roadCurvatureReport(): RoadCurvatureReport {
  const { edges } = graph();
  const { x: linesX, z: linesZ } = lattice();
  const curved = new Set<string>();
  for (const x of linesX) if (cityStreetCurved('x', x)) curved.add(`st:x:${x}`);
  for (const z of linesZ) if (cityStreetCurved('z', z)) curved.add(`st:z:${z}`);

  let curvedEdges = 0;
  // Consecutive waypoints of one route share a node, so the turn is measured
  // between the two edges that meet there — grouping by route keeps a crossing
  // (two different routes) out of a statistic about a single road's bend.
  const byRoute = new Map<string, RoadEdge[]>();
  for (const edge of edges) {
    if (curved.has(edge.route)) curvedEdges += 1;
    const list = byRoute.get(edge.route);
    if (list) list.push(edge);
    else byRoute.set(edge.route, [edge]);
  }

  let maxTurn = 0;
  let maxTurnRoute = '';
  let maxStreetTurn = 0;
  for (const [route, list] of byRoute) {
    const heading = new Map<number, { x: number; z: number }>();
    for (const edge of list) {
      const dx = edge.points[2] - edge.points[0];
      const dz = edge.points[3] - edge.points[1];
      const length = Math.hypot(dx, dz) || 1;
      const unit = { x: dx / length, z: dz / length };
      const previous = heading.get(edge.a);
      // `a` is where this edge starts, so a heading already recorded against it
      // is the heading the previous edge ARRIVED on: the turn is between them.
      if (previous) {
        const dot = Math.min(1, Math.max(-1, previous.x * unit.x + previous.z * unit.z));
        const turn = (Math.acos(dot) * 180) / Math.PI;
        if (turn > maxTurn) {
          maxTurn = turn;
          maxTurnRoute = route;
        }
        if (route.startsWith('st:') && turn > maxStreetTurn) maxStreetTurn = turn;
      }
      heading.set(edge.b, unit);
    }
  }

  let maxTrim = 0;
  for (const intersection of topology().intersections) {
    for (const leg of intersection.legs) maxTrim = Math.max(maxTrim, leg.trim);
  }

  return {
    curvedEdges,
    maxTurnDeg: Math.round(maxTurn * 1000) / 1000,
    maxTurnRoute,
    maxStreetTurnDeg: Math.round(maxStreetTurn * 1000) / 1000,
    maxTrim: Math.round(maxTrim * 1000) / 1000,
  };
}

/** One road's centre line: the polyline the ribbon was lofted along. */
export interface RoadCentreLine {
  readonly cls: RoadClass;
  /** x,z pairs, same buffer the distance field is derived from. */
  readonly points: Float32Array;
}

/**
 * Every centre line in the network, for probes that walk the roads rather than
 * the terrain — the grade audit in `worldMap.ts` is the only consumer.
 *
 * Exposed as raw geometry rather than a sampler because the audit needs to walk
 * arc length at its own spacing and to offset laterally by the class's
 * `footwayCentre`, neither of which the topology layer knows about.
 */
export function roadCentreLines(): readonly RoadCentreLine[] {
  return graph().edges.map((edge) => ({ cls: edge.profile, points: edge.points }));
}

// ---------------------------------------------------------------------------
// Analytic field — derived from the graph, evaluated per query
// ---------------------------------------------------------------------------

// `nearestDistance` is the hot path of the entire world build. `heightAt` calls
// `roadDistanceAt` once per terrain vertex (129²) and once per ground-splat texel
// (512²) — around 280,000 queries — and a linear scan costs
// `segments × queries` calls to `distanceToSegment`. That is affordable at 33
// segments and stops being affordable the moment the lattice carries boulevards,
// alleys and curve polylines.
//
// So each class pack is wrapped in a CSR uniform grid over segment AABBs and
// queried by expanding rings. The query is **exact, not cutoff-clamped**: a ring
// stops expanding only once the best distance found is provably nearer than
// anything the unscanned cells could hold, so the result is `Math.min` over the
// same `distanceToSegment` values the linear scan produced — bit for bit, which
// is what keeps the terrain, the splat and every scatter threshold unchanged.
//
// A clamped query would have been faster still, and was rejected on evidence:
// `CityDistrict` tests `highwayDistanceAt` against `halfDiagonal + 8.4`, which
// reaches 29.6 on a 30 m plot cell, so any clamp under ~30 would silently start
// rejecting plots. Exactness costs a couple of extra rings and removes the audit.
// Cell size is chosen per pack rather than fixed. A ring query costs
// `cells scanned × per-cell overhead + candidates × distanceToSegment`, so a
// grid that is too fine spends its life walking empty cells (the 21 highway
// segments are spread over the whole 512 m world) and one that is too coarse
// degenerates to the linear scan. `sqrt(area / segments)` puts roughly one
// segment in each cell, which balances the two terms; the clamp keeps the grid
// between 4x4 and 64x64 so neither the allocation nor the ring count runs away.
const INDEX_CELL_MIN = 12.0;
const INDEX_CELL_MAX = 128.0;

interface SegmentIndex {
  /** Flat [ax,az,bx,bz]* — the segment cache itself. */
  readonly segments: Float64Array;
  readonly cell: number;
  readonly originX: number;
  readonly originZ: number;
  readonly cols: number;
  readonly rows: number;
  /** CSR row starts, length `cols * rows + 1`. */
  readonly start: Int32Array;
  /** Segment ordinals; segment `s` occupies `segments[s * 4 .. s * 4 + 3]`. */
  readonly items: Int32Array;
  /** Per-segment query stamp, so a segment straddling four cells is measured once. */
  readonly stamp: Int32Array;
  /** Fullest cell — published as `world.roads.bucketMax`. */
  readonly maxPerCell: number;
}

const EMPTY_INDEX_START = new Int32Array(1);

function buildSegmentIndex(segments: Float64Array): SegmentIndex {
  const count = segments.length / 4;
  if (count === 0) {
    return {
      segments,
      cell: INDEX_CELL_MIN,
      originX: 0,
      originZ: 0,
      cols: 0,
      rows: 0,
      start: EMPTY_INDEX_START,
      items: new Int32Array(0),
      stamp: new Int32Array(0),
      maxPerCell: 0,
    };
  }

  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < segments.length; i += 2) {
    const x = segments[i];
    const z = segments[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spread = Math.sqrt(Math.max(1, (maxX - minX) * (maxZ - minZ)) / count);
  const cell = Math.min(INDEX_CELL_MAX, Math.max(INDEX_CELL_MIN, spread));
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell));
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));

  const cellOf = (value: number, origin: number, extent: number): number => {
    const index = Math.floor((value - origin) / cell);
    return index < 0 ? 0 : index >= extent ? extent - 1 : index;
  };

  // Two passes, counting then filling — CSR, so the whole index is two typed
  // arrays and no per-cell array allocation.
  const counts = new Int32Array(cols * rows);
  const spanOf = (s: number): [number, number, number, number] => {
    const ax = segments[s * 4];
    const az = segments[s * 4 + 1];
    const bx = segments[s * 4 + 2];
    const bz = segments[s * 4 + 3];
    return [
      cellOf(Math.min(ax, bx), minX, cols),
      cellOf(Math.max(ax, bx), minX, cols),
      cellOf(Math.min(az, bz), minZ, rows),
      cellOf(Math.max(az, bz), minZ, rows),
    ];
  };
  for (let s = 0; s < count; s += 1) {
    const [c0, c1, r0, r1] = spanOf(s);
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) counts[r * cols + c] += 1;
  }
  const start = new Int32Array(cols * rows + 1);
  let maxPerCell = 0;
  for (let i = 0; i < counts.length; i += 1) {
    start[i + 1] = start[i] + counts[i];
    if (counts[i] > maxPerCell) maxPerCell = counts[i];
  }
  const items = new Int32Array(start[counts.length]);
  const cursor = start.slice(0, counts.length);
  for (let s = 0; s < count; s += 1) {
    const [c0, c1, r0, r1] = spanOf(s);
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const cell = r * cols + c;
        items[cursor[cell]] = s;
        cursor[cell] += 1;
      }
    }
  }

  return {
    segments,
    cell,
    originX: minX,
    originZ: minZ,
    cols,
    rows,
    start,
    items,
    stamp: new Int32Array(count),
    maxPerCell,
  };
}

/** Query count since load, published as `world.roads.distanceQueries`. */
let distanceQueries = 0;

function nearestDistance(x: number, z: number, index: SegmentIndex): number {
  const { segments, start, items, stamp, cell, cols, rows, originX, originZ } = index;
  if (cols === 0) return Infinity;
  distanceQueries += 1;
  // Stamps start at 1 so a freshly zeroed `stamp` never matches.
  const mark = distanceQueries;

  const qc = Math.floor((x - originX) / cell);
  const qr = Math.floor((z - originZ) / cell);
  let nearest = Infinity;

  for (let ring = 0; ; ring += 1) {
    const c0 = qc - ring;
    const c1 = qc + ring;
    const r0 = qr - ring;
    const r1 = qr + ring;
    for (let r = r0; r <= r1; r += 1) {
      if (r < 0 || r >= rows) continue;
      const wholeRow = r === r0 || r === r1;
      for (let c = c0; c <= c1; c += 1) {
        if (c < 0 || c >= cols) continue;
        // Rings 1+ only need their perimeter; the interior was scanned already.
        if (!wholeRow && c !== c0 && c !== c1) continue;
        const bucket = r * cols + c;
        for (let k = start[bucket]; k < start[bucket + 1]; k += 1) {
          const id = items[k];
          // A long lattice line lives in a dozen cells; measure it once per query.
          if (stamp[id] === mark) continue;
          stamp[id] = mark;
          const s = id * 4;
          const distance = distanceToSegment(
            x,
            z,
            segments[s],
            segments[s + 1],
            segments[s + 2],
            segments[s + 3],
          );
          if (distance < nearest) nearest = distance;
        }
      }
    }
    // Everything still unscanned lies outside the ring's world rectangle, so it
    // is at least `bound` away. Negative bound = the query point is outside that
    // rectangle (it started outside the grid), so no proof is available yet.
    const bound = Math.min(
      x - (originX + c0 * cell),
      originX + (c1 + 1) * cell - x,
      z - (originZ + r0 * cell),
      originZ + (r1 + 1) * cell - z,
    );
    if (nearest <= bound) return nearest;
    // The ring now encloses the whole grid: every segment has been scanned.
    if (c0 <= 0 && r0 <= 0 && c1 >= cols - 1 && r1 >= rows - 1) return nearest;
  }
}

/** Broadphase counters for `world.roads` (§F.3). */
export function roadFieldStats(): {
  segments: number;
  profiles: Record<'highway' | 'arterial' | 'street' | 'lane', number>;
  footpaths: { edges: number; length: number };
  bucketMax: number;
  distanceQueries: number;
} {
  const roads = graph();
  const packs = [
    roads.highwaySegments,
    roads.arterialSegments,
    roads.streetSegments,
    roads.laneSegments,
  ];
  // `path` is absent from `profiles` because it is absent from `CITY_CLASSES`:
  // footpaths are deliberately not packed into the distance field, so no plot,
  // plant or NPC placement is pushed away from one. That makes them invisible to
  // every counter above, which is why they get their own row — otherwise §C.9's
  // spiral could vanish entirely and no diagnostic would move.
  let footpathEdges = 0;
  let footpathLength = 0;
  for (const edge of roads.edges) {
    if (edge.profile !== 'path') continue;
    footpathEdges += 1;
    footpathLength += edge.length;
  }
  return {
    segments: packs.reduce((total, pack) => total + pack.segments.length / 4, 0),
    profiles: {
      highway: roads.highwaySegments.segments.length / 4,
      arterial: roads.arterialSegments.segments.length / 4,
      street: roads.streetSegments.segments.length / 4,
      lane: roads.laneSegments.segments.length / 4,
    },
    footpaths: { edges: footpathEdges, length: Math.round(footpathLength * 10) / 10 },
    bucketMax: packs.reduce((most, pack) => Math.max(most, pack.maxPerCell), 0),
    distanceQueries,
  };
}

/**
 * Distance to the nearest lattice centre-line of ANY city class.
 *
 * Every city query has to go through this rather than through `streetSegments`
 * alone. `pack('street')` used to be the whole city as far as six call sites
 * were concerned; the moment the two spine lines became boulevards, reading the
 * street pack would have left a 25.00 m corridor invisible to the terrain
 * flattening, the asphalt splat, the surface lookup and the class lookup — grass
 * under the boulevard's pavement.
 */
const CITY_CLASSES = ['arterial', 'street', 'lane'] as const;
type CityClass = (typeof CITY_CLASSES)[number];

/**
 * The subset that has a kerb. An alley is `curbHeight: 0` — it is a shared
 * surface, flush verge to verge — so the ground splat's concrete band must not
 * measure from it, or every alley grows a pavement it does not have.
 */
const CURBED_CITY_CLASSES = CITY_CLASSES.filter((cls) => PROFILES[cls].curbHeight > 0);

function cityPack(roads: Graph, cls: CityClass): SegmentIndex {
  if (cls === 'arterial') return roads.arterialSegments;
  if (cls === 'lane') return roads.laneSegments;
  return roads.streetSegments;
}

function cityDistance(x: number, z: number): number {
  const roads = graph();
  let nearest = Infinity;
  for (const cls of CITY_CLASSES) {
    const lateral = nearestDistance(x, z, cityPack(roads, cls));
    if (lateral < nearest) nearest = lateral;
  }
  return nearest;
}

/** The nearest lattice line of any city class, and which class it is. */
function nearestCityRoad(x: number, z: number): { cls: CityClass; lateral: number } {
  const roads = graph();
  let best: CityClass = 'street';
  let nearest = Infinity;
  for (const cls of CITY_CLASSES) {
    const lateral = nearestDistance(x, z, cityPack(roads, cls));
    if (lateral < nearest) {
      nearest = lateral;
      best = cls;
    }
  }
  return { cls: best, lateral: nearest };
}

/**
 * Distance to the nearest `path`-class centre line, or `Infinity` if the world
 * has no footpaths.
 *
 * Separate from `roadDistanceAt` because footpaths are separate from the road
 * distance field by design (see `Graph.pathSegments`). This is the query a
 * *planter* wants and a road query never does: park scatter has to keep its
 * trunks off the spiral's 2.60 m ribbon, and until this existed it could not
 * even tell the ribbon was there — `roadProfileAt` iterates `CITY_CLASSES` and
 * would happily report the nearest street 39 m away while the planter stood on
 * the footpath.
 */
export function footpathDistanceAt(x: number, z: number): number {
  const pack = graph().pathSegments;
  if (pack.segments.length === 0) return Infinity;
  return nearestDistance(x, z, pack);
}

/** Distance in world units to the nearest paved surface. */
export function roadDistanceAt(x: number, z: number): number {
  const roads = graph();
  const highway = nearestDistance(x, z, roads.highwaySegments);
  // City streets only exist inside the district; ignore them elsewhere so the
  // lattice does not bleed paving into the surrounding meadow.
  if (cityMaskAt(x, z) < 0.02) return highway;
  return Math.min(highway, cityDistance(x, z));
}

export function roadMaskAt(x: number, z: number): number {
  const roads = graph();
  const highway = nearestDistance(x, z, roads.highwaySegments);
  // Outer edge 0.60 past the carriageway, not 2.20/1.80. This mask is a splat,
  // not the road: since `RoadMesh.ts` lofts a real ribbon on top, every texel it
  // paints outside the ribbon's own footprint is bare terrain asphalt showing
  // past the kerb — which is what made the eye-level city frame read as a grey
  // apron with a gravel fringe. What is left is a hairline of dark under the
  // curb and the shoulder, where it belongs. (Splat only: `heightAt` flattens
  // from `roadDistanceAt`, so the flattened corridor is unchanged and the
  // ribbon still lands on flat ground out to the full ROW.)
  let mask = smoothstep(HIGHWAY_HALF_WIDTH + 0.6, HIGHWAY_HALF_WIDTH - 1.2, highway);
  const city = cityMaskAt(x, z);
  if (city > 0.02) {
    // Per class: a boulevard paints 7.50 either side, a street 5.40. Keyed off
    // the same `paintedHalfWidth` the ribbon and the graph use, so all three
    // agree on where the asphalt ends.
    for (const cls of CITY_CLASSES) {
      const half = paintedHalfWidth(cls);
      const lateral = nearestDistance(x, z, cityPack(roads, cls));
      mask = Math.max(mask, smoothstep(half + 0.6, half - 1.0, lateral) * city);
    }
  }
  return mask;
}

/**
 * Distance to the nearest *highway* centre-line, district or not. The city
 * plot placer measures against this: the highway cuts through the lattice on
 * its way north, and any plot its right-of-way intrudes into must become a
 * yard instead of a building (streets never need this — plots are enumerated
 * from the street lines themselves, setback included).
 */
export function highwayDistanceAt(x: number, z: number): number {
  return nearestDistance(x, z, graph().highwaySegments);
}

/**
 * The same measurement taken straight off the authored `HIGHWAYS` polylines,
 * **without building the graph**.
 *
 * `Zoning.cityBlocks()` needs it and cannot use `highwayDistanceAt`: zoning
 * decides where the alleys go, `buildGraph()` reads the alleys, and a
 * `graph()` call from inside zoning would therefore recurse forever. Measuring
 * against the raw waypoints breaks the cycle — and is the honest measurement
 * anyway, since the highway's route is authored, not derived.
 *
 * It differs from the graph version only at corner mitres, where the graph's
 * trimmed legs pull a metre or so off the authored vertex. Zoning tests against
 * an 8.4 clearance, so that is far inside the noise.
 */
export function authoredHighwayDistanceAt(x: number, z: number): number {
  let nearest = Infinity;
  for (const line of HIGHWAYS) {
    for (let i = 1; i < line.length; i += 1) {
      const distance = distanceToSegment(
        x,
        z,
        line[i - 1][0],
        line[i - 1][1],
        line[i][0],
        line[i][1],
      );
      if (distance < nearest) nearest = distance;
    }
  }
  return nearest;
}

/**
 * Distance to the nearest paved centre-line *ignoring* the district clip — the
 * plaza/courtyard term in `groundWeightsAt` is measured from this, because a
 * courtyard should keep clear of the highway as well as of the streets.
 */
export function pavedDistanceAt(x: number, z: number): number {
  return Math.min(cityDistance(x, z), nearestDistance(x, z, graph().highwaySegments));
}

/**
 * Signed distance past the outer edge of the nearest curbed right-of-way:
 * negative inside the ROW, positive on the ground beyond it, `Infinity` outside
 * the district.
 *
 * This is what the ground splat's concrete band measures from. It used to key
 * off `streetDistanceAt` against a hardcoded 9.00, which is `street`'s ROW/2 and
 * nothing else's — on a boulevard, whose sidewalk runs to 12.50, the band would
 * have stopped 3.50 m short and left grass showing under the pavement. Same
 * curve, one call site, class aware.
 */
export function curbedEdgeDistanceAt(x: number, z: number): number {
  if (cityMaskAt(x, z) < 0.02) return Infinity;
  const roads = graph();
  let nearest = Infinity;
  for (const cls of CURBED_CITY_CLASSES) {
    const edge =
      nearestDistance(x, z, cityPack(roads, cls)) - PROFILES[cls].rightOfWay / 2;
    if (edge < nearest) nearest = edge;
  }
  return nearest;
}

/**
 * Distance to the nearest *street* centre-line, `Infinity` outside the district.
 *
 * Separate from `pavedDistanceAt` because only the `street` profile carries a
 * sidewalk: `PROFILES.highway.sidewalk` is 0, so `RoadMesh.ts` lofts no walk
 * ribbon along a highway. Measuring the terrain's concrete band from the
 * combined distance therefore painted a 3.60 sidewalk-coloured band down both
 * highway shoulders with no geometry over it — bare terrain aggregate, which is
 * exactly the grey gravel apron that filled the foreground of the eye-level city
 * capture. The band must be keyed on the roads that actually get a sidewalk.
 */
export function streetDistanceAt(x: number, z: number): number {
  if (cityMaskAt(x, z) < 0.02) return Infinity;
  return nearestDistance(x, z, graph().streetSegments);
}

/**
 * Narrowest sidewalk that may give up its kerbside strip to planting. A street's
 * 3.60 band is all through-zone once a chibi and a pram pass each other, so it
 * gets nothing; an arterial's 5.00 can spare PLANTING_STRIP_WIDTH and still walk
 * two abreast.
 */
const PLANTING_STRIP_MIN = 4.5;
const PLANTING_STRIP_WIDTH = 1.5;

/** The band covering `lateral` (distance from the centre line), or null past the RoW. */
function bandAt(
  profile: RoadProfile,
  lateral: number,
): { kind: BandKind; inner: number; outer: number } | null {
  const bands = profile.bands;
  const n = bands.length;
  let inner = 0;
  let first = n / 2;
  // Profiles are symmetric about the centre line, so only the outward half is
  // walked. An odd count means a band straddles the centre (arterial's median):
  // it contributes half its width before the walk proper starts.
  if (n % 2 === 1) {
    const mid = (n - 1) / 2;
    inner = bands[mid].width / 2;
    if (lateral <= inner) return { kind: bands[mid].kind, inner: 0, outer: inner };
    first = mid + 1;
  }
  for (let i = first; i < n; i += 1) {
    const outer = inner + bands[i].width;
    if (lateral <= outer) return { kind: bands[i].kind, inner, outer };
    inner = outer;
  }
  return null;
}

/** The nearest road to (x, z), and how far off its centre line the point sits. */
function nearestRoad(x: number, z: number): { cls: RoadClass; lateral: number } {
  const roads = graph();
  let lateral = nearestDistance(x, z, roads.highwaySegments);
  let cls: RoadClass = 'highway';
  // Lattice roads only exist inside the city mask, so outside it the highway
  // network is the whole answer and the city sweep is skipped.
  if (cityMaskAt(x, z) >= 0.02) {
    const city = nearestCityRoad(x, z);
    if (city.lateral < lateral) {
      lateral = city.lateral;
      cls = city.cls;
    }
  }
  return { cls, lateral };
}

/**
 * Which part of the street cross-section covers (x, z), or null past the right
 * of way (open ground, lots, parks).
 *
 * This is the one honest answer to "what am I standing on". Every caller that
 * used to compare a distance-to-centre-line against a hand-tuned scalar was
 * really asking this, and could only ever be right for one profile at a time.
 */
export function surfaceAt(x: number, z: number): BandKind | null {
  const { cls, lateral } = nearestRoad(x, z);
  return bandAt(PROFILES[cls], lateral)?.kind ?? null;
}

/**
 * §F.2 test hook: the full cross-section answer at a point — which class of road
 * is nearest, which band of it covers the point, and the lateral offset.
 *
 * `cls` is null past every right of way. This is what makes the boulevard
 * falsifiable from a test: at (centerX - 40, centerZ) it must report
 * `arterial` / `median` / 0.00, and 3.20 either side of that, `arterial` /
 * `travel` — the geometry, read back from the same tables the mesh was lofted
 * from rather than from a screenshot.
 */
export function roadProfileAt(
  x: number,
  z: number,
): { cls: RoadClass | null; band: BandKind | null; lateral: number } {
  const { cls, lateral } = nearestRoad(x, z);
  const band = bandAt(PROFILES[cls], lateral);
  return { cls: band ? cls : null, band: band?.kind ?? null, lateral };
}

/**
 * Is (x, z) on a surface a pedestrian belongs on when standing still?
 *
 * Sidewalks and verges yes; open ground past the right of way yes. Travel lanes,
 * parking, shoulders, medians, gutters and the curb face itself, no — those are
 * where a townsperson gets run over, or looks like they are about to be.
 *
 * A CROSSING is not exempt and is not meant to be: a crossing is a place to walk
 * across, never a place to stop, so the carriageway reads as off-limits here even
 * where it is painted with zebra stripes.
 *
 * A `lane` is the one exception, and it is the point of the class rather than a
 * loophole: a service alley (§D.3) is a SHARED SURFACE — no kerb, no markings,
 * 3.5 m/s — where the pedestrian has priority and a delivery van creeps. Its
 * travel band is somewhere a townsperson may legitimately stand, so refusing it
 * would leave the delivery-yard cast permanently trying to leave their own alley.
 */
export function pedestrianSafeAt(x: number, z: number): boolean {
  const { cls, lateral } = nearestRoad(x, z);
  const kind = bandAt(PROFILES[cls], lateral)?.kind ?? null;
  if (kind === null || kind === 'sidewalk' || kind === 'verge') return true;
  return cls === 'lane';
}

/**
 * May vegetation stand at (x, z)?
 *
 * Scatter used to gate on a scalar distance-to-centre-line, which cannot be
 * correct for more than one profile at once: 9.0 clears a street's sidewalk
 * (which ends at exactly 9.0) but sits inside an arterial's, and the 4.5 the
 * ground cover used was on the carriageway of both. Hence a band lookup.
 *
 * A plant may stand past the right of way, on a grass verge (that is what a
 * verge is FOR), or in the kerbside strip of a sidewalk wide enough to carry
 * one. Never on travel, parking, shoulder, median, gutter or curb, and never in
 * a narrow sidewalk, which is through-zone end to end.
 *
 * **Footpaths are checked separately, and have to be.** `nearestRoad` resolves
 * through `CITY_CLASSES`, which excludes `path` so that nothing is pushed away
 * from a park path — correct for plots and NPCs, wrong for exactly this
 * function. Without the second test the band lookup would answer "48 m from the
 * nearest street, plant away" for a candidate standing on the middle of
 * Bellflower Park's spiral.
 */
export function plantableAt(x: number, z: number): boolean {
  if (footpathDistanceAt(x, z) < FOOTPATH_PLANTING_CLEARANCE) return false;
  const { cls, lateral } = nearestRoad(x, z);
  const band = bandAt(PROFILES[cls], lateral);
  if (!band) return true;
  if (band.kind === 'verge') return true;
  if (band.kind !== 'sidewalk') return false;
  if (band.outer - band.inner < PLANTING_STRIP_MIN) return false;
  return lateral <= band.inner + PLANTING_STRIP_WIDTH;
}

/**
 * Keep-out from a footpath centre line. Half the 2.60 m ribbon is 1.30; the
 * extra 0.40 is because a prop's ORIGIN is what gets tested and its canopy is
 * not a point — at exactly 1.30 a shrub's skirt overhangs the gravel.
 */
const FOOTPATH_PLANTING_CLEARANCE = PROFILES.path.rightOfWay / 2 + 0.4;

/**
 * The painted half-width the analytic mask uses. Both classes now agree with
 * `profile(cls).carriageway / 2` = 5.40 (`CITY.streetHalfWidth` moved to 5.40 with
 * landing R), so the splat, the graph and the ribbon are the same width.
 */
function paintedHalfWidth(cls: RoadClass): number {
  if (cls === 'street') return CITY.streetHalfWidth;
  return PROFILES[cls].carriageway / 2;
}

function classAt(x: number, z: number): RoadClass | null {
  const roads = graph();
  const highway = nearestDistance(x, z, roads.highwaySegments);
  if (cityMaskAt(x, z) >= 0.02) {
    for (const cls of CITY_CLASSES) {
      const lateral = nearestDistance(x, z, cityPack(roads, cls));
      if (lateral <= paintedHalfWidth(cls) && lateral <= highway) return cls;
    }
  }
  return highway <= paintedHalfWidth('highway') ? 'highway' : null;
}

// ---------------------------------------------------------------------------
// Edge sampling
// ---------------------------------------------------------------------------

function edgeOrThrow(edge: number): RoadEdge {
  const edges = graph().edges;
  const found = edges[edge];
  if (!found) throw new Error(`RoadNetwork: no edge ${edge} (have ${edges.length})`);
  return found;
}

function sampleEdge(edge: number, t: number, out: Vec2): { tangentX: number; tangentZ: number } {
  const found = edgeOrThrow(edge);
  const ax = found.points[0];
  const az = found.points[1];
  const bx = found.points[2];
  const bz = found.points[3];
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  out.x = ax + (bx - ax) * clamped;
  out.z = az + (bz - az) * clamped;
  const inverse = found.length === 0 ? 0 : 1 / found.length;
  return { tangentX: (bx - ax) * inverse, tangentZ: (bz - az) * inverse };
}

function offsetPoint(edge: number, t: number, lateral: number, out: Vec2): void {
  const tangent = sampleEdge(edge, t, out);
  // `(t.z, -t.x)` is the LEFT of the t-increasing direction (check: eastbound
  // tangent (1,0) offsets to -z = north, which is your left facing east), so
  // +lateral goes LEFT. This was documented backwards as a right-hand normal;
  // TrafficSystem already compensates with a negated lateral for right-hand
  // traffic (see the handedness note where lanes are built).
  out.x += tangent.tangentZ * lateral;
  out.z += -tangent.tangentX * lateral;
}

function nearestEdge(x: number, z: number): { edge: number; t: number; lateral: number } {
  const edges = graph().edges;
  let bestEdge = 0;
  let bestT = 0;
  let bestDistance = Infinity;
  for (const edge of edges) {
    const ax = edge.points[0];
    const az = edge.points[1];
    const bx = edge.points[2];
    const bz = edge.points[3];
    const dx = bx - ax;
    const dz = bz - az;
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / lengthSq));
    const distance = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (distance < bestDistance) {
      bestDistance = distance;
      bestEdge = edge.id;
      bestT = t;
    }
  }
  // Signed lateral: positive to the right of the direction of travel.
  const edge = edgeOrThrow(bestEdge);
  const tangentX = (edge.points[2] - edge.points[0]) / (edge.length || 1);
  const tangentZ = (edge.points[3] - edge.points[1]) / (edge.length || 1);
  const px = edge.points[0] + (edge.points[2] - edge.points[0]) * bestT;
  const pz = edge.points[1] + (edge.points[3] - edge.points[1]) * bestT;
  const lateral = (x - px) * tangentZ - (z - pz) * tangentX;
  return { edge: bestEdge, t: bestT, lateral };
}

// ---------------------------------------------------------------------------
// Crosswalks (§2.5) and furniture slots (§3) — lazy, no consumers yet
// ---------------------------------------------------------------------------

let crosswalkCache: Crosswalk[] | null = null;

/**
 * §2.5.3 crosswalks, measured off the real deck geometry.
 *
 * The near edge sits on the crossing carriageway's edge line (`trim - cornerRadius`)
 * and the band is `CROSSWALK_DEPTH` deep, so its far edge lands exactly 0.60 beyond
 * the corner-arc tangent point — the standard's wording and the deck's arithmetic
 * agree once both are derived from the same trim. It also means the crossing is the
 * sidewalk's through-zone continued straight across the road, which is the whole
 * reason the depth equals the sidewalk width.
 */
function crosswalks(): readonly Crosswalk[] {
  if (crosswalkCache) return crosswalkCache;
  const out: Crosswalk[] = [];
  for (const intersection of topology().intersections) {
    if (intersection.control === 'none') continue;
    for (const leg of intersection.legs) {
      // §2.2: uncurbed classes carry no sidewalk, so nothing crosses them here.
      if (leg.curbHeight <= 0) continue;
      const setback = leg.trim - intersection.cornerRadius + CROSSWALK_DEPTH / 2;
      out.push({
        node: intersection.node,
        edge: leg.edge,
        centre: {
          x: intersection.position.x + leg.direction.x * setback,
          z: intersection.position.z + leg.direction.z * setback,
        },
        tangent: { x: leg.normal.x, z: leg.normal.z },
        width: leg.halfWidth * 2,
        depth: CROSSWALK_DEPTH,
      });
    }
  }
  crosswalkCache = out;
  return out;
}

/**
 * §3's finest cadence is the 6.00 parking bay, and every other spacing in the
 * table is a multiple of it, so 6.00 is the lattice a consumer filters down from.
 *
 * It matters that this is not the 9.00 tree spacing: a street block face between
 * two corner-arc tangents is only `32.00 - 2 x 8.40 = 15.20` long, and a 9.00
 * lattice fits ONE slot on it. That produced one lamp per block face — a lamp
 * every ~54 units per side, twice the §3 figure and visibly threadbare. At 6.00
 * the same face carries two, which lands the staggered lamp line on 27 per side
 * against §3's 26.
 */
const FURNITURE_SPACING = 6.0;
/** §3: furniture-zone props sit +0.60 from the curb face. */
const FURNITURE_OFFSET = 0.6;
/** Clear of the corner return, so nothing stands in the crosswalk landing. */
const FURNITURE_END_MARGIN = 2.0;

let furnitureCache: FurnitureSlot[] | null = null;

/**
 * Furniture-zone slots along every curbed edge, both sides.
 *
 * TODO(R): §3 is prop-specific (lamp 26.00 staggered, bench 40.00, hydrant 60.00,
 * bus shelter 200.00) but `FurnitureSlot` carries no prop kind, so this emits the
 * 9.00 base lattice and `RoadSigns.ts` filters it (every 3rd slot ~ lamp spacing,
 * and so on). The `gutter` (drain grates, -0.10), `parking` (parked cars, -1.10)
 * and `frontage` (A-boards, +2.60) zones are NOT emitted yet, and highway verge
 * slots (guard rails at 20.00) are not either.
 */
function furnitureSlots(): readonly FurnitureSlot[] {
  if (furnitureCache) return furnitureCache;
  const roads = graph();
  const out: FurnitureSlot[] = [];
  const point: Vec2 = { x: 0, z: 0 };
  // Slots are emitted per SPAN, not per edge: a lamp standing in the middle of an
  // intersection is the single most obvious tell that the road system is fake.
  for (const span of topology().spans) {
    const edge = roads.edges[span.edge];
    const profile = PROFILES[span.profile];
    if (profile.curbHeight <= 0) continue;
    const lateral = profile.carriageway / 2 + FURNITURE_OFFSET;
    const tangentX = (edge.points[2] - edge.points[0]) / (edge.length || 1);
    const tangentZ = (edge.points[3] - edge.points[1]) / (edge.length || 1);
    // Distributed, not marched: marching from one end leaves a ragged tail at the
    // other, which reads as props huddling near one corner of every block.
    //
    // The end margin is paid at DECK ends only. A curved line is a chain of
    // 12.00 edges, so most span ends are now tessellation vertices in the middle
    // of open kerb — no corner return, no crosswalk landing, nothing to keep
    // clear. Charging them 2.00 each took a 12.00 piece down to 8.00 usable,
    // which rounds to a single slot, and the two pieces either side of every
    // junction fell under zero and emitted nothing at all: a quarter of the
    // district's street furniture vanished the moment four lines bowed.
    const startMargin = span.startDeck ? FURNITURE_END_MARGIN : 0;
    const usable = span.s1 - span.s0 - startMargin - (span.endDeck ? FURNITURE_END_MARGIN : 0);
    if (usable <= 0) continue;
    const count = Math.max(1, Math.round(usable / FURNITURE_SPACING));
    for (let k = 0; k < count; k += 1) {
      const s = span.s0 + startMargin + (usable * (k + 0.5)) / count;
      const t = s / edge.length;
      for (const side of [-1, 1] as const) {
        offsetPoint(edge.id, t, lateral * side, point);
        // Faces the carriageway: the inward normal for this side.
        out.push({
          edge: edge.id,
          t,
          side,
          position: { x: point.x, z: point.z },
          yaw: Math.atan2(-tangentZ * side, tangentX * side),
          zone: 'furniture',
        });
      }
    }
  }
  furnitureCache = out;
  return out;
}

// ---------------------------------------------------------------------------
// Sidewalk graph (§7.3) — through-zone centre lines + crossings, CSR + A*
// ---------------------------------------------------------------------------

/** §1.6: the clear walkway is 2.60 on every curbed class. */
const THROUGH_ZONE = 2.6;
/** §2.1 arterial: `front 1.00 | through 2.60 | furn 1.40`; the street has no frontage strip. */
const FRONTAGE_ZONE: Readonly<Partial<Record<RoadClass, number>>> = { arterial: 1.0 };

/**
 * Lateral offset from the carriageway centre line to the through-zone centre line.
 * street:   5.40 + furniture 1.00 + 1.30 = 7.70
 * arterial: 7.50 + furniture 1.40 + 1.30 = 10.20
 */
function throughZoneOffset(profile: RoadProfile): number {
  const sidewalk = profile.bands[0].width;
  const furniture = sidewalk - THROUGH_ZONE - (FRONTAGE_ZONE[profile.id] ?? 0);
  return profile.carriageway / 2 + furniture + THROUGH_ZONE / 2;
}

/**
 * Public form of the above: the lateral offset a character should stand at to be
 * on the clear walkway of `cls`, not in the furniture strip and not in the road.
 *
 * Exported because [Game.ts](../game/Game.ts) derives SPAWN and the street
 * vantages from it. Hard-coding the street's 7.70 there put the spawn 0.20
 * outside the kerb once the lines through the town centre became boulevards.
 */
export function walkwayOffset(cls: RoadClass): number {
  return throughZoneOffset(PROFILES[cls]);
}

/** Centre of the footway SLAB (kerb face to building line) — a camera vantage. */
export function footwayCentre(cls: RoadClass): number {
  const profile = PROFILES[cls];
  return (profile.carriageway / 2 + profile.rightOfWay / 2) / 2;
}

const SIDEWALK_SAMPLE_SPACING = 4.0;
/** §2.6 timing: worst-case wait for a crossing, used as the A* penalty scale. */
const CROSSING_WAIT_SECONDS = 9.0;

let sidewalkCache: SidewalkGraph | null = null;

/**
 * Per-slot crossing codes packed into `crossingFlags`. Anything non-zero cuts a
 * carriageway; signalised crossings also carry the axis of the street they cut,
 * because that is the traffic a pedestrian on that crossing conflicts with.
 */
const CROSS_NONE = 0;
/** Crossing at a stop-controlled node: vehicles yield, pedestrians walk anytime. */
const CROSS_STOP = 1;
/** Signalised crossing cutting an east-west street (conflicts with axis 0). */
const CROSS_SIGNAL_AXIS0 = 2;
/** Signalised crossing cutting a north-south street (conflicts with axis 1). */
const CROSS_SIGNAL_AXIS1 = 3;

function buildSidewalkGraph(): SidewalkGraph {
  const roads = graph();
  const xs: number[] = [];
  const zs: number[] = [];
  const adjacency: number[][] = [];
  const crossing: number[][] = [];
  const point: Vec2 = { x: 0, z: 0 };

  const addNode = (x: number, z: number): number => {
    xs.push(x);
    zs.push(z);
    adjacency.push([]);
    crossing.push([]);
    return xs.length - 1;
  };
  const link = (a: number, b: number, crossCode: number): void => {
    adjacency[a].push(b);
    crossing[a].push(crossCode);
    adjacency[b].push(a);
    crossing[b].push(crossCode);
  };

  // One run of nodes per (edge, side), along the through-zone centre line.
  const runs = new Map<string, number[]>();
  for (const edge of roads.edges) {
    const profile = PROFILES[edge.profile];
    if (profile.curbHeight <= 0) continue;
    const lateral = throughZoneOffset(profile);
    const steps = Math.max(1, Math.round(edge.length / SIDEWALK_SAMPLE_SPACING));
    for (const side of [-1, 1] as const) {
      const run: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        offsetPoint(edge.id, i / steps, lateral * side, point);
        run.push(addNode(point.x, point.z));
      }
      for (let i = 1; i < run.length; i += 1) link(run[i - 1], run[i], CROSS_NONE);
      runs.set(`${edge.id}|${side}`, run);
    }
  }

  // A `lane` has no kerb, so the loop above skips it and an alley would be a
  // hole in the walk network — every shop back door unreachable on foot. On a
  // shared surface the walkable line IS the centre line, so a lane gets ONE run
  // at lateral 0, registered under side `0`.
  //
  // A `path` is the same shape of thing and takes the same treatment: 2.60 of
  // gravel, no kerb, walkable end to end. Skipping it would make Bellflower
  // Park's spiral (§C.9) a ribbon nobody can be routed onto — 210 m of drawn
  // footpath with no pedestrian on it, which is worse than not building it.
  //
  // Both ends are trimmed back by the crossing road's half right-of-way, which
  // is not cosmetic: an untrimmed run would put its terminal node in the middle
  // of the street's carriageway, and the corner loop below would then measure
  // the mouth link as cutting a road it never crosses — labelling the walk into
  // one's own alley a stop-controlled crossing.
  const majorHalfWidthAt = (nodeId: number): number => {
    let widest = 0;
    for (const leg of roads.legs[nodeId]) {
      const other = PROFILES[roads.edges[leg.edge].profile];
      if (other.curbHeight <= 0) continue;
      widest = Math.max(widest, other.rightOfWay / 2);
    }
    return widest;
  };
  for (const edge of roads.edges) {
    if (edge.profile !== 'lane' && edge.profile !== 'path') continue;
    const t0 = majorHalfWidthAt(edge.a) / edge.length;
    const t1 = 1 - majorHalfWidthAt(edge.b) / edge.length;
    if (t1 - t0 < 1e-3) continue;
    const steps = Math.max(1, Math.round((edge.length * (t1 - t0)) / SIDEWALK_SAMPLE_SPACING));
    const run: number[] = [];
    for (let i = 0; i <= steps; i += 1) {
      offsetPoint(edge.id, t0 + ((t1 - t0) * i) / steps, 0, point);
      run.push(addNode(point.x, point.z));
    }
    for (let i = 1; i < run.length; i += 1) link(run[i - 1], run[i], CROSS_NONE);
    runs.set(`${edge.id}|0`, run);
  }

  // Crossings: at every stop-controlled node, tie together the nearest sample on
  // each incident sidewalk run. That is what makes a corner traversable (§2.5.5).
  for (const node of roads.nodes) {
    if (node.control === 'none') continue;
    const corner: number[] = [];
    for (const leg of roads.legs[node.id]) {
      // Side 0 is the alley centre-line run; a kerbed road never registers one.
      for (const side of [-1, 0, 1] as const) {
        const run = runs.get(`${leg.edge}|${side}`);
        if (!run) continue;
        let best = -1;
        let bestDistance = Infinity;
        for (const candidate of run) {
          const distance = Math.hypot(xs[candidate] - node.x, zs[candidate] - node.z);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = candidate;
          }
        }
        if (best >= 0) corner.push(best);
      }
    }
    // A corner link only counts as a crossing when it actually cuts a carriageway;
    // walking round the same corner between two runs on the same side does not.
    // A link that cuts TWO carriageways is the diagonal through the junction box —
    // there is no crosswalk there, so it is not linked at all: the legal route via
    // two single-street crossings always exists and law-abiding NPCs take it.
    const incident = roads.legs[node.id].map((leg) => roads.edges[leg.edge]);
    for (let i = 0; i < corner.length; i += 1) {
      for (let j = i + 1; j < corner.length; j += 1) {
        const a = corner[i];
        const b = corner[j];
        let hits = 0;
        let cutEdge: RoadEdge | null = null;
        for (const edge of incident) {
          const hit = segmentIntersection(
            xs[a],
            zs[a],
            xs[b],
            zs[b],
            edge.points[0],
            edge.points[1],
            edge.points[2],
            edge.points[3],
          );
          if (hit) {
            hits += 1;
            if (!cutEdge) cutEdge = edge;
          }
        }
        if (hits >= 2) continue; // jaywalk diagonal — never linked
        let code = CROSS_NONE;
        if (cutEdge) {
          if (node.control === 'signal') {
            // The traffic a pedestrian conflicts with runs ALONG the street being
            // cut, so the crossing inherits that street's signal axis.
            const axis = signalAxisOf(
              cutEdge.points[2] - cutEdge.points[0],
              cutEdge.points[3] - cutEdge.points[1],
            );
            code = axis === 0 ? CROSS_SIGNAL_AXIS0 : CROSS_SIGNAL_AXIS1;
          } else {
            code = CROSS_STOP;
          }
        }
        link(a, b, code);
      }
    }
  }

  // --- CSR ------------------------------------------------------------------
  const count = xs.length;
  const offsets = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) offsets[i + 1] = offsets[i] + adjacency[i].length;
  const edgeArray = new Int32Array(offsets[count]);
  const crossingFlags = new Uint8Array(offsets[count]);
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < adjacency[i].length; k += 1) {
      edgeArray[offsets[i] + k] = adjacency[i][k];
      crossingFlags[offsets[i] + k] = crossing[i][k];
    }
  }

  const nodes = new Float32Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    nodes[i * 2] = xs[i];
    nodes[i * 2 + 1] = zs[i];
  }

  const cost = (a: number, b: number): number =>
    Math.hypot(xs[a] - xs[b], zs[a] - zs[b]);

  const cache = new Map<number, Int32Array>();
  const CACHE_LIMIT = 64;

  const search = (from: number, to: number): Int32Array => {
    const key = from * count + to;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }

    const gScore = new Float64Array(count).fill(Infinity);
    const cameFrom = new Int32Array(count).fill(-1);
    const closed = new Uint8Array(count);
    // Binary heap of (fScore, node).
    const heapScore: number[] = [];
    const heapNode: number[] = [];
    const push = (score: number, node: number): void => {
      heapScore.push(score);
      heapNode.push(node);
      let i = heapScore.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heapScore[parent] <= heapScore[i]) break;
        [heapScore[parent], heapScore[i]] = [heapScore[i], heapScore[parent]];
        [heapNode[parent], heapNode[i]] = [heapNode[i], heapNode[parent]];
        i = parent;
      }
    };
    const pop = (): number => {
      const top = heapNode[0];
      const lastScore = heapScore.pop() as number;
      const lastNode = heapNode.pop() as number;
      if (heapScore.length > 0) {
        heapScore[0] = lastScore;
        heapNode[0] = lastNode;
        let i = 0;
        for (;;) {
          const left = i * 2 + 1;
          const right = left + 1;
          let smallest = i;
          if (left < heapScore.length && heapScore[left] < heapScore[smallest]) smallest = left;
          if (right < heapScore.length && heapScore[right] < heapScore[smallest]) smallest = right;
          if (smallest === i) break;
          [heapScore[smallest], heapScore[i]] = [heapScore[i], heapScore[smallest]];
          [heapNode[smallest], heapNode[i]] = [heapNode[i], heapNode[smallest]];
          i = smallest;
        }
      }
      return top;
    };

    gScore[from] = 0;
    push(cost(from, to), from);
    let found = false;
    while (heapNode.length > 0) {
      const current = pop();
      if (current === to) {
        found = true;
        break;
      }
      if (closed[current]) continue;
      closed[current] = 1;
      for (let k = offsets[current]; k < offsets[current + 1]; k += 1) {
        const next = edgeArray[k];
        if (closed[next]) continue;
        // The signal-phase term is a runtime concern; the static cost uses the
        // worst case so a cached path never under-estimates a crossing.
        const tentative =
          gScore[current] + cost(current, next) + (crossingFlags[k] ? CROSSING_WAIT_SECONDS : 0);
        if (tentative >= gScore[next]) continue;
        gScore[next] = tentative;
        cameFrom[next] = current;
        push(tentative + cost(next, to), next);
      }
    }

    let result: Int32Array;
    if (!found) {
      result = new Int32Array(0);
    } else {
      const reversed: number[] = [];
      for (let node = to; node !== -1; node = cameFrom[node]) {
        reversed.push(node);
        if (node === from) break;
      }
      reversed.reverse();
      result = Int32Array.from(reversed);
    }

    cache.set(key, result);
    if (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return result;
  };

  return {
    nodes,
    edges: edgeArray,
    offsets,
    nearestNode(x: number, z: number): number {
      let best = -1;
      let bestDistance = Infinity;
      for (let i = 0; i < count; i += 1) {
        const dx = nodes[i * 2] - x;
        const dz = nodes[i * 2 + 1] - z;
        const distance = dx * dx + dz * dz;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      }
      return best;
    },
    path(from: number, to: number, out: Int32Array): number {
      if (from < 0 || to < 0 || from >= count || to >= count) return 0;
      const found = search(from, to);
      const written = Math.min(found.length, out.length);
      for (let i = 0; i < written; i += 1) out[i] = found[i];
      return written;
    },
    isCrossing(edgeIndex: number): boolean {
      if (edgeIndex < 0 || edgeIndex >= crossingFlags.length) return false;
      return crossingFlags[edgeIndex] !== CROSS_NONE;
    },
    crosswalkPenalty(edgeIndex: number, signalPhase: number): number {
      if (edgeIndex < 0 || edgeIndex >= crossingFlags.length) return 0;
      const code = crossingFlags[edgeIndex];
      if (code === CROSS_NONE) return 0;
      // Stop-controlled crossing: vehicles must stop, pedestrians have priority.
      if (code === CROSS_STOP) return 0;
      // Signalised: the walk window is the conflicting street's red interval. The
      // conflicting axis is red while the PERPENDICULAR axis holds green, so the
      // window opens at the perpendicular green (u = 0) and runs the 8 s of that
      // green — the trailing 1.5 s amber is the pedestrian clearance buffer.
      const conflictAxis = code === CROSS_SIGNAL_AXIS0 ? 0 : 1;
      const seconds = signalPhase * SIGNAL_CYCLE_SECONDS;
      const u =
        (((seconds - (1 - conflictAxis) * SIGNAL_PHASE_SECONDS) % SIGNAL_CYCLE_SECONDS) +
          SIGNAL_CYCLE_SECONDS) %
        SIGNAL_CYCLE_SECONDS;
      return u < SIGNAL_GREEN_SECONDS ? 0 : SIGNAL_CYCLE_SECONDS - u;
    },
  };
}

function sidewalkGraph(): SidewalkGraph {
  if (!sidewalkCache) sidewalkCache = buildSidewalkGraph();
  return sidewalkCache;
}

// ---------------------------------------------------------------------------
// Facade
// ---------------------------------------------------------------------------

let networkCache: RoadNetwork | null = null;

/**
 * The world's road network.
 *
 * `rng` is part of the §7.3 signature for the day edge layout becomes seeded; the
 * current network is fully authored (`HIGHWAYS` + the `CITY` lattice) and therefore
 * consumes no randomness, which is why landing L1 does not need `src/world/seeds.ts`.
 */
export function buildRoadNetwork(_rng?: Rng): RoadNetwork {
  if (networkCache) return networkCache;
  const roads = graph();
  networkCache = {
    get nodes(): readonly RoadNode[] {
      return roads.nodes;
    },
    get edges(): readonly RoadEdge[] {
      return roads.edges;
    },
    bounds: roads.bounds,
    profile: roadProfile,
    distanceTo: roadDistanceAt,
    maskAt: roadMaskAt,
    classAt,
    sample: sampleEdge,
    offsetPoint,
    nearestEdge,
    crosswalks,
    furnitureSlots,
    sidewalkGraph,
    intersections: roadIntersections,
    spans: roadSpans,
    joints: roadJoints,
    signalPhase(node: number, elapsed: number): number {
      const found = roads.nodes[node];
      const offset = found ? found.signalOffset : 0;
      const phase = ((elapsed + offset) % SIGNAL_CYCLE_SECONDS) / SIGNAL_CYCLE_SECONDS;
      return phase < 0 ? phase + 1 : phase;
    },
  };
  return networkCache;
}
