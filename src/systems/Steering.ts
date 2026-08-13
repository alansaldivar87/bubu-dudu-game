/**
 * Sidewalk path following and local avoidance.
 *
 * WORLD_STANDARDS §7.3 (NPC seam) + §2.3/§2.5 (through zone, crossings).
 *
 * The nav layer is NOT built here. `RoadNetwork.sidewalkGraph()` already ships a
 * CSR adjacency over the through-zone centre line, an LRU-cached A*, and a
 * signal-aware `crosswalkPenalty`. This file is the consumer: it turns that graph
 * into "walks on the sidewalk, stops at the kerb, crosses on the walk interval,
 * does not walk through the person in front of it".
 *
 * The one thing worth knowing about the graph: its node runs sit at
 * `throughZoneOffset(profile)` = 7.70 gu from a street centre line, and the city
 * building setback is 8.00 gu, so a townsperson following it is inside the
 * concrete band and outside every façade by construction. Nobody clips a wall
 * because nobody is ever asked to.
 */

import type { RoadNetwork, SidewalkGraph } from '../world/RoadNetwork';
import { pedestrianSafeAt } from '../world/RoadNetwork';
import type { Npc } from '../entities/Npc';
import { NPC_MOTOR } from '../physics/CharacterController';

export type Rng = () => number;
export interface Vec2 {
  x: number;
  z: number;
}

/** Arrival radius on a path node. Below one stride, or the walk stutters. */
const ARRIVE_RADIUS = 1.15;
/** Radians per second. A chibi pivots fast but not instantly. */
const TURN_RATE = 7.5;
/** How hard neighbours push each other apart, in m/s per metre of overlap. */
const SEPARATION_GAIN = 2.6;
/**
 * Locomotion substep, in seconds.
 *
 * The brain hands us its own tier interval (§7.3) — up to 2 s for a T3 agent. Two
 * things break if we integrate that in one go: acceleration over a 2 s step is not
 * the curve the player gets at 1/120 s, and a 0.9 gu position update is a teleport
 * rather than a walk. Slicing the step means an agent's trajectory has the same
 * SHAPE at every tier, so promoting it from T2 to T0 as the camera nears does not
 * change how it moves — it only changes how often it decides.
 */
const LOCOMOTION_DT = 1 / 30;
/** Backstop for a pathological delta (tab restored after a minute in the background). */
const MAX_LOCOMOTION_SUBSTEPS = 96;

// ---------------------------------------------------------------------------
// Nav
// ---------------------------------------------------------------------------

export interface SidewalkNav {
  readonly graph: SidewalkGraph;
  readonly nodeCount: number;
  nodePosition(node: number, out: Vec2): Vec2;
  nearestNode(x: number, z: number): number;
  /** Number of node ids written into `npc.path`. */
  route(from: number, to: number, out: Int32Array): number;
  /** A node roughly `radius` away from (x,z), chosen deterministically from `rng`. */
  wanderTarget(x: number, z: number, radius: number, rng: Rng): number;
  /** All nodes within `radius`, appended to `out`. Returns the count written. */
  nodesWithin(x: number, z: number, radius: number, out: number[]): number;
  /** Seconds an NPC must wait before stepping from `from` into `to`. 0 = go. */
  crossingDelay(from: number, to: number, elapsed: number): number;
  /** True when the step from `from` to `to` cuts a carriageway. */
  isCrossing(from: number, to: number): boolean;
  /**
   * May an NPC come to REST on this node? Walking through it is always fine.
   *
   * A quarter of the graph's nodes are not on a sidewalk: a run does not stop at
   * the kerb, it continues straight across the mouth of every intersecting
   * street, and those in-between nodes land on parking and travel bands. That is
   * correct — they are the crossing — but they are places to walk across, never
   * places to stand, and a destination that lands on one strands a townsperson in
   * live traffic.
   */
  isStandable(node: number): boolean;
  /**
   * `node` if it is standable, else the closest standable node by hop count.
   *
   * Breadth-first over the adjacency rather than by distance, because the node
   * one hop back along the run is the kerb the pedestrian just left, which is
   * exactly where they should have stopped. Returns `node` unchanged if the whole
   * connected run is unstandable (which no real run is).
   */
  nearestStandable(node: number): number;
}

export function createSidewalkNav(roads: RoadNetwork): SidewalkNav {
  const graph = roads.sidewalkGraph();
  const nodeCount = graph.nodes.length / 2;

  // CSR slot lookup, memoised: `path()` gives node ids, but `crosswalkPenalty()`
  // is indexed by adjacency slot, so every step needs the translation.
  const slotCache = new Map<number, number>();
  const slotOf = (from: number, to: number): number => {
    const key = from * nodeCount + to;
    const hit = slotCache.get(key);
    if (hit !== undefined) return hit;
    let slot = -1;
    for (let k = graph.offsets[from]; k < graph.offsets[from + 1]; k += 1) {
      if (graph.edges[k] === to) {
        slot = k;
        break;
      }
    }
    if (slotCache.size < 4096) slotCache.set(key, slot);
    return slot;
  };

  // Which road node controls a given crossing. Resolved lazily and cached: only
  // the handful of adjacency slots that actually cross a carriageway need it.
  const signalNodeCache = new Map<number, number>();
  const signalNodeFor = (slot: number, midX: number, midZ: number): number => {
    const hit = signalNodeCache.get(slot);
    if (hit !== undefined) return hit;
    let best = 0;
    let bestDistance = Infinity;
    for (const node of roads.nodes) {
      const distance = (node.x - midX) ** 2 + (node.z - midZ) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = node.id;
      }
    }
    signalNodeCache.set(slot, best);
    return best;
  };

  const nodePosition = (node: number, out: Vec2): Vec2 => {
    out.x = graph.nodes[node * 2];
    out.z = graph.nodes[node * 2 + 1];
    return out;
  };

  const isCrossing = (from: number, to: number): boolean => {
    const slot = slotOf(from, to);
    return slot >= 0 && graph.isCrossing(slot);
  };

  // Standability is a pure function of the road cross-section, so it is settled
  // once here rather than re-queried per arrival. One byte a node; at the current
  // 1584 nodes the whole table is smaller than a single path buffer.
  const standable = new Uint8Array(nodeCount);
  for (let i = 0; i < nodeCount; i += 1) {
    standable[i] = pedestrianSafeAt(graph.nodes[i * 2], graph.nodes[i * 2 + 1]) ? 1 : 0;
  }

  // Memoised BFS. Every unstandable node is at most two hops from a kerb (a
  // street's 10.80 carriageway is three 4.00 node steps), so this terminates
  // immediately in practice and the cache makes repeat lookups free.
  const standableCache = new Int32Array(nodeCount).fill(-1);
  const bfsQueue: number[] = [];
  const bfsSeen = new Int32Array(nodeCount).fill(-1);
  let bfsStamp = 0;

  const nearestStandable = (node: number): number => {
    if (node < 0 || node >= nodeCount || standable[node]) return node;
    const cached = standableCache[node];
    if (cached >= 0) return cached;

    bfsStamp += 1;
    bfsQueue.length = 0;
    bfsQueue.push(node);
    bfsSeen[node] = bfsStamp;
    for (let head = 0; head < bfsQueue.length; head += 1) {
      const current = bfsQueue[head];
      for (let k = graph.offsets[current]; k < graph.offsets[current + 1]; k += 1) {
        const next = graph.edges[k];
        if (bfsSeen[next] === bfsStamp) continue;
        bfsSeen[next] = bfsStamp;
        if (standable[next]) {
          standableCache[node] = next;
          return next;
        }
        bfsQueue.push(next);
      }
    }
    standableCache[node] = node;
    return node;
  };

  return {
    graph,
    nodeCount,
    nodePosition,
    nearestNode: (x, z) => graph.nearestNode(x, z),
    route: (from, to, out) => graph.path(from, to, out),
    isCrossing,
    isStandable: (node) => node >= 0 && node < nodeCount && standable[node] === 1,
    nearestStandable,
    crossingDelay(from, to, elapsed) {
      const slot = slotOf(from, to);
      if (slot < 0 || !graph.isCrossing(slot)) return 0;
      const midX = (graph.nodes[from * 2] + graph.nodes[to * 2]) * 0.5;
      const midZ = (graph.nodes[from * 2 + 1] + graph.nodes[to * 2 + 1]) * 0.5;
      const node = signalNodeFor(slot, midX, midZ);
      return graph.crosswalkPenalty(slot, roads.signalPhase(node, elapsed));
    },
    nodesWithin(x, z, radius, out) {
      const radiusSq = radius * radius;
      let written = 0;
      for (let i = 0; i < nodeCount; i += 1) {
        const dx = graph.nodes[i * 2] - x;
        const dz = graph.nodes[i * 2 + 1] - z;
        if (dx * dx + dz * dz <= radiusSq) {
          out.push(i);
          written += 1;
        }
      }
      return written;
    },
    wanderTarget(x, z, radius, rng) {
      // Sample an angle and a distance, then snap to the nearest node. Cheaper
      // and more evenly spread than filtering the whole node list every time.
      const angle = rng() * Math.PI * 2;
      const distance = radius * (0.45 + rng() * 0.55);
      const node = graph.nearestNode(
        x + Math.cos(angle) * distance,
        z + Math.sin(angle) * distance,
      );
      // A wander target is somewhere to ARRIVE, and arriving is a full stop —
      // so it is snapped off the carriageway here, at the single point every
      // caller shares, rather than in each of them.
      return nearestStandable(node);
    },
  };
}

// ---------------------------------------------------------------------------
// Path following
// ---------------------------------------------------------------------------

const scratchTarget: Vec2 = { x: 0, z: 0 };
const scratchNode: Vec2 = { x: 0, z: 0 };
const scratchPrev: Vec2 = { x: 0, z: 0 };

/**
 * Where on the sidewalk this NPC is actually heading.
 *
 * The path node sits on the through-zone CENTRE line. Walking exactly on it turns
 * a busy street into a single-file queue, so each NPC carries a fixed lateral
 * offset (`npc.lateral`, |offset| <= 1.15 so it stays inside the 2.60 through
 * zone) applied perpendicular to the segment it is currently walking.
 */
function resolveTarget(nav: SidewalkNav, npc: Npc, out: Vec2): void {
  const node = npc.path[npc.pathIndex];
  nav.nodePosition(node, scratchNode);
  out.x = scratchNode.x;
  out.z = scratchNode.z;
  if (npc.pathIndex === 0 || npc.crossing) return;

  nav.nodePosition(npc.path[npc.pathIndex - 1], scratchPrev);
  const dx = scratchNode.x - scratchPrev.x;
  const dz = scratchNode.z - scratchPrev.z;
  const length = Math.hypot(dx, dz);
  if (length < 1e-4) return;
  out.x += (-dz / length) * npc.lateral;
  out.z += (dx / length) * npc.lateral;
}

/**
 * The hold this pedestrian owes before committing to the road ahead of it.
 *
 * Scans forward over the run of nodes that are not safe to stand on -- the whole
 * width of the carriageway, gutter to gutter -- and returns the first real signal
 * delay found in it.
 *
 * Testing only the immediate edge was wrong for 83% of crossings (155 of 186).
 * A run of graph nodes does not stop at the kerb; it continues straight across
 * the mouth of the intersecting street at the same 4.00 spacing, so most edges
 * flagged `isCrossing` START in a travel lane. A red light on one of those
 * halted the pedestrian mid-carriageway -- the townsperson standing in the road
 * that this whole pass exists to remove.
 */
function crossingWaitAhead(npc: Npc, nav: SidewalkNav, elapsed: number): number {
  for (let i = npc.pathIndex; i < npc.pathLength; i += 1) {
    const wait = nav.crossingDelay(npc.path[i - 1], npc.path[i], elapsed);
    if (wait > 0) return wait;
    // Reached the far kerb without meeting a signal: nothing to wait for.
    if (nav.isStandable(npc.path[i])) return 0;
  }
  return 0;
}

export interface StepResult {
  /** False once the path is exhausted, so the director can pick a new goal. */
  readonly active: boolean;
  readonly waiting: boolean;
}

/** Move `current` toward `target` by at most `maxDelta`. Same law as `CharacterController`. */
function approach(current: number, target: number, maxDelta: number): number {
  const delta = target - current;
  if (delta > maxDelta) return current + maxDelta;
  if (delta < -maxDelta) return current - maxDelta;
  return target;
}

/**
 * Come to a stop on the motor's own decel curve.
 *
 * Assigning `speed = 0` is what made a townsperson stop like a paused video: the
 * legs are driven by `npc.speed`, so a hard zero snaps mid-stride. At 34 gu/s^2
 * from walking pace the whole stop costs ~5 cm of drift and two frames of easing
 * limbs — which is exactly what the player does.
 */
export function decelerate(npc: Npc, delta: number): void {
  if (delta <= 0) return;
  // Substepped for the same reason `stepAlongPath` is, and for one more: this is
  // also called with a whole T3 brain interval. Integrating 2 s at the entry
  // velocity would slide a standing agent several gu across the pavement.
  let remaining = Math.min(delta, LOCOMOTION_DT * MAX_LOCOMOTION_SUBSTEPS);
  while (remaining > 1e-5) {
    const dt = Math.min(remaining, LOCOMOTION_DT);
    remaining -= dt;
    const step = NPC_MOTOR.groundDecel * dt;
    npc.velocityX = approach(npc.velocityX, 0, step);
    npc.velocityZ = approach(npc.velocityZ, 0, step);
    npc.x += npc.velocityX * dt;
    npc.z += npc.velocityZ * dt;
    // Stopped is stopped; the remaining interval costs nothing.
    if (npc.velocityX === 0 && npc.velocityZ === 0) break;
  }
  npc.speed = Math.hypot(npc.velocityX, npc.velocityZ);
}

/** One locomotion substep: consume reached nodes, accelerate toward the next, integrate. */
function locomote(
  npc: Npc,
  nav: SidewalkNav,
  dt: number,
  elapsed: number,
  speedScale: number,
): StepResult {
  // Consume every node already inside the arrival radius before moving. This is
  // pure lookahead and costs no time, so a corner built from three close nodes is
  // taken as one arc instead of three stutters.
  let guard = 0;
  while (npc.hasPath && guard < 32) {
    guard += 1;
    resolveTarget(nav, npc, scratchTarget);
    const dx = scratchTarget.x - npc.x;
    const dz = scratchTarget.z - npc.z;
    if (dx * dx + dz * dz >= ARRIVE_RADIUS * ARRIVE_RADIUS) break;

    npc.pathIndex += 1;
    if (!npc.hasPath) break;
    const from = npc.path[npc.pathIndex - 1];
    const to = npc.path[npc.pathIndex];
    // "Crossing" is the whole committed stretch off the kerb, not just an edge
    // the graph flagged: it also suppresses the lateral offset (`resolveTarget`),
    // and drifting 1.15 gu sideways while in a traffic lane is exactly as wrong
    // there as on a painted zebra.
    npc.crossing = nav.isCrossing(from, to) || !nav.isStandable(to);
    if (!npc.crossing) continue;
    // A pedestrian commits at the kerb and does not stop again until the far
    // side. If `from` is already off the pavement we are mid-carriageway and
    // committed, so the signal is not consulted -- walking on is both what a
    // person does and the only option that does not end in a freeze.
    if (!nav.isStandable(from)) continue;
    const wait = crossingWaitAhead(npc, nav, elapsed);
    if (wait > 0) {
      npc.crossingWait = wait;
      decelerate(npc, dt);
      return { active: true, waiting: true };
    }
  }

  if (!npc.hasPath) {
    decelerate(npc, dt);
    return { active: false, waiting: false };
  }

  resolveTarget(nav, npc, scratchTarget);
  const dx = scratchTarget.x - npc.x;
  const dz = scratchTarget.z - npc.z;
  const distance = Math.hypot(dx, dz);
  const inverse = distance > 1e-4 ? 1 / distance : 0;
  const cruise = npc.spec.walkSpeed * speedScale;

  // Velocity chases the desired heading*speed instead of being assigned it, so a
  // townsperson leans into a turn and ramps up from a standstill exactly like the
  // player motor. Accel when there is somewhere to be, decel when there is not.
  const rate = cruise > 1e-4 ? NPC_MOTOR.groundAccel : NPC_MOTOR.groundDecel;
  const step = rate * dt;
  npc.velocityX = approach(npc.velocityX, dx * inverse * cruise, step);
  npc.velocityZ = approach(npc.velocityZ, dz * inverse * cruise, step);

  let travelX = npc.velocityX * dt;
  let travelZ = npc.velocityZ * dt;
  const travel = Math.hypot(travelX, travelZ);
  if (travel > distance && travel > 1e-6) {
    // Never step past the node being steered at, or the agent corkscrews around it.
    const clamp = distance / travel;
    travelX *= clamp;
    travelZ *= clamp;
  }
  npc.x += travelX;
  npc.z += travelZ;
  npc.speed = Math.hypot(npc.velocityX, npc.velocityZ);
  return { active: true, waiting: false };
}

/**
 * Advance one NPC along its path for `delta` seconds.
 *
 * `delta` is whatever the director hands over — a frame for a near agent, a whole
 * brain interval for a far one. Either way it is sliced into `LOCOMOTION_DT`
 * substeps, so the motion law is identical at every tier and matches the player's
 * accelerate/decelerate feel rather than snapping between 0 and full speed.
 */
export function stepAlongPath(
  npc: Npc,
  nav: SidewalkNav,
  delta: number,
  elapsed: number,
  speedScale = 1,
): StepResult {
  if (delta <= 0) return { active: npc.hasPath, waiting: npc.crossingWait > 0 };

  let remaining = delta;
  let substeps = 0;
  let result: StepResult = { active: npc.hasPath, waiting: npc.crossingWait > 0 };

  while (remaining > 1e-5 && substeps < MAX_LOCOMOTION_SUBSTEPS) {
    const dt = Math.min(remaining, LOCOMOTION_DT);
    remaining -= dt;
    substeps += 1;

    if (npc.crossingWait > 0) {
      npc.crossingWait -= dt;
      decelerate(npc, dt);
      result = { active: true, waiting: npc.crossingWait > 0 };
      continue;
    }
    result = locomote(npc, nav, dt, elapsed, speedScale);
    // Path exhausted: hand control back so the director can pick a new goal this
    // tick rather than burning the rest of the step standing still.
    if (!result.active) break;
  }

  return result;
}

/** Ease the visual heading toward the velocity. Modelled facing -Z, like the rigs. */
export function faceVelocity(npc: Npc, delta: number): void {
  if (npc.speed < 0.05) return;
  const desired = Math.atan2(-npc.velocityX, -npc.velocityZ);
  let difference = desired - npc.heading;
  while (difference > Math.PI) difference -= Math.PI * 2;
  while (difference < -Math.PI) difference += Math.PI * 2;
  const maximum = TURN_RATE * delta;
  npc.heading += Math.max(-maximum, Math.min(maximum, difference));
}

// ---------------------------------------------------------------------------
// Local avoidance
// ---------------------------------------------------------------------------

/**
 * Uniform-grid neighbour lookup over the live population.
 *
 * Rebuilt every simulation tick. 90 agents in 4 gu cells is a few hundred bytes
 * of churn and removes the O(n^2) that a naive separation pass would cost.
 */
export class AgentGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly cellSize: number;

  constructor(cellSize = 4) {
    this.cellSize = cellSize;
  }

  private key(x: number, z: number): number {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    // 16-bit fold; the world is 512 gu so the cell index fits comfortably.
    return ((cx & 0xffff) << 16) | (cz & 0xffff);
  }

  clear(): void {
    this.cells.clear();
  }

  insert(index: number, x: number, z: number): void {
    const key = this.key(x, z);
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(index);
    else this.cells.set(key, [index]);
  }

  forEachNear(x: number, z: number, visit: (index: number) => void): void {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oz = -1; oz <= 1; oz += 1) {
        const bucket = this.cells.get((((cx + ox) & 0xffff) << 16) | ((cz + oz) & 0xffff));
        if (!bucket) continue;
        for (const index of bucket) visit(index);
      }
    }
  }
}

/**
 * Push overlapping neighbours apart along the line between them.
 *
 * Deliberately NOT full RVO. Sidewalk pedestrians on a shared path graph mostly
 * need "do not stand inside each other"; anything cleverer costs frame time to
 * solve a problem the path graph has already mostly solved, and RVO's iterative
 * solve is a determinism liability the moment agent order changes.
 */
export function applySeparation(
  npcs: readonly Npc[],
  active: readonly number[],
  grid: AgentGrid,
  delta: number,
): void {
  grid.clear();
  for (const index of active) grid.insert(index, npcs[index].x, npcs[index].z);

  for (const index of active) {
    const self = npcs[index];
    let pushX = 0;
    let pushZ = 0;
    grid.forEachNear(self.x, self.z, (other) => {
      if (other === index) return;
      const peer = npcs[other];
      const dx = self.x - peer.x;
      const dz = self.z - peer.z;
      const minimum = self.spec.radius + peer.spec.radius;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq >= minimum * minimum || distanceSq < 1e-6) return;
      const distance = Math.sqrt(distanceSq);
      const overlap = (minimum - distance) / minimum;
      pushX += (dx / distance) * overlap;
      pushZ += (dz / distance) * overlap;
    });
    if (pushX === 0 && pushZ === 0) continue;
    const scale = SEPARATION_GAIN * delta;
    self.x += pushX * scale;
    self.z += pushZ * scale;
  }
}

/**
 * Keep a townsperson out of the player's personal space.
 *
 * One-directional on purpose: the player is never displaced by an NPC. A game
 * where the crowd can shove you is a game where you can be pushed off a bridge.
 */
export function avoidPoint(npc: Npc, x: number, z: number, radius: number, delta: number): void {
  const dx = npc.x - x;
  const dz = npc.z - z;
  const minimum = radius + npc.spec.radius;
  const distanceSq = dx * dx + dz * dz;
  if (distanceSq >= minimum * minimum || distanceSq < 1e-6) return;
  const distance = Math.sqrt(distanceSq);
  const push = ((minimum - distance) / minimum) * SEPARATION_GAIN * delta * 2;
  npc.x += (dx / distance) * push;
  npc.z += (dz / distance) * push;
}
