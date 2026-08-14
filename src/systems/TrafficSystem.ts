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

/** Own RNG stream: farm +7717, city +3301, npcs +13513, traffic +9091. */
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
}

type WaitCause = 'none' | 'signal' | 'stop' | 'ped' | 'gap';

interface AgentRider {
  /** Index into the model's `seats`. */
  readonly seat: number;
  /** Index into the rider variant pool (for diagnostics/triangle accounting). */
  readonly variant: number;
  readonly instance: number;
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
  }

  const group = new THREE.Group();
  group.name = 'traffic';
  group.add(batched);
  if (outlineBatch) group.add(outlineBatch);
  options.scene.add(group);

  // -------------------------------------------------------------------------
  // Fleet spawn: deterministic, spaced out, themed round-robin.
  // -------------------------------------------------------------------------

  const agents: Agent[] = [];
  const spawnable = lanes.filter((lane) => lane.length >= lane.startClear + lane.endClear + 10);

  function pickNextLane(agent: Agent, laneIndex: number): number {
    const lane = lanes[laneIndex];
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
    for (const agent of agents) {
      const model = catalog[agent.model];
      const sampled = samplePose(agent);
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
      }
    }
  }

  // Initial pose so the fleet is placed before the first simulated frame.
  pose(true);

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
      let riders = 0;
      let triangles = 0;
      for (const agent of agents) {
        if (agent.v > 0.15) moving += 1;
        if (agent.waitCause !== 'none') waiting += 1;
        if (agent.waitCause === 'signal') atSignal += 1;
        if (agent.waitCause === 'stop') atStop += 1;
        if (agent.waitCause === 'ped') forPeds += 1;
        riders += agent.riders.length;
        triangles += geometryIds[agent.model].triangles;
        for (const rider of agent.riders) triangles += riderGeometryIds[rider.variant].triangles;
      }
      return {
        count: agents.length,
        moving,
        waiting,
        waitingAtSignal: atSignal,
        waitingAtStop: atStop,
        yieldingToPedestrians: forPeds,
        riders,
        drawCalls: outlineBatch ? 2 : 1,
        triangles: Math.round(outlineBatch ? triangles * 2 : triangles),
        outlined: outlineBatch !== null,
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
        agent.nextLane = pickNextLane(agent, agent.lane);
      });
      pose(true);
      return { x: node.x, z: node.z };
    },

    dispose(): void {
      disposed = true;
      options.scene.remove(group);
      batched.dispose();
      outlineBatch?.dispose();
      outlineMaterial?.dispose();
      material.dispose();
      ramp.dispose();
      for (const model of catalog) {
        model.body.dispose();
        model.wheel.dispose();
        model.eyes.dispose();
      }
      for (const variant of riderVariants) variant.geometry.dispose();
    },
  };
}
