import * as THREE from 'three';
import { applyCuteGrade } from './AssetLibrary';
import { markNoOutline, markOutlined } from './outline';
import {
  signalStateAt,
  roadProfile,
  type FurnitureSlot,
  type RoadIntersection,
  type RoadNetwork,
  type SignalState,
  type Vec2,
} from './RoadNetwork';
import { heightAt } from './worldMap';
import { planBusStops } from './TransitStops';
import { createSeededRandom } from '../utils/random';

/**
 * Everything that stands ON the road surface: traffic signals, stop signs,
 * street-name blades, and the §3 furniture cadence — lamps, benches, bins,
 * planters, hydrants.
 *
 * Two merged meshes carry the lot:
 *
 * - **`road-street-furniture`** (`MeshStandardMaterial` + cute grade) is every
 *   lit part. It is chunked on a 100-unit grid so each chunk stays under the
 *   outline system's 90-unit source radius and the props actually get their ink
 *   line; if the town ever spreads far enough to need more than
 *   `MAX_FURNITURE_CHUNKS`, the chunks collapse into one mesh and the ink is
 *   traded away rather than the draw-call budget.
 * - **`road-signal-lamps`** (`MeshBasicMaterial`, unlit) is every lens and lamp
 *   glow. Unlit is the point: a signal lens that takes a shadow reads as a dead
 *   bulb. `update(elapsed)` rewrites this one colour attribute — the whole
 *   town's signals animate inside a single draw call and a single upload, and
 *   only when a head actually changes state.
 *
 * Nothing here is styled municipal-realistic. Posts taper, corners are elbows
 * rather than mitres, every member clears the 0.10 minimum thickness, and the
 * palette is the ART_BIBLE §6 list.
 */

export type GroundSampler = (x: number, z: number) => number;
export type RoadCollider = { x: number; z: number; radius: number };

export type { SignalState } from './RoadNetwork';

export interface RoadSignsOptions {
  readonly ground?: GroundSampler;
  readonly surfaceOffset?: number;
  readonly seed?: number;
  /**
   * Fraction of §3 furniture stations to populate, 0.2 - 1. Signals, stop signs
   * and street-name blades are NOT affected — those are legally-legible street
   * geometry, not decoration, and thinning them would change what the street
   * means. 1 (default) is the §3 cadence; mobile should pass ~0.45.
   *
   * Decimation is by station index, not RNG, so a lower density removes props
   * evenly down the kerb instead of leaving clumps and gaps.
   */
  readonly density?: number;
}

export interface RoadSignsOutput {
  readonly group: THREE.Group;
  readonly meshes: readonly THREE.Mesh[];
  readonly colliders: readonly RoadCollider[];
  readonly triangles: number;
  readonly drawCalls: number;
  readonly signals: number;
  readonly stopSigns: number;
  readonly props: number;
  /** Bus stops actually built (planned stops can lose their kerb to a sign). */
  readonly busStops: number;
  /** Advances the signal cycle. Cheap: writes only on a state change. */
  update(elapsedSeconds: number): void;
}

// ---------------------------------------------------------------------------
// Palette (ART_BIBLE §6)
// ---------------------------------------------------------------------------

const ESPRESSO = 0x332621;
const IRON = 0x3d2f29;
const WARM_SAND = 0xede0c6;
const BISCUIT = 0xc89878;
const TOFFEE = 0xa87a5c;
const COCOA_SOIL = 0x8a6b4f;
const BUTTER = 0xffd866;
const MINT = 0xa6e3cb;
const STRAWBERRY = 0xf1738c;
const SAGE_STONE = 0xb9c4a8;
const CUTE_GRASS = 0x8cd264;
const DEEP_LEAF = 0x4f9e44;

/** Lit lens colours, and the same hue crushed toward the housing when dark. */
const LENS_ON: Record<SignalState, number> = {
  red: STRAWBERRY,
  amber: BUTTER,
  green: CUTE_GRASS,
};
const LENS_OFF: Record<SignalState, number> = {
  red: 0x5a3b41,
  amber: 0x5c4c33,
  green: 0x36452f,
};

// ---------------------------------------------------------------------------
// Standard dimensions (§2.6 / §2.7 / §3)
// ---------------------------------------------------------------------------

const CURB_HEIGHT = 0.15;
/** §2.6: pole 6.00 tall, 0.22 diameter, standing 0.60 behind the curb face. */
const SIGNAL_POLE_HEIGHT = 6.0;
const SIGNAL_POLE_RADIUS = 0.11;
const SIGNAL_SETBACK = 0.6;
/**
 * §2.6: mast reach with a 0.60 elbow — §7.1 bans a mitred corner here.
 *
 * Reach is derived, not fixed at 6.40: `half-carriageway + 1.00` reproduces the
 * street's 5.40 + 1.00 = 6.40 exactly and gives the boulevard 7.50 + 1.00 = 8.50,
 * which keeps the head 0.20 past the centre line on EVERY class instead of
 * leaving a boulevard's head stranded 2.10 short, out over the parking lane.
 */
function mastReach(halfWidth: number): number {
  return halfWidth + 1.0;
}
const MAST_ELBOW = 0.6;
const MAST_RADIUS = 0.09;
/** §2.6: vehicle head 0.45 W x 1.20 H x 0.30 D, bottom edge at 4.50. */
const HEAD_WIDTH = 0.45;
const HEAD_HEIGHT = 1.2;
const HEAD_DEPTH = 0.3;
const HEAD_BOTTOM = 4.5;
/** §2.6: lens 0.35 diameter protruding 0.06, with a 0.10 visor brim. */
const LENS_RADIUS = 0.175;
const LENS_DEPTH = 0.06;
const VISOR_BRIM = 0.1;
/** §2.6: pedestrian head 0.50 x 0.45, bottom edge at 2.40. */
const PED_WIDTH = 0.5;
const PED_HEIGHT = 0.45;
const PED_BOTTOM = 2.4;
/** §2.7: stop octagon 0.90 across, bottom edge at 2.10. */
const STOP_ACROSS = 0.9;
const STOP_BOTTOM = 2.1;
/** §2.7: street-name blade 0.30 x 1.60, top edge at 3.00. */
const BLADE_HEIGHT = 0.3;
const BLADE_LENGTH = 1.6;
const BLADE_TOP = 3.0;

/** §3 lateral offsets, measured from the curb face into the furniture zone. */
const OFFSET_LAMP = 0.5;
const OFFSET_PLANTER = 0.6;
const OFFSET_BENCH = 0.7;
const OFFSET_BIN = 0.5;
const OFFSET_HYDRANT = 0.35;
/** Bus stop assembly centre — matches TransitStops' KERB_OFFSET. */
const OFFSET_BUS_STOP = 0.6;
/**
 * The shelter spans ~3.6 of kerb plus the flag 2.3 downstream; one circle that
 * covers the lot keeps the §3 cadence (and the NUDGE_ALONG slides) out of it.
 */
const CLEAR_BUS_STOP = 3.4;

/**
 * PLACEMENT clearance radii — deliberately NOT the `RoadCollider` radii pushed
 * alongside them. Those are physics: growing them would grow the invisible walls
 * the player bumps into. These only decide whether a §3 furniture station may be
 * built, and they cover the parts of a sign that overhang its post.
 *
 * A post carrying crossed street-name blades sweeps BLADE_LENGTH / 2 = 0.80 out
 * from its centre at head height, which is why a lamp could stand "next to" a
 * stop sign on the ground and still spear its blades.
 */
const CLEAR_SIGNAL = 1.1;
const CLEAR_STOP = 0.9;
const CLEAR_BLADED = BLADE_LENGTH / 2 + 0.9;
/** Kerb-tangent nudges tried, in order, before a station gives up. */
const NUDGE_ALONG = [0, 1.6, -1.6, 3.2, -3.2];

/**
 * Chunking: a 120-unit cell has an 85-unit half-diagonal, which is the largest
 * cell that still clears `WorldOutlines`' 90-unit `maxSourceRadius` once the
 * 6-unit prop height is folded in. Bigger cells would silently lose the ink.
 */
const CHUNK_SIZE = 120;
const MAX_FURNITURE_CHUNKS = 5;

// ---------------------------------------------------------------------------
// Signal timing (§2.6)
// ---------------------------------------------------------------------------

/**
 * Deterministic: same node, same axis, same clock, same lens. No RNG, no
 * per-frame state, so a screenshot at t = 12.0 is identical every run.
 *
 * Delegates to `RoadNetwork.signalStateAt` — the ONE clock the crosswalk gating
 * and the vehicle entry queries also read. This wrapper used to multiply the
 * offset by the cycle length, i.e. it treated `signalOffset` (seconds) as a
 * cycle fraction: every lens in town ran ~offset*18 seconds away from the phase
 * the NPCs were being gated by, so pedestrians crossed against their own lights.
 *
 * @param axis 0 for the east-west approaches, 1 for north-south.
 * @param offset the node's own `signalOffset` IN SECONDS, so a grid does not
 *   pulse in lockstep.
 */
export function signalPhase(axis: 0 | 1, offset: number, elapsed: number): SignalState {
  return signalStateAt(axis, offset, elapsed);
}

// ---------------------------------------------------------------------------
// Merge buffers
// ---------------------------------------------------------------------------

interface VertexRange {
  readonly start: number;
  readonly count: number;
}

class PropBatch {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];
  private vertices = 0;
  private faces = 0;

  private readonly normalMatrix = new THREE.Matrix3();
  private readonly vector = new THREE.Vector3();
  private readonly color = new THREE.Color();

  get triangles(): number {
    return this.faces;
  }

  get isEmpty(): boolean {
    return this.faces === 0;
  }

  /** Returns the vertex range so a caller can recolour this part later. */
  add(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, hex: number): VertexRange {
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const index = geometry.getIndex();
    this.normalMatrix.getNormalMatrix(matrix);
    this.color.set(hex);

    const start = this.vertices;
    for (let i = 0; i < position.count; i += 1) {
      this.vector.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(matrix);
      this.positions.push(this.vector.x, this.vector.y, this.vector.z);
      this.vector
        .fromBufferAttribute(normal as THREE.BufferAttribute, i)
        .applyMatrix3(this.normalMatrix)
        .normalize();
      this.normals.push(this.vector.x, this.vector.y, this.vector.z);
      this.colors.push(this.color.r, this.color.g, this.color.b);
    }

    if (index) {
      for (let i = 0; i < index.count; i += 1) this.indices.push(start + index.getX(i));
      this.faces += index.count / 3;
    } else {
      for (let i = 0; i < position.count; i += 1) this.indices.push(start + i);
      this.faces += position.count / 3;
    }
    this.vertices += position.count;
    return { start, count: position.count };
  }

  /** Concatenates another batch; both are already in world space. */
  absorb(other: PropBatch): void {
    const base = this.vertices;
    for (const v of other.positions) this.positions.push(v);
    for (const v of other.normals) this.normals.push(v);
    for (const v of other.colors) this.colors.push(v);
    for (const i of other.indices) this.indices.push(base + i);
    this.vertices += other.vertices;
    this.faces += other.faces;
  }

  build(): THREE.BufferGeometry | null {
    if (this.faces === 0) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Float32Array.from(this.positions), 3),
    );
    geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(this.normals), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(this.colors), 3));
    geometry.setIndex(
      new THREE.BufferAttribute(
        this.vertices > 65535 ? Uint32Array.from(this.indices) : Uint16Array.from(this.indices),
        1,
      ),
    );
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

// ---------------------------------------------------------------------------
// Geometry kit — §7.1: tapered posts, elbows not mitres, nothing under 0.10
// ---------------------------------------------------------------------------

const geometryCache = new Map<string, THREE.BufferGeometry>();

function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const hit = geometryCache.get(key);
  if (hit) return hit;
  const made = make();
  geometryCache.set(key, made);
  return made;
}

/**
 * A post that stands on y = 0 and tapers toward the top. §7.1 bans box legs.
 *
 * `open` drops both end caps, which is half the triangles of a 6-sided post
 * (12 instead of 24). Pass it only where BOTH ends are covered — buried in the
 * ground at the bottom and capped by the next primitive at the top — because a
 * front-side material shows sky through an uncovered hole. At the §1.7 district
 * size there are ~600 posts on the street, so this is ~7,000 triangles that
 * nothing can see.
 */
function post(
  radius: number,
  height: number,
  taper = 0.82,
  segments = 6,
  open = false,
): THREE.BufferGeometry {
  return cached(`post:${radius}:${height}:${taper}:${segments}:${open}`, () => {
    const g = new THREE.CylinderGeometry(radius * taper, radius, height, segments, 1, open);
    g.translate(0, height / 2, 0);
    return g;
  });
}

function slab(w: number, h: number, d: number): THREE.BufferGeometry {
  return cached(`slab:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
}

/** A disc facing +Z — lenses, lamp glow, sign faces. */
function disc(radius: number, depth: number, segments = 8): THREE.BufferGeometry {
  return cached(`disc:${radius}:${depth}:${segments}`, () => {
    const g = new THREE.CylinderGeometry(radius, radius, depth, segments, 1, false);
    g.rotateX(Math.PI / 2);
    return g;
  });
}

/**
 * A quarter-round pipe elbow centred on its own arc centre: the arc enters at
 * `(+radius, 0)` travelling +Y and leaves at `(0, +radius)` travelling -X, which
 * is exactly a post turning left into a mast arm. `TorusGeometry`'s default arc
 * already runs 0 -> pi/2, so no rotation is needed and none is applied.
 */
function elbow(radius: number, tube: number): THREE.BufferGeometry {
  return cached(
    `elbow:${radius}:${tube}`,
    () => new THREE.TorusGeometry(radius, tube, 4, 4, Math.PI / 2),
  );
}

/**
 * Rotates a +Y post so it runs along +X (mast arms). +X in a prop frame is the
 * side the carriageway is on — `frame()` makes +X = UP x facing, which for a
 * mast standing on the far-right corner of its approach points back across the
 * street. The arm, the head and the lenses all live down this axis.
 */
function armPlusX(): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationZ(-Math.PI / 2);
}

/** Rotates a +Y post so it runs along +Z (lamp arms reach over the road). */
function armPlusZ(): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationX(Math.PI / 2);
}

function blob(radius: number): THREE.BufferGeometry {
  return cached(`blob:${radius}`, () => new THREE.IcosahedronGeometry(radius, 0));
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

/**
 * One recolourable glow range. Vehicle lenses (`kind` = a signal state) light
 * when their axis is in that state. The pedestrian `walk` lens stores the
 * PERPENDICULAR axis: pedestrians crossing a street walk while the traffic on
 * it is red, which is exactly while the perpendicular axis holds green — the
 * same window `SidewalkGraph.crosswalkPenalty` gives the NPCs.
 */
interface LensRecord {
  readonly range: VertexRange;
  readonly kind: SignalState | 'walk';
  readonly axis: 0 | 1;
  readonly offset: number;
}

/** Don't-walk: the walk lamp's butter crushed toward the housing. */
const PED_WAIT = 0x5a4633;

const UP = new THREE.Vector3(0, 1, 0);

export function buildRoadSigns(
  network: RoadNetwork,
  options: RoadSignsOptions = {},
): RoadSignsOutput {
  const ground = options.ground ?? heightAt;
  const surfaceOffset = options.surfaceOffset ?? 0.03;
  const rng = createSeededRandom(options.seed ?? 0x5d0a1);

  const chunks = new Map<string, PropBatch>();
  const glow = new PropBatch();
  const lenses: LensRecord[] = [];
  const colliders: RoadCollider[] = [];
  /**
   * Placement-only occupancy (see the CLEAR_* notes). Signs and masts are built
   * before the §3 furniture cadence, so furniture yields to them and never the
   * other way round — the legally-legible street devices own their corner.
   */
  const reserved: RoadCollider[] = [];

  /** True when a prop of `radius` at (x, z) touches nothing already reserved. */
  const isClear = (x: number, z: number, radius: number): boolean => {
    for (const other of reserved) {
      const dx = x - other.x;
      const dz = z - other.z;
      const reach = radius + other.radius;
      if (dx * dx + dz * dz < reach * reach) return false;
    }
    return true;
  };

  const chunkFor = (x: number, z: number): PropBatch => {
    const key = `${Math.floor(x / CHUNK_SIZE)}:${Math.floor(z / CHUNK_SIZE)}`;
    let batch = chunks.get(key);
    if (!batch) {
      batch = new PropBatch();
      chunks.set(key, batch);
    }
    return batch;
  };

  /** Sidewalk top: the ribbon surface plus the curb the props stand behind. */
  const walkY = (x: number, z: number): number => ground(x, z) + surfaceOffset + CURB_HEIGHT;

  const basis = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const placed = new THREE.Matrix4();
  const xAxis = new THREE.Vector3();
  const zAxis = new THREE.Vector3();

  /**
   * Frame for a prop standing at (x, z) facing `facing`. Local +Z is the facing
   * direction, local +Y is up, local +X follows from the right-handed cross so
   * an author can reason in "front / up / left" and never in world space.
   */
  const frame = (x: number, y: number, z: number, facing: Vec2): THREE.Matrix4 => {
    zAxis.set(facing.x, 0, facing.z).normalize();
    xAxis.copy(UP).cross(zAxis).normalize();
    basis.makeBasis(xAxis, UP, zAxis);
    basis.setPosition(x, y, z);
    return basis;
  };

  const put = (
    batch: PropBatch,
    geometry: THREE.BufferGeometry,
    place: THREE.Matrix4,
    offset: THREE.Matrix4 | null,
    hex: number,
  ): VertexRange => {
    placed.copy(place);
    if (offset) placed.multiply(offset);
    return batch.add(geometry, placed, hex);
  };

  const translate = (x: number, y: number, z: number): THREE.Matrix4 =>
    local.identity().makeTranslation(x, y, z);

  // -------------------------------------------------------------------------
  // Traffic signals and stop signs
  // -------------------------------------------------------------------------

  let signalCount = 0;
  let stopCount = 0;

  for (const intersection of network.intersections()) {
    if (intersection.control === 'none') continue;
    const node = network.nodes[intersection.node];
    const offset = node ? node.signalOffset : 0;

    for (let i = 0; i < intersection.legs.length; i += 1) {
      const leg = intersection.legs[i];
      if (leg.curbHeight <= 0) continue;
      const facing = leg.direction;
      const axis: 0 | 1 = Math.abs(facing.x) >= Math.abs(facing.z) ? 0 : 1;

      if (intersection.control === 'signal') {
        // A mast is a FAR-SIDE device: its lenses face local -Z, so the driver it
        // serves is the one travelling +direction, reading it from across the
        // junction — NOT the driver on the leg it physically stands on.
        //
        // That driver's right is +normal, so the base belongs on the +normal
        // corner. It used to sit at -normal, which is the served driver's LEFT;
        // worse, the arm runs along frame-local +X (= UP x facing = -normal), so
        // base offset and arm reach ADDED instead of opposing and the head ended
        // up 12.2 from the centre line — past the 9.0 outer sidewalk edge,
        // hanging over the lots behind the kerb.
        //
        // From +normal the arm reaches back across the carriageway as intended:
        // 5.40 half-width + 0.60 setback minus 6.20 to the head leaves it 0.20
        // past the centre line, over the approach lanes it controls.
        const base = cornerPoint(intersection, leg, leg.halfWidth + SIGNAL_SETBACK, 0.4);
        buildSignalMast(
          chunkFor(base.x, base.z),
          glow,
          lenses,
          frame(base.x, walkY(base.x, base.z), base.z, facing),
          put,
          translate,
          axis,
          offset,
          i === 0 ? intersection : null,
          mastReach(leg.halfWidth),
        );
        colliders.push({ x: base.x, z: base.z, radius: 0.34 });
        reserved.push({
          x: base.x,
          z: base.z,
          radius: i === 0 ? CLEAR_BLADED : CLEAR_SIGNAL,
        });
        signalCount += 1;
      } else {
        // A stop sign is a NEAR-SIDE device, unlike the mast above: it faces
        // +direction to address the driver approaching along -direction, whose
        // right is -normal. So -normal is correct here and the opposite sign to
        // the signal base is deliberate — do not "align" the two.
        const base = cornerPoint(intersection, leg, -(leg.halfWidth + SIGNAL_SETBACK), 0.4);
        const batch = chunkFor(base.x, base.z);
        const place = frame(base.x, walkY(base.x, base.z), base.z, facing);
        const height = STOP_BOTTOM + STOP_ACROSS;
        // Open: the foot is in the sidewalk and the octagon caps the head.
        put(batch, post(0.055, height, 0.9, 6, true), place, null, IRON);
        // An 8-sided cylinder laid on its face IS the octagon — no custom shape,
        // and its extruded rim gives the sign a readable edge from any angle.
        // A separate cream border disc was cut: 28 triangles x 98 signs bought
        // nothing at the distance these are ever seen from.
        put(
          batch,
          disc(STOP_ACROSS / 2, 0.08, 8),
          place,
          translate(0, STOP_BOTTOM + STOP_ACROSS / 2, 0.05),
          STRAWBERRY,
        );
        if (i === 0) buildBlades(batch, place, put, translate, intersection);
        colliders.push({ x: base.x, z: base.z, radius: 0.28 });
        reserved.push({
          x: base.x,
          z: base.z,
          radius: i === 0 ? CLEAR_BLADED : CLEAR_STOP,
        });
        stopCount += 1;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Bus stops (TransitStops plan) — after the signals, before the §3 cadence.
  //
  // Ordering is the whole placement contract: a stop yields to the legally-
  // legible street devices already reserved above, and then reserves its own
  // kerb so the furniture loop below routes its lamps and bins around it. The
  // SAME plan is read by TrafficSystem, which is what makes the microbus pull
  // up at this exact shelter rather than at a generic patch of kerb.
  //
  // NOT decimated by `density`: like the signals, a stop is street meaning
  // (the bus dwells here), not decoration — thinning them on mobile would
  // leave buses bowing to empty pavement.
  // -------------------------------------------------------------------------

  let busStopCount = 0;
  for (const stop of planBusStops(network)) {
    const geom = slotFrame(network, stop);
    if (!geom) continue;
    const tangentX = -geom.outward.z;
    const tangentZ = geom.outward.x;
    const centre = {
      x: geom.centre.x + geom.outward.x * (geom.halfWidth + OFFSET_BUS_STOP),
      z: geom.centre.z + geom.outward.z * (geom.halfWidth + OFFSET_BUS_STOP),
    };
    // The whole assembly (shelter + bench + flag) needs its kerb clear; if a
    // signal or blades already own it, the stop is dropped from the STREETSCAPE
    // but stays in the plan — the bus still pauses there, which reads as a
    // request stop rather than as a bug.
    if (!isClear(centre.x, centre.z, CLEAR_BUS_STOP)) continue;
    reserved.push({ x: centre.x, z: centre.z, radius: CLEAR_BUS_STOP });

    const facing = { x: -geom.outward.x, z: -geom.outward.z };
    const at = (along: number): THREE.Matrix4 => {
      const px = centre.x + tangentX * along;
      const pz = centre.z + tangentZ * along;
      return frame(px, walkY(px, pz), pz, facing);
    };
    buildBusShelter(chunkFor(centre.x, centre.z), at(0), put, translate);
    buildBusFlag(chunkFor(centre.x, centre.z), glow, at(2.3), put, translate);
    // Physics: the two shelter posts and the flag post, not the open canopy.
    for (const along of [-1.3, 1.3]) {
      colliders.push({
        x: centre.x + tangentX * along,
        z: centre.z + tangentZ * along,
        radius: 0.18,
      });
    }
    colliders.push({ x: centre.x + tangentX * 2.3, z: centre.z + tangentZ * 2.3, radius: 0.2 });
    busStopCount += 1;
  }

  // -------------------------------------------------------------------------
  // Street furniture on the §3 cadence
  // -------------------------------------------------------------------------

  const slots = network.furnitureSlots();
  const density = Math.min(1, Math.max(0.2, options.density ?? 1));
  let props = 0;
  let station = -1;
  let lastKey = '';
  for (const slot of slots) {
    // Slots arrive in pairs (one per side) walking each span, so a rising
    // station index is exactly the arc-length step and needs no re-derivation.
    const key = `${slot.edge}:${slot.t.toFixed(5)}`;
    if (key !== lastKey) {
      station += 1;
      lastKey = key;
    }
    // Even decimation: a station survives when it advances the density lattice,
    // which keeps ceil(n * density) of every n consecutive stations, spread.
    if (density < 1 && Math.floor(station * density) === Math.floor((station - 1) * density)) {
      continue;
    }
    // §3 staggers the lamp line: every station gets exactly one lamp, on the
    // side opposite the previous station, so a walk down either kerb passes a
    // lamp roughly every 30 units and the two sides interleave at ~15.
    const lampSide = station % 2 === 0 ? 1 : -1;
    const isLamp = slot.side === lampSide;
    // The other kerb gets a piece of furniture on half the stations, and which
    // kerb that is alternates with the lamp line, so benches and planters do not
    // all end up down one side of the street.
    const wantOther = Math.floor(station / 2) % 2 === 0;
    if (!isLamp && !wantOther) continue;

    const geom = slotFrame(network, slot);
    if (!geom) continue;
    const kind = isLamp ? 0 : 1 + (station % 5);
    const jitter = (rng() - 0.5) * 0.18;

    // Kerb tangent, so a blocked station can slide ALONG the curb instead of
    // being dropped: a quarter turn off `outward` moves the prop while holding
    // it at its own §3 lateral.
    const tangentX = -geom.outward.z;
    const tangentZ = geom.outward.x;

    const pointAt = (lateral: number, along: number): Vec2 => ({
      x: geom.centre.x + geom.outward.x * (geom.halfWidth + lateral) + tangentX * along,
      z: geom.centre.z + geom.outward.z * (geom.halfWidth + lateral) + tangentZ * along,
    });

    const place = (lateral: number, along: number): THREE.Matrix4 => {
      const p = pointAt(lateral, along);
      const facing = { x: -geom.outward.x, z: -geom.outward.z };
      const m = frame(p.x, walkY(p.x, p.z), p.z, facing);
      m.multiply(new THREE.Matrix4().makeRotationY(jitter));
      return m;
    };

    /**
     * The first nudge at which a prop of `radius` clears everything already
     * reserved, or null when the station is too crowded to use at all. Signs are
     * reserved before this loop runs, so this is what stops a lamp being driven
     * through a stop sign's street-name blades.
     */
    const settle = (lateral: number, radius: number): THREE.Matrix4 | null => {
      for (const along of NUDGE_ALONG) {
        const p = pointAt(lateral, along);
        if (!isClear(p.x, p.z, radius)) continue;
        reserved.push({ x: p.x, z: p.z, radius });
        return place(lateral, along);
      }
      return null;
    };

    if (kind === 0) {
      const at = settle(OFFSET_LAMP, 0.26);
      if (!at) continue;
      const p = positionOf(at);
      buildLamp(chunkFor(p.x, p.z), glow, at, put, translate);
      colliders.push({ x: p.x, z: p.z, radius: 0.26 });
    } else if (kind === 1 || kind === 4) {
      const at = settle(OFFSET_PLANTER, 0.72);
      if (!at) continue;
      const p = positionOf(at);
      buildPlanter(chunkFor(p.x, p.z), at, put, translate, rng);
      colliders.push({ x: p.x, z: p.z, radius: 0.72 });
    } else if (kind === 2) {
      const at = settle(OFFSET_BENCH, 0.8);
      if (!at) continue;
      const p = positionOf(at);
      buildBench(chunkFor(p.x, p.z), at, put, translate);
      colliders.push({ x: p.x, z: p.z, radius: 0.8 });
    } else if (rng() < 0.6) {
      const at = settle(OFFSET_BIN, 0.34);
      if (!at) continue;
      const p = positionOf(at);
      buildBin(chunkFor(p.x, p.z), at, put, translate);
      colliders.push({ x: p.x, z: p.z, radius: 0.34 });
    } else {
      const at = settle(OFFSET_HYDRANT, 0.28);
      if (!at) continue;
      const p = positionOf(at);
      buildHydrant(chunkFor(p.x, p.z), at, put, translate);
      colliders.push({ x: p.x, z: p.z, radius: 0.28 });
    }
    props += 1;
  }

  // -------------------------------------------------------------------------
  // Meshes
  // -------------------------------------------------------------------------

  const group = new THREE.Group();
  group.name = 'road-street-furniture';
  const meshes: THREE.Mesh[] = [];

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    // §4.1 painted metal sits at 0.45-0.60; the wood and stone props share the
    // mesh, so the grade's roughness range carries the rest of the variation.
    roughness: 0.55,
    metalness: 0,
    dithering: true,
  });
  material.name = 'road-street-furniture';
  applyCuteGrade(material, { rimStrength: 0.35, roughRange: [0.45, 0.9] });

  // Chunked while that keeps the ink line affordable; collapsed to one mesh the
  // moment the chunk count would cost more draw calls than the ink is worth.
  const populated = [...chunks.values()].filter((batch) => !batch.isEmpty);
  const chunkList = populated.length > MAX_FURNITURE_CHUNKS ? [mergeChunks(populated)] : populated;

  let triangles = 0;
  for (let i = 0; i < chunkList.length; i += 1) {
    const geometry = chunkList[i].build();
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `road-furniture-${i}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    markOutlined(mesh);
    group.add(mesh);
    meshes.push(mesh);
    triangles += chunkList[i].triangles;
  }

  let colorAttribute: THREE.BufferAttribute | null = null;
  const glowGeometry = glow.build();
  if (glowGeometry) {
    const glowMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    glowMaterial.name = 'road-signal-lamps';
    const mesh = new THREE.Mesh(glowGeometry, glowMaterial);
    mesh.name = 'road-signal-lamps';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    // A lens is a sticker: unlit, and never given an ink line of its own.
    markNoOutline(mesh);
    group.add(mesh);
    meshes.push(mesh);
    triangles += glow.triangles;
    colorAttribute = glowGeometry.getAttribute('color') as THREE.BufferAttribute;
  }

  const lastState = new Map<number, SignalState>();
  const scratch = new THREE.Color();

  const update = (elapsedSeconds: number): void => {
    if (!colorAttribute) return;
    let dirty = false;
    for (let i = 0; i < lenses.length; i += 1) {
      const lens = lenses[i];
      const state = signalPhase(lens.axis, lens.offset, elapsedSeconds);
      // Walk lamps track their stored (perpendicular) axis's green — the same
      // window `crosswalkPenalty` opens for the NPCs, so what a screenshot shows
      // and what the crowd does can never disagree.
      const active =
        lens.kind === 'walk'
          ? state === 'green'
            ? BUTTER
            : PED_WAIT
          : state === lens.kind
            ? LENS_ON[lens.kind]
            : LENS_OFF[lens.kind];
      if (lastState.get(i) === state) continue;
      lastState.set(i, state);
      scratch.set(active);
      for (let v = 0; v < lens.range.count; v += 1) {
        colorAttribute.setXYZ(lens.range.start + v, scratch.r, scratch.g, scratch.b);
      }
      dirty = true;
    }
    if (dirty) colorAttribute.needsUpdate = true;
  };

  update(0);

  return {
    group,
    meshes,
    colliders,
    triangles,
    drawCalls: meshes.length,
    signals: signalCount,
    stopSigns: stopCount,
    props,
    busStops: busStopCount,
    update,
  };
}

function mergeChunks(batches: readonly PropBatch[]): PropBatch {
  // Every batch is already in world space, so the collapse is a concatenation —
  // no re-transform, no second pass over the placement code.
  const merged = batches[0] ?? new PropBatch();
  for (let i = 1; i < batches.length; i += 1) merged.absorb(batches[i]);
  return merged;
}

function positionOf(matrix: THREE.Matrix4): Vec2 {
  const e = matrix.elements;
  return { x: e[12], z: e[14] };
}

/** A point on a leg's corner: `lateral` across, `back` further out along the leg. */
function cornerPoint(
  intersection: RoadIntersection,
  leg: RoadIntersection['legs'][number],
  lateral: number,
  back: number,
): Vec2 {
  const s = leg.trim + back;
  return {
    x: intersection.position.x + leg.direction.x * s + leg.normal.x * lateral,
    z: intersection.position.z + leg.direction.z * s + leg.normal.z * lateral,
  };
}

interface SlotFrame {
  readonly centre: Vec2;
  readonly outward: Vec2;
  readonly halfWidth: number;
}

/**
 * Rebuilds a slot's road frame from the graph rather than trusting the slot's
 * own baked lateral, so a prop can sit at its own §3 offset from the curb face
 * instead of at the generic furniture-zone centre.
 */
function slotFrame(network: RoadNetwork, slot: FurnitureSlot): SlotFrame | null {
  const edge = network.edges[slot.edge];
  if (!edge) return null;
  const ax = edge.points[0];
  const az = edge.points[1];
  const ux = (edge.points[2] - ax) / (edge.length || 1);
  const uz = (edge.points[3] - az) / (edge.length || 1);
  const s = slot.t * edge.length;
  const centre = { x: ax + ux * s, z: az + uz * s };
  const nx = -uz;
  const nz = ux;
  const side = (slot.position.x - centre.x) * nx + (slot.position.z - centre.z) * nz;
  const sign = side >= 0 ? 1 : -1;
  return {
    centre,
    outward: { x: nx * sign, z: nz * sign },
    halfWidth: roadProfile(edge.profile).carriageway / 2,
  };
}

type Put = (
  batch: PropBatch,
  geometry: THREE.BufferGeometry,
  place: THREE.Matrix4,
  offset: THREE.Matrix4 | null,
  hex: number,
) => VertexRange;
type Translate = (x: number, y: number, z: number) => THREE.Matrix4;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

function buildSignalMast(
  batch: PropBatch,
  glow: PropBatch,
  lenses: LensRecord[],
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
  axis: 0 | 1,
  offset: number,
  blades: RoadIntersection | null,
  reach: number,
): void {
  // Pole up to the start of the bend, then the elbow, then the horizontal arm.
  // The three pieces share one tangent at each joint, so §7.1's "no mitres" rule
  // is satisfied by construction rather than by hiding the corner.
  //
  // ORIENTATION. The pole stands on the +normal corner, which is the right-hand
  // kerb of the driver this head serves — the one travelling +facing, reading it
  // from across the junction (a mast is a far-side device). frame() makes local
  // +X = UP x facing = -normal, so from that corner the whole assembly — elbow,
  // arm, head, lenses — extends along +X back OVER the carriageway, and every
  // lens and visor faces local -Z, into that driver's eyes.
  //
  // Both signs matter and they are coupled: build the arm along +X from a -normal
  // base and the two offsets add instead of opposing, which parked every head
  // 12.2 out — beyond the sidewalk, over the lots. See the base's own note.
  const bendStart = SIGNAL_POLE_HEIGHT - MAST_ELBOW;
  // Open: foot buried, head taken by the elbow (0.0946 top vs 0.09 tube).
  put(batch, post(SIGNAL_POLE_RADIUS, bendStart, 0.86, 6, true), place, null, IRON);
  // The torus elbow turns +Y into -X natively; the half-turn about Y (a proper
  // rotation — a mirror basis would flip the winding) makes it turn into +X.
  put(
    batch,
    elbow(MAST_ELBOW, MAST_RADIUS),
    place,
    new THREE.Matrix4()
      .makeTranslation(MAST_ELBOW, bendStart, 0)
      .multiply(new THREE.Matrix4().makeRotationY(Math.PI)),
    IRON,
  );
  put(
    batch,
    post(MAST_RADIUS, reach - MAST_ELBOW, 1),
    place,
    new THREE.Matrix4().makeTranslation(MAST_ELBOW, SIGNAL_POLE_HEIGHT, 0).multiply(armPlusX()),
    IRON,
  );

  // Head, hung from the far end of the arm with a short drop: on a street, 6.40
  // of reach against 5.40 half-carriageway + 0.60 setback leaves it 0.40 past the
  // centre line, over the approach lanes it controls. `mastReach` holds that
  // relationship on the 7.50 boulevard too.
  const headX = reach - 0.2;
  const headY = HEAD_BOTTOM + HEAD_HEIGHT / 2;
  put(
    batch,
    slab(0.07, SIGNAL_POLE_HEIGHT - (HEAD_BOTTOM + HEAD_HEIGHT), 0.07),
    place,
    translate(headX, (SIGNAL_POLE_HEIGHT + HEAD_BOTTOM + HEAD_HEIGHT) / 2, 0),
    IRON,
  );
  put(batch, slab(HEAD_WIDTH, HEAD_HEIGHT, HEAD_DEPTH), place, translate(headX, headY, 0), ESPRESSO);

  const order: SignalState[] = ['red', 'amber', 'green'];
  for (let i = 0; i < order.length; i += 1) {
    const y = headY + HEAD_HEIGHT / 2 - 0.22 - i * 0.38;
    const z = -(HEAD_DEPTH / 2 + LENS_DEPTH / 2);
    const range = put(glow, disc(LENS_RADIUS, LENS_DEPTH, 8), place, translate(headX, y, z), LENS_OFF[order[i]]);
    lenses.push({ range, kind: order[i], axis, offset });
    put(
      batch,
      slab(HEAD_WIDTH, 0.05, VISOR_BRIM),
      place,
      translate(headX, y + LENS_RADIUS + 0.03, -(HEAD_DEPTH / 2 + VISOR_BRIM / 2)),
      ESPRESSO,
    );
  }

  // Pedestrian head on the pole itself, facing +X across the carriageway toward
  // the kerb a waiting pedestrian queues on. Its lamp is live, keyed to the
  // PERPENDICULAR axis: walk while the street it crosses is red.
  const pedY = PED_BOTTOM + PED_HEIGHT / 2;
  put(
    batch,
    slab(0.24, PED_HEIGHT, PED_WIDTH),
    place,
    translate(SIGNAL_POLE_RADIUS + 0.12, pedY, 0),
    ESPRESSO,
  );
  const walkRange = put(
    glow,
    disc(0.14, 0.05, 6),
    place,
    translate(SIGNAL_POLE_RADIUS + 0.26, pedY, 0).multiply(
      new THREE.Matrix4().makeRotationY(Math.PI / 2),
    ),
    PED_WAIT,
  );
  lenses.push({ range: walkRange, kind: 'walk', axis: axis === 0 ? 1 : 0, offset });

  if (blades) buildBlades(batch, place, put, translate, blades);
}

function buildBlades(
  batch: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
  _intersection: RoadIntersection,
): void {
  // §2.7: two 0.30 x 1.60 blades, crossed, top edge at 3.00.
  const y = BLADE_TOP - BLADE_HEIGHT / 2;
  put(batch, slab(BLADE_LENGTH, BLADE_HEIGHT, 0.05), place, translate(0, y, 0), MINT);
  put(batch, slab(0.05, BLADE_HEIGHT, BLADE_LENGTH), place, translate(0, y - 0.34, 0), MINT);
}

function buildLamp(
  batch: PropBatch,
  glow: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
): void {
  // Local +Z faces the carriageway, so the arm reaches +Z and the lantern hangs
  // over the gutter rather than over the walking through-zone.
  const height = 4.2;
  const reach = 1.1;
  // Both open: the pole's foot is in the sidewalk and its head is 4.20 up under
  // the arm; the arm's near end is inside the pole and its far end is inside the
  // shade (0.084 shade top vs 0.055 arm).
  put(batch, post(0.1, height, 0.7, 6, true), place, null, IRON);
  put(
    batch,
    post(0.055, reach, 1, 6, true),
    place,
    new THREE.Matrix4().makeTranslation(0, height - 0.06, 0).multiply(armPlusZ()),
    IRON,
  );
  // Lantern: a tapered shade over an unlit bulb, so the bulb reads as the source.
  // Kept capped — an open shade would show sky through the lamp from below.
  put(batch, post(0.24, 0.42, 0.35), place, translate(0, height - 0.48, reach), ESPRESSO);
  put(glow, blob(0.17), place, translate(0, height - 0.42, reach), BUTTER);
}

function buildPlanter(
  batch: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
  rng: () => number,
): void {
  // §3 planter: a 1.20 box of Toffee boards with a rolled Warm Sand rim.
  put(batch, slab(1.2, 0.52, 1.2), place, translate(0, 0.26, 0), TOFFEE);
  put(batch, slab(1.3, 0.1, 1.3), place, translate(0, 0.55, 0), WARM_SAND);
  put(batch, slab(1.05, 0.06, 1.05), place, translate(0, 0.56, 0), COCOA_SOIL);
  const trunk = 1.1 + rng() * 0.5;
  // Open: foot in the soil, head inside the canopy blob.
  put(batch, post(0.11, trunk, 0.75, 6, true), place, translate(0, 0.58, 0), BISCUIT);
  const canopy = 0.62 + rng() * 0.16;
  put(batch, blob(canopy), place, translate(0, 0.58 + trunk + canopy * 0.6, 0), DEEP_LEAF);
  put(
    batch,
    blob(canopy * 0.72),
    place,
    translate(canopy * 0.4, 0.58 + trunk + canopy * 1.05, -canopy * 0.2),
    CUTE_GRASS,
  );
}

function buildBench(
  batch: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
): void {
  // §3 bench: 1.80 long, seat at 0.45, mint slats on wrought-iron legs.
  put(batch, slab(1.8, 0.1, 0.52), place, translate(0, 0.45, 0), MINT);
  put(batch, slab(1.8, 0.42, 0.09), place, translate(0, 0.7, -0.22), MINT);
  for (const x of [-0.72, 0.72]) {
    put(batch, slab(0.12, 0.45, 0.44), place, translate(x, 0.225, 0), IRON);
  }
}

/**
 * The §3 bus shelter: two tapered posts, a gently pitched canopy and a low back
 * panel, with the standard bench underneath. The whole depth lives inside the
 * 1.00 furniture zone — the back panel's inner face sits at +0.95 from the kerb,
 * so the 2.60 through zone behind it stays clear — and only the canopy overhangs,
 * at 2.35 up where nothing walks. Open toward the carriageway for boarding.
 */
function buildBusShelter(
  batch: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
): void {
  // Local frame: +Z faces the carriageway, so the back panel sits at -Z and the
  // canopy leans a touch toward the kerb.
  for (const x of [-1.3, 1.3]) {
    // Open: foot in the pavement, head inside the canopy slab.
    put(batch, post(0.09, 2.35, 0.8, 6, true), place, translate(x, 0, -0.25), IRON);
  }
  // Canopy: butter with an espresso fascia strip on the street edge.
  put(batch, slab(3.2, 0.09, 1.2), place, translate(0, 2.38, 0.05), BUTTER);
  put(batch, slab(3.2, 0.16, 0.1), place, translate(0, 2.33, 0.62), ESPRESSO);
  // Back panel: mint, low enough to see over, high enough to read as a wall.
  put(batch, slab(3.0, 0.95, 0.08), place, translate(0, 0.95, -0.31), MINT);
  put(batch, slab(3.0, 0.08, 0.1), place, translate(0, 1.46, -0.31), IRON);
  // The standard §3 bench under the canopy, facing the street like the shelter.
  buildBench(batch, place, put, translate);
}

/**
 * The bus flag: a post carrying a butter roundel with a mint bus glyph, plus a
 * small unlit glow dot so the stop reads at dusk the way the lamps do. Stands
 * 2.30 downstream of the shelter — where the front door of a stopped bus lands.
 */
function buildBusFlag(
  batch: PropBatch,
  glow: PropBatch,
  place: THREE.Matrix4,
  put: Put,
  translate: Translate,
): void {
  const height = 2.7;
  // Open: foot buried, head capped by the roundel.
  put(batch, post(0.06, height, 0.85, 6, true), place, null, IRON);
  put(batch, disc(0.3, 0.07, 10), place, translate(0, height - 0.28, 0.02), BUTTER);
  // The glyph: a tiny mint bus — body slab and two hub dots — on the roundel.
  put(batch, slab(0.34, 0.18, 0.05), place, translate(0, height - 0.25, -0.045), MINT);
  put(batch, disc(0.045, 0.06, 6), place, translate(-0.09, height - 0.37, -0.045), ESPRESSO);
  put(batch, disc(0.045, 0.06, 6), place, translate(0.09, height - 0.37, -0.045), ESPRESSO);
  put(glow, blob(0.07), place, translate(0, height + 0.08, 0), BUTTER);
}

function buildBin(batch: PropBatch, place: THREE.Matrix4, put: Put, translate: Translate): void {
  // Body open (foot on the walk, mouth under the lid); the lid keeps its caps —
  // it is the one face a 1.37 m chibi actually looks down on.
  put(batch, post(0.3, 0.86, 1.08, 6, true), place, null, SAGE_STONE);
  put(batch, post(0.34, 0.1, 0.95), place, translate(0, 0.86, 0), ESPRESSO);
  put(batch, slab(0.44, 0.16, 0.06), place, translate(0, 0.62, 0.3), ESPRESSO);
}

function buildHydrant(batch: PropBatch, place: THREE.Matrix4, put: Put, translate: Translate): void {
  // Open: base plate below, dome blob above.
  put(batch, post(0.15, 0.62, 0.86, 6, true), place, null, STRAWBERRY);
  put(batch, blob(0.17), place, translate(0, 0.66, 0), STRAWBERRY);
  put(batch, post(0.09, 0.16, 1), place, translate(0.16, 0.42, 0), STRAWBERRY);
  put(batch, slab(0.42, 0.08, 0.42), place, translate(0, 0.04, 0), ESPRESSO);
}
