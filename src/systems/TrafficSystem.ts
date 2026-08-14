import * as THREE from 'three';
import type { FrameContext } from '../core/types';
import { createSeededRandom } from '../utils/random';
import type {
  Crosswalk,
  IntersectionLeg,
  NodeControl,
  RoadClass,
  RoadNetwork,
  RoadProfile,
  Vec2,
} from '../world/RoadNetwork';
import { signalPhase } from '../world/RoadSigns';
import { buildRiderVariants, buildVehicleCatalog } from '../vehicles/VehicleCatalog';
import { planBusStops } from '../world/TransitStops';
import type { BusStop } from '../world/TransitStops';
import { createOutlineMaterial, pixelScaleFor } from '../world/outline/OutlineMaterial';
import { bakeOutlineNormals } from '../world/outline/outlineNormals';
import { LID_FLOOR, blinkLid, blinkPhase } from '../characters/blink';

/**
 * The vehicle layer: a small pooled fleet of themed toy cars (see
 * [VehicleCatalog.ts](../vehicles/VehicleCatalog.ts)) driving the road network
 * lawfully.
 *
 * Rendering: ONE `THREE.BatchedMesh` holds every body, every wheel and every
 * rider — ten vehicle geometries + six rider figures, ~150 instances, one draw
 * call (+1 in the shadow pass). Wheels are separate instances of a per-model
 * wheel geometry so they can spin; riders are instances of the shared seated
 * figures from `buildRiderVariants()`, parented to the body matrix each frame.
 * A second, mirrored BatchedMesh draws the fleet's cartoon ink (`outline` option).
 *
 * Occupancy: the driver seat is always filled (a scooter cannot ride itself);
 * extra seats fill with seeded probability so the fleet reads as townsfolk going
 * places, not a parade.
 *
 * Driving law, all read from the public `RoadNetwork` API (this module never
 * touches signal-head placement or NPC crossing logic — it *consumes*
 * `RoadSigns.signalPhase`, the exact function that lights the lenses, so a car and
 * the head it is looking at can never disagree):
 *  - Right-hand traffic on the lane centre-line (via `offsetPoint`; see the
 *    handedness note where lanes are built).
 *  - Signals: red/amber stop at the stop bar (amber only if the brake is
 *    comfortable), green proceeds.
 *  - `stop` nodes: full stop at the bar, a beat of hesitation, then a per-node
 *    lock so two cars never enter the junction box together.
 *  - Crosswalk yield: an occupied crosswalk on the approach reads as red.
 *  - Car-following: braking envelope against the leader on the same lane.
 *
 * Determinism: every spawn position, model choice and turn decision comes from
 * `createSeededRandom(seed + TRAFFIC_STREAM_OFFSET)`; the signal law is a pure
 * function of `ctx.elapsed`. `--freeze` captures pass `delta 0 / elapsed 0`, so a
 * staged screenshot replays exactly.
 */

/** Own RNG stream: farm +7717, city +3301, npcs +13513, traffic +9091, transit +15161. */
const TRAFFIC_STREAM_OFFSET = 9091;

/** m/s². Gentle toy-town driving; BRAKE is the planning envelope. */
const ACCEL = 2.6;
const BRAKE = 4.0;
/** Amber dilemma-zone test: stop only if this deceleration suffices. */
const COMFORT_BRAKE = 2.6;
/** Bumper-to-bumper following gap, plus a speed-scaled headway. */
const FOLLOW_GAP = 1.4;
const FOLLOW_HEADWAY = 0.55;
/** Seconds of full stop required at a stop sign before claiming the junction. */
const STOP_LINGER = 0.85;
/** Cap through a turn sharper than ~30 degrees. */
const TURN_SPEED = 3.2;
/** Highways let the fleet stretch its legs, still far below the 22 m/s limit. */
const HIGHWAY_CRUISE_FACTOR = 2.1;
/** How far past the crosswalk band a pedestrian still counts as "in" it. */
const PED_ALONG_MARGIN = 0.9;
const PED_ACROSS_MARGIN = 0.8;
/** Transit: how long the microbus holds the kerb while its queue boards. */
const BUS_DWELL = 3.8;
/** How long the hailed taxi waits at the fare's kerb before rolling on. */
const TAXI_WAIT = 4.5;
/**
 * Passenger queues and tints draw from their OWN stream: the 9091 stream's
 * draw order (spawn layout, every turn decision) is baked into existing capture
 * baselines, and adding transit must not shift it. Append-only like
 * `SEED_OFFSET` — this offset is now taken.
 */
const TRANSIT_STREAM_OFFSET = 15161;
/** The people-mover and the cab, found by id so catalog order stays free. */
const BUS_MODEL_ID = 'rainbow-microbus';
const TAXI_MODEL_ID = 'honeypot-taxi';

interface LaneStop {
  /** Arc position of the stop along the lane, metres. */
  readonly s: number;
  /** `BusStop.id` in the shared plan (see TransitStops.ts). */
  readonly stop: number;
}
/** Chance each non-driver seat is occupied at spawn (driver seats always are). */
const PASSENGER_CHANCE = 0.55;

interface Lane {
  readonly index: number;
  readonly edge: number;
  readonly from: number;
  readonly to: number;
  readonly t0: number;
  readonly t1: number;
  readonly length: number;
  /** Signed lateral for `offsetPoint`: +laneOffset with t, -laneOffset against it. */
  readonly lateral: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly profile: RoadClass;
  readonly speedLimit: number;
  /** Law at the END node (`to`). */
  readonly control: NodeControl;
  readonly axis: 0 | 1;
  readonly signalOffset: number;
  /** Stop-bar distance from the node centre, measured to the front bumper. */
  readonly endClear: number;
  /** Same measure at the START node — how much of the lane is still deck. */
  readonly startClear: number;
  /** Approach crosswalk on this lane (index into `crosswalks`), or -1. */
  readonly crosswalk: number;
  /** Outgoing lane indices at `to`, U-turn excluded unless it is the only exit. */
  next: readonly number[];
  reverse: number;
  /** Kerb bus stops this lane serves, ascending s. Empty off the bus map. */
  stops: readonly LaneStop[];
}

type WaitCause = 'none' | 'signal' | 'stop' | 'ped' | 'gap' | 'dwell' | 'hail';

interface AgentRider {
  /** Index into the model's `seats`. */
  readonly seat: number;
  /** Index into the rider variant pool (for diagnostics/triangle accounting). */
  readonly variant: number;
  readonly instance: number;
  /** Mirror instance in the ink batch; -1 when the outline pass is off. */
  readonly outlineInstance: number;
}

interface Agent {
  model: number;
  lane: number;
  prevLane: number;
  nextLane: number;
  /** Arc length along the lane, metres. */
  s: number;
  v: number;
  wheelAngle: number;
  /** Stop-sign bookkeeping. */
  stopWait: number;
  clearedStop: boolean;
  lockNode: number;
  waitCause: WaitCause;
  /** Transit (buses): index into `lane.stops` of the next stop; -1 = unresolved. */
  stopCursor: number;
  /** Seconds spent boarding at the current stop. */
  dwellWait: number;
  /** `BusStop.id` being served right now, or -1. Drives the passenger pass. */
  dwellStop: number;
  /** Constant 0..1 offset into the shared blink cycle. See `characters/blink.ts`. */
  readonly blinkPhase: number;
  readonly bodyInstance: number;
  readonly wheelInstances: readonly number[];
  readonly eyeInstance: number;
  /** Mirror instances in the ink batch; -1 when the outline pass is off. */
  readonly outlineBodyInstance: number;
  readonly outlineWheelInstances: readonly number[];
  readonly outlineEyeInstance: number;
  readonly riders: readonly AgentRider[];
}

export interface TrafficSystemOptions {
  scene: THREE.Object3D;
  roads: RoadNetwork;
  ground: (x: number, z: number) => number;
  seed: number;
  mobile: boolean;
  /** Live pedestrian positions, polled for crosswalk yields. */
  pedestrians?: () => readonly { x: number; z: number }[];
  /** Fleet size override (default 18 desktop / 8 mobile). */
  fleet?: number;
  /**
   * Draw the fleet's inverted-hull ink pass. Defaults on — the cars are the only
   * moving props the player looks straight at, and without it they were the one
   * thing in frame with no line while Bubu, the NPCs and the props all had one.
   * Costs exactly one extra draw call and a second copy of the fleet's triangles.
   */
  outline?: boolean;
}

export interface TrafficDiagnostics {
  count: number;
  moving: number;
  waiting: number;
  waitingAtSignal: number;
  waitingAtStop: number;
  yieldingToPedestrians: number;
  /** Townsfolk seated across the fleet — drivers plus passengers. */
  riders: number;
  drawCalls: number;
  triangles: number;
  /** Whether the fleet's ink pass is drawing (its cost is in the rows above). */
  outlined: boolean;
  /** Planned stops that actually mapped onto a serving lane. */
  busStops: number;
  /** Buses currently holding a kerb with their doors open. */
  dwellingBuses: number;
  /** Honeypot taxis in the fleet. */
  taxis: number;
  /** A fare is waiting at a kerb (marker up, cab en route or loading). */
  hailActive: boolean;
  /** Passenger figures visible this frame (queues + boarders + alighters). */
  passengers: number;
}

export interface TrafficSystem {
  readonly group: THREE.Group;
  update(ctx: FrameContext): void;
  diagnostics(): TrafficDiagnostics;
  /**
   * Deterministically re-seats the fleet around the signalised junction nearest
   * (x, z): two queued at each stop bar, the rest rolling in. Returns the node
   * position so the caller can frame it. Backs `setState('traffic-demo')`.
   */
  stageDemo(x: number, z: number): { x: number; z: number };
  /**
   * Live hail: plants the fare marker at the street kerb nearest (x, z) and
   * sends the closest taxi to it (greedy routing, no rng consumed). Returns the
   * marker's kerb point. Throws if the fleet has no taxi.
   */
  hailTaxi(x: number, z: number): { x: number; z: number };
  /**
   * Deterministically re-seats the nearest taxi 15 m upstream of the hail point
   * and rolls it in — the capture-friendly version of `hailTaxi`. Returns the
   * marker point plus the lane's travel direction there, so the caller can
   * stand a camera on the kerb and frame the approaching cab. Backs
   * `setState('taxi-hail')`.
   */
  stageTaxiHail(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number };
  /**
   * Deterministically seats one microbus mid-dwell (doors open, queue half
   * boarded) at the served stop nearest (x, z), any second bus rolling in
   * behind. Returns the stop position plus the serving lane's travel direction,
   * so the caller can frame bus, queue and shelter from the pavement. Backs
   * `setState('bus-dwell')`.
   */
  stageBusDwell(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number };
  dispose(): void;
}

/** Centre-line offset of the nearest right-hand travel lane for a profile. */
function laneOffset(profile: RoadProfile): number {
  let x = -profile.rightOfWay / 2;
  let best = profile.carriageway / 4;
  let bestDistance = Infinity;
  for (const band of profile.bands) {
    const centre = x + band.width / 2;
    x += band.width;
    if (band.kind !== 'travel' || centre <= 0) continue;
    if (centre < bestDistance) {
      bestDistance = centre;
      best = centre;
    }
  }
  return best;
}

function createToonRamp(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createTrafficSystem(options: TrafficSystemOptions): TrafficSystem {
  const { roads, ground } = options;
  const rng = createSeededRandom(options.seed + TRAFFIC_STREAM_OFFSET);
  const catalog = buildVehicleCatalog();
  const riderVariants = buildRiderVariants();
  const crosswalks = roads.crosswalks();

  // -------------------------------------------------------------------------
  // Lane graph, derived from the public network only.
  //
  // Street edges span the whole lattice line and pass THROUGH their junction
  // nodes, so lanes are the arcs between consecutive nodes on each edge: every
  // node that lists the edge in `approaches` is projected onto it, the t values
  // sorted, and each adjacent pair becomes one directed lane per direction.
  // -------------------------------------------------------------------------

  const nodesOnEdge = new Map<number, { node: number; t: number }[]>();
  for (const node of roads.nodes) {
    for (const edgeId of node.approaches) {
      const edge = roads.edges[edgeId];
      const ax = edge.points[0];
      const az = edge.points[1];
      const bx = edge.points[2];
      const bz = edge.points[3];
      const lenSq = (bx - ax) * (bx - ax) + (bz - az) * (bz - az);
      if (lenSq < 1e-6) continue;
      const t = ((node.x - ax) * (bx - ax) + (node.z - az) * (bz - az)) / lenSq;
      let list = nodesOnEdge.get(edgeId);
      if (!list) nodesOnEdge.set(edgeId, (list = []));
      list.push({ node: node.id, t: Math.min(1, Math.max(0, t)) });
    }
  }

  // Stop-bar geometry per (node, edge) approach: prefer the surveyed crosswalk
  // band (bar sits 1.20 behind its far edge), fall back to the leg trim.
  const crosswalkByApproach = new Map<string, number>();
  crosswalks.forEach((cw: Crosswalk, index) => {
    crosswalkByApproach.set(`${cw.node}|${cw.edge}`, index);
  });
  const legByApproach = new Map<string, IntersectionLeg>();
  for (const junction of roads.intersections()) {
    for (const leg of junction.legs) legByApproach.set(`${junction.node}|${leg.edge}`, leg);
  }

  function clearance(nodeId: number, edgeId: number): number {
    const node = roads.nodes[nodeId];
    const cwIndex = crosswalkByApproach.get(`${nodeId}|${edgeId}`);
    if (cwIndex !== undefined) {
      const cw = crosswalks[cwIndex];
      const dist = Math.hypot(cw.centre.x - node.x, cw.centre.z - node.z);
      return dist + cw.depth / 2 + 1.2 + 0.4;
    }
    const leg = legByApproach.get(`${nodeId}|${edgeId}`);
    if (leg) return leg.trim + 1.0;
    // Mitred 2-leg joints have no deck at all.
    return 1.5;
  }

  const lanes: Lane[] = [];
  const lanesFromNode = new Map<number, number[]>();
  const point = { x: 0, z: 0 } as Vec2;

  for (const [edgeId, list] of nodesOnEdge) {
    const edge = roads.edges[edgeId];
    // Driveable classes only — `lane` and `path` are service and pedestrian.
    // `arterial` belongs here: `laneOffset` already picks the innermost travel
    // band on the +lateral side, which on a divided road is the lane hard against
    // the median (2.70), so boulevard traffic runs one lane in from the kerb.
    if (edge.profile !== 'street' && edge.profile !== 'highway' && edge.profile !== 'arterial') {
      continue;
    }
    const profile = roads.profile(edge.profile);
    const offset = laneOffset(profile);
    list.sort((a, b) => a.t - b.t);
    // Collapse duplicate projections (a node lists an edge exactly once, but be safe).
    const unique = list.filter((item, i) => i === 0 || item.t - list[i - 1].t > 1e-4);

    for (let i = 1; i < unique.length; i += 1) {
      const a = unique[i - 1];
      const b = unique[i];
      const span = (b.t - a.t) * edge.length;
      if (span < 6) continue; // Too short to drive plausibly (paired lane skipped too).
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        const sign = to.t > from.t ? 1 : -1;
        const tangent = roads.sample(edgeId, 0.5, point);
        const dirX = tangent.tangentX * sign;
        const dirZ = tangent.tangentZ * sign;
        // `offsetPoint` adds `(tangentZ, -tangentX) * lateral` = up x tangent, which
        // is the LEFT of the t-increasing direction (check: eastbound tangent (1,0)
        // offsets to -z = north). Right-hand traffic therefore needs a NEGATIVE
        // lateral when travelling with t, positive against it: a northbound car
        // (dir (0,-1)) lands east of the centre line, as it should.
        const endNode = roads.nodes[to.node];
        lanes.push({
          index: lanes.length,
          edge: edgeId,
          from: from.node,
          to: to.node,
          t0: from.t,
          t1: to.t,
          length: span,
          lateral: -offset * sign,
          dirX,
          dirZ,
          profile: edge.profile,
          speedLimit: profile.speedLimit,
          control: endNode.control,
          axis: Math.abs(dirX) >= Math.abs(dirZ) ? 0 : 1,
          signalOffset: endNode.signalOffset,
          endClear: clearance(to.node, edgeId),
          startClear: clearance(from.node, edgeId),
          crosswalk: crosswalkByApproach.get(`${to.node}|${edgeId}`) ?? -1,
          next: [],
          reverse: -1,
          stops: [],
        });
        const bucket = lanesFromNode.get(from.node);
        if (bucket) bucket.push(lanes.length - 1);
        else lanesFromNode.set(from.node, [lanes.length - 1]);
      }
    }
  }

  // Reverse pairs were pushed adjacently; wire them and the turn candidates.
  for (let i = 0; i + 1 < lanes.length; i += 2) {
    (lanes[i] as { reverse: number }).reverse = i + 1;
    (lanes[i + 1] as { reverse: number }).reverse = i;
  }
  for (const lane of lanes) {
    const outgoing = (lanesFromNode.get(lane.to) ?? []).filter((idx) => idx !== lane.reverse);
    (lane as { next: readonly number[] }).next = outgoing.length > 0 ? outgoing : [lane.reverse];
  }

  // -------------------------------------------------------------------------
  // Transit plan: map each planned bus stop onto the ONE lane serving its kerb.
  //
  // Side convention (see the lateral note above): a stop with `side = -1` sits
  // on the right kerb of the t-INCREASING direction, so the t-increasing lane
  // serves it; `side = +1` is served by the t-decreasing lane. A stop whose kerb
  // fell inside a junction deck stays unmapped — its furniture still stands
  // (RoadSigns builds from the same plan) but no bus calls there.
  // -------------------------------------------------------------------------

  const busStopPlan = planBusStops(roads);
  /** Stop id -> serving lane + arc position. Unmapped ids are request stops. */
  const stopLane = new Map<number, { lane: number; s: number }>();
  for (const lane of lanes) {
    if (lane.profile !== 'street') continue;
    const served = lane.t1 > lane.t0 ? -1 : 1;
    const list: LaneStop[] = [];
    for (const stop of busStopPlan) {
      if (stop.edge !== lane.edge || stop.side !== served) continue;
      const u = (stop.t - lane.t0) / (lane.t1 - lane.t0);
      if (u <= 0 || u >= 1) continue;
      const s = u * lane.length;
      // Clear of the deck blend on entry and the stop bar at the far end.
      if (s < lane.startClear + 4 || s > lane.length - lane.endClear - 5) continue;
      list.push({ s, stop: stop.id });
      stopLane.set(stop.id, { lane: lane.index, s });
    }
    list.sort((a, b) => a.s - b.s);
    (lane as { stops: readonly LaneStop[] }).stops = list;
  }

  // -------------------------------------------------------------------------
  // Rendering: one BatchedMesh for the whole fleet.
  // -------------------------------------------------------------------------

  // 8 cars spread over the whole road network meant the street in front of you
  // was almost always empty — the fleet only ever read as "alive" in the staged
  // demo. Both numbers are up; the batch is one draw call either way, so the
  // only cost is triangles (~5.7k per car, outline included).
  const fleetSize = options.fleet ?? (options.mobile ? 16 : 28);
  let vertexBudget = 0;
  let indexBudget = 0;
  for (const model of catalog) {
    vertexBudget += model.body.getAttribute('position').count;
    vertexBudget += model.wheel.getAttribute('position').count;
    vertexBudget += model.eyes.getAttribute('position').count;
    indexBudget += model.body.getIndex()!.count;
    indexBudget += model.wheel.getIndex()!.count;
    indexBudget += model.eyes.getIndex()!.count;
  }
  for (const variant of riderVariants) {
    vertexBudget += variant.geometry.getAttribute('position').count;
    indexBudget += variant.geometry.getIndex()!.count;
  }
  let maxSeats = 0;
  for (const model of catalog) maxSeats = Math.max(maxSeats, model.seats.length);
  // Body + eyes + up to four wheels + a rider per seat, each.
  const maxInstances = fleetSize * (6 + maxSeats);
  const ramp = createToonRamp();
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: ramp, fog: true });
  const batched = new THREE.BatchedMesh(maxInstances, vertexBudget, indexBudget, material);
  batched.name = 'traffic-fleet';
  batched.castShadow = true;
  batched.receiveShadow = false;

  const geometryIds = catalog.map((model) => ({
    body: batched.addGeometry(model.body),
    wheel: batched.addGeometry(model.wheel),
    // The eyes ride in the same batch as the body — a second geometry, not a
    // second mesh — so the blink costs instances, never draw calls.
    eyes: batched.addGeometry(model.eyes),
    triangles:
      (model.body.getIndex()!.count +
        model.eyes.getIndex()!.count +
        model.wheel.getIndex()!.count * model.wheelSlots.length) /
      3,
  }));
  const riderGeometryIds = riderVariants.map((variant) => ({
    geometry: batched.addGeometry(variant.geometry),
    triangles: variant.geometry.getIndex()!.count / 3,
  }));

  // --- Ink -------------------------------------------------------------------
  // `WorldOutlines` cannot reach the fleet: it builds a plain `THREE.Mesh` around
  // a source geometry, and a BatchedMesh has no single geometry to borrow. So the
  // fleet carries its own hull, the same way `NpcDirector` and `CritterSystem` do
  // — a MIRROR BatchedMesh holding the same models with welded outline normals
  // baked in, drawn BackSide through the shared `OutlineMaterial`. One extra draw
  // call for the whole fleet; `pose()` writes each matrix to both meshes.
  //
  // The hulls are baked onto clones, not onto `model.body` / `model.wheel`: the
  // paint batch above has already copied those into its own buffers, and adding
  // the two extra attributes to the originals would widen its vertex layout for
  // data it never reads.
  const outlineEnabled = options.outline ?? true;
  const outlineMaterial = outlineEnabled ? createOutlineMaterial() : null;
  let outlineBatch: THREE.BatchedMesh | null = null;
  let outlineIds: readonly { body: number; wheel: number; eyes: number }[] = [];
  let riderOutlineIds: readonly { geometry: number }[] = [];
  if (outlineMaterial) {
    outlineBatch = new THREE.BatchedMesh(
      maxInstances,
      vertexBudget,
      indexBudget,
      outlineMaterial.material,
    );
    outlineBatch.name = 'traffic-fleet-outline';
    // A hull is pure silhouette: casting would fatten every car's shadow by the
    // line width, and it is unlit flat ink so there is nothing to receive.
    outlineBatch.castShadow = false;
    outlineBatch.receiveShadow = false;
    outlineIds = catalog.map((model) => {
      const body = model.body.clone();
      const wheel = model.wheel.clone();
      // The eyes left the body geometry when blinking split them out, so they
      // need their own hull or the fleet loses the ink ring around every eye —
      // exactly the line item 16 just put there.
      const eyes = model.eyes.clone();
      bakeOutlineNormals(body);
      bakeOutlineNormals(wheel);
      bakeOutlineNormals(eyes);
      return {
        body: outlineBatch!.addGeometry(body),
        wheel: outlineBatch!.addGeometry(wheel),
        eyes: outlineBatch!.addGeometry(eyes),
      };
    });
    // Riders need the same ink hull as the cars they ride in, or a fully
    // outlined vehicle carries a flat, line-less passenger — the one thing in
    // frame that reads as a different render pass from everything around it.
    riderOutlineIds = riderVariants.map((variant) => {
      const geometry = variant.geometry.clone();
      bakeOutlineNormals(geometry);
      return { geometry: outlineBatch!.addGeometry(geometry) };
    });
  }

  const group = new THREE.Group();
  group.name = 'traffic';
  group.add(batched);
  if (outlineBatch) group.add(outlineBatch);
  options.scene.add(group);

  // Hail marker: a floating honey-gold pip over the fare's kerb point. Unlit,
  // animation-free and usually invisible, so frozen captures hold it exactly.
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.26, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xffd866, toneMapped: false }),
  );
  marker.name = 'taxi-hail-marker';
  marker.visible = false;
  marker.castShadow = false;
  group.add(marker);

  // -------------------------------------------------------------------------
  // Fleet spawn: deterministic, spaced out, themed round-robin.
  // -------------------------------------------------------------------------

  const agents: Agent[] = [];
  const spawnable = lanes.filter((lane) => lane.length >= lane.startClear + lane.endClear + 10);

  /** The town has one live hail at a time — a chosen cab and a kerb point. */
  const hail = { active: false, agent: -1, lane: -1, s: 0, x: 0, z: 0, wait: 0 };
  const hailProbe = { x: 0, z: 0 } as Vec2;

  function pickNextLane(agent: Agent, laneIndex: number): number {
    const lane = lanes[laneIndex];
    // A hailed cab steers greedily toward its fare instead of rolling the dice.
    // This branch consumes NO rng, so runs that never hail — every default run —
    // keep the 9091 stream's draw order untouched.
    if (hail.active && agents[hail.agent] === agent) {
      let best = -1;
      let bestD = Infinity;
      for (const idx of lane.next) {
        if (idx === hail.lane) return idx;
        lanePoint(lanes[idx], lanes[idx].length / 2, hailProbe);
        const d = Math.hypot(hailProbe.x - hail.x, hailProbe.z - hail.z);
        if (d < bestD) {
          bestD = d;
          best = idx;
        }
      }
      if (best >= 0) return best;
    }
    const model = catalog[agent.model];
    let candidates = lane.next.filter(
      (idx) => model.highwayOk || lanes[idx].profile !== 'highway',
    );
    if (candidates.length === 0) candidates = [...lane.next];
    if (candidates.length === 0) return lane.reverse;
    // Weight straight-through above turns so boulevards read as through-traffic.
    const weights = candidates.map((idx) => {
      const dot = lane.dirX * lanes[idx].dirX + lane.dirZ * lanes[idx].dirZ;
      return 1 + 2 * Math.max(0, dot);
    });
    let total = 0;
    for (const w of weights) total += w;
    let roll = rng() * total;
    for (let i = 0; i < candidates.length; i += 1) {
      roll -= weights[i];
      if (roll <= 0) return candidates[i];
    }
    return candidates[candidates.length - 1];
  }

  for (let i = 0; i < fleetSize && spawnable.length > 0; i += 1) {
    const modelIndex = i % catalog.length;
    const model = catalog[modelIndex];
    const pool = spawnable.filter(
      (lane) => model.highwayOk || lane.profile !== 'highway',
    );
    let lane = pool[Math.floor(rng() * pool.length)];
    let s = 0;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      lane = pool[Math.floor(rng() * pool.length)];
      const usable = lane.length - lane.startClear - lane.endClear - 4;
      s = lane.startClear + 2 + rng() * Math.max(1, usable);
      const clash = agents.some(
        (other) => other.lane === lane.index && Math.abs(other.s - s) < 7,
      );
      if (!clash) break;
    }
    const ids = geometryIds[modelIndex];
    const inkIds = outlineBatch ? outlineIds[modelIndex] : null;
    // Seat the townsfolk: the driver always, extra seats by seeded coin flip,
    // rotating variants so a full cabin never seats identical twins.
    const riders: AgentRider[] = [];
    const firstVariant = Math.floor(rng() * riderVariants.length);
    model.seats.forEach((_, seatIndex) => {
      if (seatIndex > 0 && rng() >= PASSENGER_CHANCE) return;
      const variant = (firstVariant + riders.length) % riderVariants.length;
      riders.push({
        seat: seatIndex,
        variant,
        instance: batched.addInstance(riderGeometryIds[variant].geometry),
        outlineInstance: outlineBatch
          ? outlineBatch.addInstance(riderOutlineIds[variant].geometry)
          : -1,
      });
    });
    const agent: Agent = {
      model: modelIndex,
      lane: lane.index,
      prevLane: -1,
      nextLane: -1,
      s,
      v: 0,
      wheelAngle: 0,
      stopWait: 0,
      clearedStop: false,
      lockNode: -1,
      waitCause: 'none',
      stopCursor: -1,
      dwellWait: 0,
      dwellStop: -1,
      // Fleet slot, not `rng()`: the golden-ratio stride puts consecutive spawns
      // maximally far apart in the cycle, and two cars nose-to-tail at a light
      // blinking in unison is the one arrangement that reads as a bug.
      blinkPhase: blinkPhase(i),
      bodyInstance: batched.addInstance(ids.body),
      wheelInstances: model.wheelSlots.map(() => batched.addInstance(ids.wheel)),
      eyeInstance: batched.addInstance(ids.eyes),
      outlineBodyInstance: inkIds ? outlineBatch!.addInstance(inkIds.body) : -1,
      outlineWheelInstances: inkIds
        ? model.wheelSlots.map(() => outlineBatch!.addInstance(inkIds.wheel))
        : [],
      outlineEyeInstance: inkIds ? outlineBatch!.addInstance(inkIds.eyes) : -1,
      riders,
    };
    agent.nextLane = pickNextLane(agent, agent.lane);
    agents.push(agent);
  }

  const busAgents: number[] = [];
  const taxiAgents: number[] = [];
  agents.forEach((agent, i) => {
    if (catalog[agent.model].id === BUS_MODEL_ID) busAgents.push(i);
    if (catalog[agent.model].id === TAXI_MODEL_ID) taxiAgents.push(i);
  });

  // -------------------------------------------------------------------------
  // Passengers: jelly-bean figures queueing at every served stop, boarding the
  // bus that dwells there and hopping off it. ONE InstancedMesh (+1 draw call);
  // every pose is a pure function of sim state (dwellWait, bus positions), so a
  // frozen capture replays exactly — there is no per-passenger clock to drift.
  //
  // Candy tints only: nothing within reach of the hero cream/tan swatches the
  // NpcAppearance IP firewall reserves.
  // -------------------------------------------------------------------------

  const transitRng = createSeededRandom(options.seed + TRANSIT_STREAM_OFFSET);
  const PASSENGER_TINTS = [0xff6b8a, 0xffa94d, 0xffe066, 0x8ce99a, 0x74c0fc, 0xb197fc];

  interface Passenger {
    readonly stop: number;
    /** Queue position, 0 boards first. */
    readonly rank: number;
    readonly homeX: number;
    readonly homeZ: number;
  }
  const passengers: Passenger[] = [];
  const passengerBudget = options.mobile ? 10 : 26;
  for (const stop of busStopPlan) {
    if (!stopLane.has(stop.id)) continue; // request stop — no service, no queue
    if (passengers.length >= passengerBudget) break;
    const queue = 1 + Math.floor(transitRng() * 2.6); // 1..3 waiting
    const edge = roads.edges[stop.edge];
    const tx = (edge.points[2] - edge.points[0]) / edge.length;
    const tz = (edge.points[3] - edge.points[1]) / edge.length;
    // `offsetPoint` lateral is LEFT of t-increasing, so away-from-carriageway is:
    const ox = tz * stop.side;
    const oz = -tx * stop.side;
    for (let q = 0; q < queue && passengers.length < passengerBudget; q += 1) {
      passengers.push({
        stop: stop.id,
        rank: q,
        // Trailing back from the flag (the flag stands +2.3 along the kerb).
        homeX: stop.position.x + ox * 0.35 + tx * (1.0 - q * 0.62),
        homeZ: stop.position.z + oz * 0.35 + tz * (1.0 - q * 0.62),
      });
    }
  }

  // One extra reserved instance per bus: the alighter who hops off at each stop.
  const passengerCapacity = passengers.length + busAgents.length;
  const passengerGeometry = new THREE.CapsuleGeometry(0.17, 0.3, 3, 10);
  passengerGeometry.translate(0, 0.47, 0);
  const passengerMaterial = new THREE.MeshToonMaterial({ gradientMap: ramp, fog: true });
  const passengerMesh =
    passengerCapacity > 0
      ? new THREE.InstancedMesh(passengerGeometry, passengerMaterial, passengerCapacity)
      : null;
  const passengerTriangles = passengerGeometry.getIndex()!.count / 3;
  if (passengerMesh) {
    passengerMesh.name = 'transit-passengers';
    passengerMesh.castShadow = true;
    passengerMesh.receiveShadow = false;
    // Instances are town-wide; the geometry-local bounds would cull them wrongly.
    passengerMesh.frustumCulled = false;
    const tint = new THREE.Color();
    passengers.forEach((_, i) => {
      tint.setHex(PASSENGER_TINTS[Math.floor(transitRng() * PASSENGER_TINTS.length)]);
      passengerMesh.setColorAt(i, tint);
    });
    busAgents.forEach((_, i) => {
      tint.setHex(PASSENGER_TINTS[i % PASSENGER_TINTS.length]);
      passengerMesh.setColorAt(passengers.length + i, tint);
    });
    passengerMesh.instanceColor!.needsUpdate = true;
    group.add(passengerMesh);
  }
  let visiblePassengers = 0;

  // -------------------------------------------------------------------------
  // Law
  // -------------------------------------------------------------------------

  /** One entry per junction: which agent currently owns the box at a stop node. */
  const junctionLocks = new Map<number, number>();
  /** Per-sim-step crosswalk occupancy cache. */
  const crosswalkOccupied = new Map<number, boolean>();

  function isCrosswalkOccupied(index: number): boolean {
    const cached = crosswalkOccupied.get(index);
    if (cached !== undefined) return cached;
    const cw = crosswalks[index];
    const peds = options.pedestrians ? options.pedestrians() : [];
    let occupied = false;
    for (const ped of peds) {
      const dx = ped.x - cw.centre.x;
      const dz = ped.z - cw.centre.z;
      const along = dx * cw.tangent.x + dz * cw.tangent.z;
      const across = dx * -cw.tangent.z + dz * cw.tangent.x;
      if (
        Math.abs(along) <= cw.width / 2 + PED_ALONG_MARGIN &&
        Math.abs(across) <= cw.depth / 2 + PED_ACROSS_MARGIN
      ) {
        occupied = true;
        break;
      }
    }
    crosswalkOccupied.set(index, occupied);
    return occupied;
  }

  function cruiseSpeed(agent: Agent, lane: Lane): number {
    const model = catalog[agent.model];
    const base = lane.profile === 'highway' ? model.cruise * HIGHWAY_CRUISE_FACTOR : model.cruise;
    return Math.min(base, lane.speedLimit);
  }

  function releaseLock(agent: Agent, agentIndex: number): void {
    if (agent.lockNode < 0) return;
    if (junctionLocks.get(agent.lockNode) === agentIndex) junctionLocks.delete(agent.lockNode);
    agent.lockNode = -1;
  }

  function simulate(dt: number, elapsed: number): void {
    crosswalkOccupied.clear();

    for (let index = 0; index < agents.length; index += 1) {
      const agent = agents[index];
      const lane = lanes[agent.lane];
      const model = catalog[agent.model];
      const halfLength = model.halfLength;

      // Release a held junction lock once the tail is clear of the exit deck.
      if (agent.lockNode >= 0 && lane.from === agent.lockNode && agent.s > lane.startClear + halfLength) {
        releaseLock(agent, index);
      }

      let limit = Infinity;
      let cause: WaitCause = 'none';

      // Leader on the same lane.
      for (const other of agents) {
        if (other === agent || other.lane !== agent.lane || other.s <= agent.s) continue;
        const gap = FOLLOW_GAP + agent.v * FOLLOW_HEADWAY;
        const stopAt = other.s - catalog[other.model].halfLength - halfLength - gap;
        if (stopAt < limit) {
          limit = stopAt;
          cause = 'gap';
        }
      }

      // Junction law at the end of the lane, until the bar is committed.
      const barS = lane.length - lane.endClear - halfLength;
      if (agent.s <= barS + 0.6) {
        let mustStop = false;
        let stopCause: WaitCause = 'none';

        if (lane.control === 'signal') {
          const state = signalPhase(lane.axis, lane.signalOffset, elapsed);
          if (state === 'red') {
            mustStop = true;
          } else if (state === 'amber') {
            // Dilemma zone: stop only if a comfortable brake still lands on the bar.
            const distance = Math.max(0, barS - agent.s);
            mustStop = agent.v * agent.v <= 2 * COMFORT_BRAKE * distance;
          }
          if (mustStop) stopCause = 'signal';
          agent.clearedStop = false;
          agent.stopWait = 0;
        } else if (lane.control === 'stop') {
          if (!agent.clearedStop) {
            mustStop = true;
            stopCause = 'stop';
            if (agent.v < 0.05 && agent.s > barS - 1.2) {
              agent.stopWait += dt;
              if (agent.stopWait >= STOP_LINGER) {
                const owner = junctionLocks.get(lane.to);
                if (owner === undefined || owner === index) {
                  junctionLocks.set(lane.to, index);
                  agent.lockNode = lane.to;
                  agent.clearedStop = true;
                  mustStop = false;
                  stopCause = 'none';
                }
              }
            }
          }
        }

        // A pedestrian on the approach crosswalk reads as red, whatever the lens says.
        if (!mustStop && lane.crosswalk >= 0 && barS - agent.s < 26 && isCrosswalkOccupied(lane.crosswalk)) {
          mustStop = true;
          stopCause = 'ped';
        }

        if (mustStop && barS < limit) {
          limit = barS;
          cause = stopCause;
        }
      }

      // Transit: the microbus serves the kerb stops mapped onto this lane.
      if (busAgents.includes(index) && lane.stops.length > 0) {
        if (agent.stopCursor < 0) {
          // Resolve the next stop strictly ahead of the bumper, once per lane.
          let cursor = lane.stops.length;
          for (let i = 0; i < lane.stops.length; i += 1) {
            if (lane.stops[i].s > agent.s + 0.5) {
              cursor = i;
              break;
            }
          }
          agent.stopCursor = cursor;
        }
        if (agent.stopCursor < lane.stops.length) {
          const st = lane.stops[agent.stopCursor];
          if (st.s < limit) {
            limit = st.s;
            cause = 'dwell';
          }
          if (agent.v < 0.05 && st.s - agent.s < 0.8) {
            agent.dwellStop = st.stop;
            agent.dwellWait += dt;
            if (agent.dwellWait >= BUS_DWELL) {
              agent.stopCursor += 1;
              agent.dwellWait = 0;
              agent.dwellStop = -1;
            }
          }
        }
      }

      // The hailed taxi pulls over at the fare's kerb point and waits.
      if (hail.active && index === hail.agent && agent.lane === hail.lane && agent.s < hail.s + 1) {
        if (hail.s < limit) {
          limit = hail.s;
          cause = 'hail';
        }
        if (agent.v < 0.05 && hail.s - agent.s < 0.9) {
          hail.wait += dt;
          if (hail.wait >= TAXI_WAIT) {
            hail.active = false;
            hail.agent = -1;
            marker.visible = false;
          }
        }
      }

      // Braking envelope toward the nearest constraint; cruise otherwise.
      let target = cruiseSpeed(agent, lane);
      if (limit < Infinity) {
        const distance = limit - agent.s;
        target = distance <= 0.05 ? 0 : Math.min(target, Math.sqrt(2 * BRAKE * distance * 0.85));
      }
      // Slow for the corner when the chosen exit actually turns.
      if (agent.nextLane >= 0 && agent.s > lane.length - lane.endClear - 6) {
        const next = lanes[agent.nextLane];
        const dot = lane.dirX * next.dirX + lane.dirZ * next.dirZ;
        if (dot < 0.85) target = Math.min(target, TURN_SPEED);
      }

      if (target > agent.v) agent.v = Math.min(target, agent.v + ACCEL * dt);
      else agent.v = Math.max(target, Math.max(0, agent.v - BRAKE * dt));

      agent.waitCause = agent.v < 0.15 && cause !== 'none' ? cause : 'none';

      agent.s += agent.v * dt;
      agent.wheelAngle += (agent.v * dt) / model.wheelRadius;
      if (agent.wheelAngle > Math.PI * 2000) agent.wheelAngle -= Math.PI * 2000;

      // Lane hand-off.
      if (agent.s >= lane.length) {
        agent.s -= lane.length;
        agent.prevLane = agent.lane;
        agent.lane = agent.nextLane >= 0 ? agent.nextLane : lane.reverse;
        agent.nextLane = pickNextLane(agent, agent.lane);
        agent.clearedStop = false;
        agent.stopWait = 0;
        agent.stopCursor = -1;
        agent.dwellWait = 0;
        agent.dwellStop = -1;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pose: sample lane geometry (Hermite-blended across junction decks) and
  // write body + wheel matrices. Runs every frame, including frozen captures.
  // -------------------------------------------------------------------------

  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const scale = new THREE.Vector3(1, 1, 1);
  const matrix = new THREE.Matrix4();
  const wheelLocal = new THREE.Matrix4();
  const wheelSpin = new THREE.Matrix4();
  const wheelMatrix = new THREE.Matrix4();
  const eyeLid = new THREE.Matrix4();
  const eyeMatrix = new THREE.Matrix4();
  const passengerScale = new THREE.Vector3(1, 1, 1);
  const IDENTITY_QUAT = new THREE.Quaternion();

  /** Last posed body transforms, consumed by the passenger pass below. */
  const posedX = new Float32Array(agents.length);
  const posedZ = new Float32Array(agents.length);
  const posedHX = new Float32Array(agents.length);
  const posedHZ = new Float32Array(agents.length);
  const riderLocal = new THREE.Matrix4();
  const riderMatrix = new THREE.Matrix4();
  const riderPosition = new THREE.Vector3();
  const riderScale = new THREE.Vector3();
  const identityQuat = new THREE.Quaternion();

  /**
   * Integrated on `delta`, and only while the sim is running: reduced motion and
   * the screenshot pause both freeze it, so a capture holds whatever lid the
   * fleet was wearing instead of flaking between runs (see `blink.ts`).
   */
  let blinkClock = 0;

  function lanePoint(lane: Lane, s: number, out: Vec2): void {
    const t = lane.t0 + (lane.t1 - lane.t0) * (s / lane.length);
    roads.offsetPoint(lane.edge, t, lane.lateral, out);
  }

  const p0 = { x: 0, z: 0 } as Vec2;
  const p2 = { x: 0, z: 0 } as Vec2;

  /** Position + heading at arc s, blending across the deck near lane ends. */
  function samplePose(agent: Agent): { x: number; z: number; hx: number; hz: number } {
    const lane = lanes[agent.lane];
    const blendOut = Math.min(lane.startClear, lane.length * 0.33);

    if (agent.s < blendOut && agent.prevLane >= 0) {
      const prev = lanes[agent.prevLane];
      const blendIn = Math.min(prev.endClear, prev.length * 0.33);
      const total = blendIn + blendOut;
      const u = (blendIn + agent.s) / total;
      lanePoint(prev, prev.length - blendIn, p0);
      lanePoint(lane, blendOut, p2);
      return hermite(p0, prev.dirX, prev.dirZ, p2, lane.dirX, lane.dirZ, total, u);
    }

    const blendIn = Math.min(lane.endClear, lane.length * 0.33);
    if (agent.s > lane.length - blendIn && agent.nextLane >= 0) {
      const next = lanes[agent.nextLane];
      const nextBlendOut = Math.min(next.startClear, next.length * 0.33);
      const total = blendIn + nextBlendOut;
      const u = (agent.s - (lane.length - blendIn)) / total;
      lanePoint(lane, lane.length - blendIn, p0);
      lanePoint(next, nextBlendOut, p2);
      return hermite(p0, lane.dirX, lane.dirZ, p2, next.dirX, next.dirZ, total, u);
    }

    lanePoint(lane, agent.s, p0);
    return { x: p0.x, z: p0.z, hx: lane.dirX, hz: lane.dirZ };
  }

  function hermite(
    a: Vec2,
    tax: number,
    taz: number,
    b: Vec2,
    tbx: number,
    tbz: number,
    span: number,
    u: number,
  ): { x: number; z: number; hx: number; hz: number } {
    const uu = Math.min(1, Math.max(0, u));
    const u2 = uu * uu;
    const u3 = u2 * uu;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + uu;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const x = h00 * a.x + h10 * span * tax + h01 * b.x + h11 * span * tbx;
    const z = h00 * a.z + h10 * span * taz + h01 * b.z + h11 * span * tbz;
    // Derivative for the heading.
    const d00 = 6 * u2 - 6 * uu;
    const d10 = 3 * u2 - 4 * uu + 1;
    const d01 = -6 * u2 + 6 * uu;
    const d11 = 3 * u2 - 2 * uu;
    let hx = d00 * a.x + d10 * span * tax + d01 * b.x + d11 * span * tbx;
    let hz = d00 * a.z + d10 * span * taz + d01 * b.z + d11 * span * tbz;
    const mag = Math.hypot(hx, hz);
    if (mag < 1e-5) {
      hx = tbx;
      hz = tbz;
    } else {
      hx /= mag;
      hz /= mag;
    }
    return { x, z, hx, hz };
  }

  function pose(reducedMotion: boolean): void {
    for (let ai = 0; ai < agents.length; ai += 1) {
      const agent = agents[ai];
      const model = catalog[agent.model];
      const sampled = samplePose(agent);
      posedX[ai] = sampled.x;
      posedZ[ai] = sampled.z;
      posedHX[ai] = sampled.hx;
      posedHZ[ai] = sampled.hz;
      const bob =
        reducedMotion || agent.v < 0.3 ? 0 : 0.02 * Math.sin(agent.s * 2.2) * Math.min(1, agent.v);
      const y = ground(sampled.x, sampled.z) + 0.02 + bob;
      // Rigs face -Z: yaw that maps local -Z onto the heading.
      const yaw = Math.atan2(-sampled.hx, -sampled.hz);
      euler.set(0, yaw, 0);
      quaternion.setFromEuler(euler);
      position.set(sampled.x, y, sampled.z);
      matrix.compose(position, quaternion, scale);
      batched.setMatrixAt(agent.bodyInstance, matrix);
      if (outlineBatch) outlineBatch.setMatrixAt(agent.outlineBodyInstance, matrix);

      // Blink: body * anchor * squash. The anchor puts the eye row on the
      // bodywork and the squash is about the row's own centre, so the lid closes
      // downward onto the eye rather than sliding the eyes toward the bumper.
      // `LID_FLOOR` keeps a visible dark bar at full close — a car whose eyes
      // vanish for two frames reads as a texture pop, not as a blink.
      const lid = blinkLid(blinkClock, agent.blinkPhase);
      eyeLid.makeScale(1, LID_FLOOR + (1 - LID_FLOOR) * lid, 1);
      eyeMatrix.copy(matrix).multiply(model.eyeAnchor).multiply(eyeLid);
      batched.setMatrixAt(agent.eyeInstance, eyeMatrix);
      // The ink hull rides the same non-uniform scale. `OutlineMaterial` transforms
      // its normal with mat3(matrix), which is only exact under uniform scale, so a
      // shut eye's hull leans slightly — it thins the line top and bottom for the
      // ~0.1 s the eye is closed, which is the direction a squashed lid should thin
      // anyway. Not worth an inverse-transpose in the shared world shader.
      if (outlineBatch) outlineBatch.setMatrixAt(agent.outlineEyeInstance, eyeMatrix);

      // Forward is -Z, so rolling forward is a NEGATIVE rotation about local X.
      wheelSpin.makeRotationX(-agent.wheelAngle);
      model.wheelSlots.forEach((slot, i) => {
        wheelLocal.makeTranslation(slot.x, slot.y - bob, slot.z);
        wheelMatrix.copy(matrix).multiply(wheelLocal).multiply(wheelSpin);
        batched.setMatrixAt(agent.wheelInstances[i], wheelMatrix);
        if (outlineBatch) outlineBatch.setMatrixAt(agent.outlineWheelInstances[i], wheelMatrix);
      });

      // Riders inherit the body matrix (so they bob with it) plus a small
      // per-seat bounce, phase-offset by seat so a full bus jiggles unevenly.
      for (const rider of agent.riders) {
        const seat = model.seats[rider.seat];
        const bounce =
          reducedMotion || agent.v < 0.3
            ? 0
            : 0.02 * Math.sin(agent.s * 2.6 + rider.seat * 1.9) * Math.min(1, agent.v);
        riderPosition.set(seat.x, seat.y + bounce, seat.z);
        riderScale.setScalar(seat.scale);
        riderLocal.compose(riderPosition, identityQuat, riderScale);
        riderMatrix.copy(matrix).multiply(riderLocal);
        batched.setMatrixAt(rider.instance, riderMatrix);
        if (outlineBatch) outlineBatch.setMatrixAt(rider.outlineInstance, riderMatrix);
      }
    }

    // ---- Passenger pass -----------------------------------------------------
    // Purely derived from the bus poses just written: queue figures slide to the
    // kerb-side door and shrink aboard as `dwellWait` advances; each dwelling bus
    // also drops one alighter who toddles onto the pavement. Hidden figures are
    // zero-scale instances, so the count and draw calls never change.
    if (passengerMesh) {
      let shown = 0;
      const smooth = (u: number): number => {
        const c = Math.min(1, Math.max(0, u));
        return c * c * (3 - 2 * c);
      };
      for (let i = 0; i < passengers.length; i += 1) {
        const p = passengers[i];
        const mapped = stopLane.get(p.stop)!;
        let boarding = -1;
        let suppressed = false;
        for (const bi of busAgents) {
          const bus = agents[bi];
          if (bus.dwellStop === p.stop) boarding = bi;
          else if (bus.lane === mapped.lane && bus.s > mapped.s && bus.s < mapped.s + 18) {
            // The bus just pulled away with this queue aboard; the queue
            // "respawns" once it is well down the street.
            suppressed = true;
          }
        }
        let px = p.homeX;
        let pz = p.homeZ;
        let size = suppressed ? 0 : 1;
        if (boarding >= 0) {
          const progress = agents[boarding].dwellWait / BUS_DWELL;
          const eased = smooth((progress - 0.12 - p.rank * 0.18) / 0.4);
          // Door on the kerb side: right of heading is (-hz, hx).
          const doorX = posedX[boarding] - posedHZ[boarding] * 1.15;
          const doorZ = posedZ[boarding] + posedHX[boarding] * 1.15;
          px += (doorX - px) * eased;
          pz += (doorZ - pz) * eased;
          size = eased >= 1 ? 0 : 1 - 0.9 * eased;
        }
        if (size > 0.01) shown += 1;
        passengerScale.setScalar(Math.max(size, 1e-3));
        position.set(px, ground(px, pz) + 0.02, pz);
        matrix.compose(position, IDENTITY_QUAT, passengerScale);
        passengerMesh.setMatrixAt(i, matrix);
      }
      for (let b = 0; b < busAgents.length; b += 1) {
        const bus = agents[busAgents[b]];
        let px = 0;
        let pz = 0;
        let size = 0;
        if (bus.dwellStop >= 0) {
          const progress = bus.dwellWait / BUS_DWELL;
          const walk = smooth((progress - 0.05) / 0.55);
          const rx = -posedHZ[busAgents[b]];
          const rz = posedHX[busAgents[b]];
          px = posedX[busAgents[b]] + rx * (1.0 + 1.6 * walk);
          pz = posedZ[busAgents[b]] + rz * (1.0 + 1.6 * walk);
          size =
            progress < 0.1 ? progress / 0.1 : progress > 0.85 ? Math.max(0, (1 - progress) / 0.15) : 1;
        }
        if (size > 0.01) shown += 1;
        passengerScale.setScalar(Math.max(size, 1e-3));
        position.set(px, ground(px, pz) + 0.02, pz);
        matrix.compose(position, IDENTITY_QUAT, passengerScale);
        passengerMesh.setMatrixAt(passengers.length + b, matrix);
      }
      passengerMesh.instanceMatrix.needsUpdate = true;
      visiblePassengers = shown;
    }
  }

  // Initial pose so the fleet is placed before the first simulated frame.
  pose(true);

  /**
   * Nearest street-lane point to (x, z), sampled along each lane so bowed
   * lattice lines are handled. Each direction's lane hugs its own right kerb,
   * so the nearest lane point IS the lane serving the kerb the caller stands on.
   */
  function kerbPoint(x: number, z: number): { lane: number; s: number; x: number; z: number } {
    let bestLane = -1;
    let bestS = 0;
    let bestX = 0;
    let bestZ = 0;
    let bestD = Infinity;
    for (const lane of lanes) {
      if (lane.profile !== 'street') continue;
      const sMin = lane.startClear + 3;
      const sMax = lane.length - lane.endClear - 4;
      if (sMax <= sMin) continue;
      for (let k = 0; k <= 12; k += 1) {
        const s = sMin + ((sMax - sMin) * k) / 12;
        lanePoint(lane, s, hailProbe);
        const d = Math.hypot(hailProbe.x - x, hailProbe.z - z);
        if (d < bestD) {
          bestD = d;
          bestLane = lane.index;
          bestS = s;
          bestX = hailProbe.x;
          bestZ = hailProbe.z;
        }
      }
    }
    if (bestLane < 0) throw new Error('traffic: the network has no street lane to hail on');
    return { lane: bestLane, s: bestS, x: bestX, z: bestZ };
  }

  /** Shared by `hailTaxi` and `stageTaxiHail`: plant the marker, pick the cab. */
  function placeHail(x: number, z: number): { x: number; z: number } {
    if (taxiAgents.length === 0) throw new Error('traffic: the fleet has no taxi');
    const target = kerbPoint(x, z);
    hail.active = true;
    hail.lane = target.lane;
    hail.s = target.s;
    hail.x = target.x;
    hail.z = target.z;
    hail.wait = 0;
    let best = taxiAgents[0];
    let bestD = Infinity;
    for (const ti of taxiAgents) {
      const d = Math.hypot(posedX[ti] - target.x, posedZ[ti] - target.z);
      if (d < bestD) {
        bestD = d;
        best = ti;
      }
    }
    hail.agent = best;
    const lane = lanes[target.lane];
    // The fare stands on the kerb, right of the lane's travel direction.
    const mx = target.x - lane.dirZ * 1.3;
    const mz = target.z + lane.dirX * 1.3;
    marker.position.set(mx, ground(mx, mz) + 2.1, mz);
    marker.visible = true;
    return { x: mx, z: mz };
  }

  // -------------------------------------------------------------------------
  // Public surface
  // -------------------------------------------------------------------------

  let disposed = false;

  return {
    group,

    update(ctx: FrameContext): void {
      if (disposed) return;
      const reducedMotion = ctx.reducedMotion ?? false;
      const delta = ctx.paused ? 0 : ctx.delta;
      if (delta > 0 && !reducedMotion) {
        simulate(Math.min(delta, 0.1), ctx.elapsed);
        blinkClock += delta;
      }
      pose(reducedMotion);
      // The ink width is screen-space, so it depends on the live fov and the CSS
      // viewport height — refreshed here rather than frozen at construction so a
      // resize or an fov change keeps the fleet on the same line weight as the
      // world (`WorldOutlines.update` does the identical thing for its hulls).
      if (outlineMaterial) {
        const camera = ctx.camera as THREE.PerspectiveCamera;
        if (typeof camera.fov === 'number') {
          outlineMaterial.setPixelScale(
            pixelScaleFor(camera.fov, typeof window === 'undefined' ? 720 : window.innerHeight),
          );
        }
      }
    },

    diagnostics(): TrafficDiagnostics {
      let moving = 0;
      let waiting = 0;
      let atSignal = 0;
      let atStop = 0;
      let forPeds = 0;
      let dwelling = 0;
      let riders = 0;
      let triangles = 0;
      for (const agent of agents) {
        if (agent.v > 0.15) moving += 1;
        if (agent.waitCause !== 'none') waiting += 1;
        if (agent.waitCause === 'signal') atSignal += 1;
        if (agent.waitCause === 'stop') atStop += 1;
        if (agent.waitCause === 'ped') forPeds += 1;
        if (agent.dwellStop >= 0) dwelling += 1;
        riders += agent.riders.length;
        triangles += geometryIds[agent.model].triangles;
        for (const rider of agent.riders) triangles += riderGeometryIds[rider.variant].triangles;
      }
      const fleetTriangles = outlineBatch ? triangles * 2 : triangles;
      return {
        count: agents.length,
        moving,
        waiting,
        waitingAtSignal: atSignal,
        waitingAtStop: atStop,
        yieldingToPedestrians: forPeds,
        riders,
        drawCalls: (outlineBatch ? 2 : 1) + (passengerMesh ? 1 : 0) + (marker.visible ? 1 : 0),
        triangles: Math.round(fleetTriangles + passengerTriangles * visiblePassengers),
        outlined: outlineBatch !== null,
        busStops: stopLane.size,
        dwellingBuses: dwelling,
        taxis: taxiAgents.length,
        hailActive: hail.active,
        passengers: visiblePassengers,
      };
    },

    stageDemo(x: number, z: number): { x: number; z: number } {
      let best: number | null = null;
      let bestDistance = Infinity;
      for (const node of roads.nodes) {
        if (node.control !== 'signal') continue;
        const d = Math.hypot(node.x - x, node.z - z);
        if (d < bestDistance) {
          bestDistance = d;
          best = node.id;
        }
      }
      if (best === null) throw new Error('traffic stageDemo: the network has no signalised node');
      const node = roads.nodes[best];

      // Approach lanes into the junction, in a stable angular order.
      const approaches = lanes
        .filter((lane) => lane.to === best && lane.length > lane.endClear + 8)
        .sort((a, b) => Math.atan2(a.dirZ, a.dirX) - Math.atan2(b.dirZ, b.dirX));
      if (approaches.length === 0) {
        throw new Error('traffic stageDemo: no approach lanes reach the signalised node');
      }

      junctionLocks.clear();
      hail.active = false;
      hail.agent = -1;
      marker.visible = false;
      // Queue two per approach at the bar, then stream the rest in behind.
      agents.forEach((agent, i) => {
        const lane = approaches[i % approaches.length];
        const rank = Math.floor(i / approaches.length);
        const model = catalog[agent.model];
        const barS = lane.length - lane.endClear - model.halfLength;
        agent.lane = lane.index;
        agent.prevLane = -1;
        agent.s = Math.max(1, barS - rank * (model.halfLength * 2 + 2.4) - (rank > 1 ? rank * 2 : 0));
        agent.v = rank < 2 ? 0 : 2.5;
        agent.stopWait = 0;
        agent.clearedStop = false;
        agent.lockNode = -1;
        agent.waitCause = 'none';
        agent.stopCursor = -1;
        agent.dwellWait = 0;
        agent.dwellStop = -1;
        agent.nextLane = pickNextLane(agent, agent.lane);
      });
      pose(true);
      return { x: node.x, z: node.z };
    },

    hailTaxi(x: number, z: number): { x: number; z: number } {
      return placeHail(x, z);
    },

    stageTaxiHail(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number } {
      const spot = placeHail(x, z);
      // Re-seat the chosen cab a short approach upstream of the fare, rolling in.
      const agent = agents[hail.agent];
      releaseLock(agent, hail.agent);
      agent.lane = hail.lane;
      agent.prevLane = -1;
      agent.s = Math.max(1, hail.s - 15);
      agent.v = 4;
      agent.stopWait = 0;
      agent.clearedStop = false;
      agent.waitCause = 'none';
      agent.stopCursor = -1;
      agent.dwellWait = 0;
      agent.dwellStop = -1;
      agent.nextLane = pickNextLane(agent, agent.lane);
      pose(true);
      const hailLane = lanes[hail.lane];
      return { ...spot, dirX: hailLane.dirX, dirZ: hailLane.dirZ };
    },

    stageBusDwell(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number } {
      if (busAgents.length === 0) throw new Error('traffic: the fleet has no microbus');
      let chosen: BusStop | null = null;
      let chosenD = Infinity;
      for (const stop of busStopPlan) {
        if (!stopLane.has(stop.id)) continue;
        const d = Math.hypot(stop.position.x - x, stop.position.z - z);
        if (d < chosenD) {
          chosenD = d;
          chosen = stop;
        }
      }
      if (!chosen) throw new Error('traffic stageBusDwell: no bus stop is mapped to a lane');
      const stop = chosen;
      const mapped = stopLane.get(stop.id)!;
      const lane = lanes[mapped.lane];
      busAgents.forEach((bi, rank) => {
        const bus = agents[bi];
        releaseLock(bus, bi);
        bus.lane = mapped.lane;
        bus.prevLane = -1;
        // Lead bus parked mid-dwell (queue half boarded, alighter on the kerb —
        // the richest single frame); any second bus rolls in well behind.
        bus.s = rank === 0 ? mapped.s : Math.max(1, mapped.s - 18 * rank);
        bus.v = rank === 0 ? 0 : 3;
        bus.stopWait = 0;
        bus.clearedStop = false;
        bus.waitCause = 'none';
        bus.stopCursor = rank === 0 ? lane.stops.findIndex((st) => st.stop === stop.id) : -1;
        bus.dwellWait = rank === 0 ? BUS_DWELL * 0.4 : 0;
        bus.dwellStop = rank === 0 ? stop.id : -1;
        bus.nextLane = pickNextLane(bus, bus.lane);
      });
      pose(true);
      return { x: stop.position.x, z: stop.position.z, dirX: lane.dirX, dirZ: lane.dirZ };
    },

    dispose(): void {
      disposed = true;
      options.scene.remove(group);
      batched.dispose();
      outlineBatch?.dispose();
      outlineMaterial?.dispose();
      material.dispose();
      ramp.dispose();
      passengerMesh?.dispose();
      passengerGeometry.dispose();
      passengerMaterial.dispose();
      marker.geometry.dispose();
      (marker.material as THREE.Material).dispose();
      for (const model of catalog) {
        model.body.dispose();
        model.wheel.dispose();
        model.eyes.dispose();
      }
      for (const variant of riderVariants) variant.geometry.dispose();
    },
  };
}
