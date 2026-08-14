import * as THREE from 'three';
import type { FrameContext } from '../core/types';
import { createSeededRandom } from '../utils/random';
import { cityParkRect } from '../world/RoadNetwork';
import { buildTrainCatalog, type TrainCarModel } from '../vehicles/TrainCatalog';
import { type Part, PAINT, at, box, buildRiderVariants, cyl, merge } from '../vehicles/VehicleCatalog';
import { createOutlineMaterial, pixelScaleFor } from '../world/outline/OutlineMaterial';
import { bakeOutlineNormals } from '../world/outline/outlineNormals';
import { markNoOutline } from '../world/outline/outlineTags';
import { LID_FLOOR, blinkLid, blinkPhase } from '../characters/blink';

/**
 * The park railway: an elevated loop inset inside Bellflower Park (the NW
 * super-block `cityParkRect()` reserves), three toy stations, and one train.
 *
 * Why the park: every viaduct pier must land somewhere no road, building,
 * sidewalk or traffic lane will ever claim, and the park is the one surface the
 * generators are contractually forbidden to build on. Inset `INSET` from the
 * park edge, the loop also clears the bowed street on x = -150 (right-of-way/2
 * 5.4 + max bow 4.0 < 12).
 *
 * The route is an analytic rounded rectangle — four straights and four exact
 * quarter arcs — so arc length IS the parameter: no spline tables, and a car's
 * pose is two closed-form samples. The timetable is closed-form too: dwell at
 * each station, then a cosine-eased run to the next, all a pure function of a
 * clock integrated on `delta`. A `--freeze` capture therefore holds the train
 * exactly where it was, riders, wheel phase and all.
 *
 * Rendering matches `TrafficSystem`: one BatchedMesh for every moving part
 * (bodies + wheels + engine eyes + riders), a mirrored ink batch, and ONE
 * static merged mesh for the whole viaduct + stations. The static mesh is
 * deliberately NOT marked no-outline — `WorldOutlines` adopts it like any
 * other prop so the track wears the same range-gated line as the town.
 *
 * Determinism: rider casting comes from `createSeededRandom(seed + 21023)`;
 * the schedule is geometry-derived. Own stream: traffic 9091, npcs 13513,
 * critters 15715, birds 19919, farm 7717, rail 21023.
 */

const RAIL_STREAM_OFFSET = 21023;

/** Loop inset from the park super-block edge, metres. */
const INSET = 12;
const CORNER_RADIUS = 12;
/** Deck height above the highest ground under the loop. */
const CLEARANCE = 3.0;
/** Average speed between stations, m/s (the cosine ease peaks at ~pi/2 x this). */
const CRUISE = 4.6;
/** Station stop, seconds. */
const DWELL = 3.5;
/** Coupler gap between consecutive cars. */
const COUPLER_GAP = 0.22;
const PIER_SPACING = 8;
/** Track ribbon sample step — straight pieces short enough to hug the arcs. */
const DECK_STEP = 2.0;
/** Platform length / width, and its lateral offset from the track centre. */
const PLATFORM_LENGTH = 10;
const PLATFORM_WIDTH = 2.4;
const PLATFORM_OFFSET = 2.55;

/** ART_BIBLE pastel accents for the three stops. */
const BUTTER = 0xffd866;
const MINT_PASTEL = 0xa6e3cb;
const STRAWBERRY = 0xf1738c;

interface StationDef {
  readonly name: string;
  /** Loop segment index (legs are even: 0 N, 2 E, 4 S, 6 W). */
  readonly segment: number;
  /** Canopy colour. */
  readonly accent: number;
  /** Skirt/trim colour. */
  readonly trim: number;
}

/** Berrybell is the flagship (ART_BIBLE id 14, Cloud Cream / Strawberry). */
const STATION_DEFS: readonly StationDef[] = [
  { name: 'Berrybell', segment: 2, accent: STRAWBERRY, trim: PAINT.cream },
  { name: 'Buttercup Halt', segment: 4, accent: BUTTER, trim: STRAWBERRY },
  { name: 'Meadow View', segment: 6, accent: MINT_PASTEL, trim: BUTTER },
];

type LoopSegment =
  | { kind: 'line'; length: number; x: number; z: number; dx: number; dz: number }
  | { kind: 'arc'; length: number; cx: number; cz: number; a0: number };

interface LoopSample {
  x: number;
  z: number;
  hx: number;
  hz: number;
}

interface Station {
  readonly name: string;
  /** Arc length of the platform centre along the loop. */
  readonly s: number;
  readonly x: number;
  readonly z: number;
  readonly hx: number;
  readonly hz: number;
  /** Unit lateral pointing INTO the park (the platform side). */
  readonly ix: number;
  readonly iz: number;
}

export interface RailSystemOptions {
  scene: THREE.Object3D;
  /** Walkable ground height (terrain + road surface delta). */
  ground: (x: number, z: number) => number;
  seed: number;
  mobile: boolean;
  /** Ink pass for the train batch (the static mesh inks via WorldOutlines). */
  outline?: boolean;
}

export interface RailDiagnostics {
  stations: number;
  cars: number;
  riders: number;
  /** Current train speed, m/s (0 while dwelling). */
  speed: number;
  dwelling: boolean;
  drawCalls: number;
  triangles: number;
  outlined: boolean;
}

export interface RailSystem {
  readonly group: THREE.Group;
  /** Pier and stair footprints for the physics bake. */
  readonly colliders: readonly { x: number; z: number; radius: number }[];
  update(ctx: FrameContext): void;
  diagnostics(): RailDiagnostics;
  /**
   * Deterministically parks the train mid-dwell at Berrybell and returns a
   * camera stand + look on the park lawn. Backs `setState('metro-demo')`.
   */
  stageDemo(): { x: number; z: number; look: { x: number; z: number } };
  dispose(): void;
}

function createToonRamp(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createRailSystem(options: RailSystemOptions): RailSystem {
  const { ground } = options;
  const rng = createSeededRandom(options.seed + RAIL_STREAM_OFFSET);

  // -------------------------------------------------------------------------
  // Route: rounded rectangle inset in the park, arc-length parameterised.
  // -------------------------------------------------------------------------

  const park = cityParkRect();
  if (!park) throw new Error('RailSystem: the lattice reserved no park super-block for the loop');
  const minX = park.x0 + INSET;
  const maxX = park.x1 - INSET;
  const minZ = park.z0 + INSET;
  const maxZ = park.z1 - INSET;
  const r = CORNER_RADIUS;
  const legX = maxX - minX - 2 * r;
  const legZ = maxZ - minZ - 2 * r;
  if (legX <= PLATFORM_LENGTH || legZ <= PLATFORM_LENGTH) {
    throw new Error('RailSystem: the park is too small for the loop and its platforms');
  }
  const arcLen = (Math.PI / 2) * r;

  // Clockwise seen from above (+x, +z, -x, -z), corners as exact quarter arcs.
  // Arc points are c + r(cos a, sin a) with a increasing; tangent (-sin a, cos a).
  const segments: readonly LoopSegment[] = [
    { kind: 'line', length: legX, x: minX + r, z: minZ, dx: 1, dz: 0 },
    { kind: 'arc', length: arcLen, cx: maxX - r, cz: minZ + r, a0: -Math.PI / 2 },
    { kind: 'line', length: legZ, x: maxX, z: minZ + r, dx: 0, dz: 1 },
    { kind: 'arc', length: arcLen, cx: maxX - r, cz: maxZ - r, a0: 0 },
    { kind: 'line', length: legX, x: maxX - r, z: maxZ, dx: -1, dz: 0 },
    { kind: 'arc', length: arcLen, cx: minX + r, cz: maxZ - r, a0: Math.PI / 2 },
    { kind: 'line', length: legZ, x: minX, z: maxZ - r, dx: 0, dz: -1 },
    { kind: 'arc', length: arcLen, cx: minX + r, cz: minZ + r, a0: Math.PI },
  ];
  const prefix: number[] = [];
  let total = 0;
  for (const segment of segments) {
    prefix.push(total);
    total += segment.length;
  }

  function sampleLoop(s: number, out: LoopSample): LoopSample {
    let u = s % total;
    if (u < 0) u += total;
    let i = segments.length - 1;
    for (let k = 1; k < segments.length; k += 1) {
      if (u < prefix[k]) {
        i = k - 1;
        break;
      }
    }
    const segment = segments[i];
    const local = u - prefix[i];
    if (segment.kind === 'line') {
      out.x = segment.x + segment.dx * local;
      out.z = segment.z + segment.dz * local;
      out.hx = segment.dx;
      out.hz = segment.dz;
    } else {
      const a = segment.a0 + local / r;
      out.x = segment.cx + r * Math.cos(a);
      out.z = segment.cz + r * Math.sin(a);
      out.hx = -Math.sin(a);
      out.hz = Math.cos(a);
    }
    return out;
  }

  // Deck height: one level ABOVE the tallest ground anywhere under the loop,
  // so the viaduct never dips into a hillock and the grade is exactly zero.
  const probe: LoopSample = { x: 0, z: 0, hx: 0, hz: 0 };
  let crest = -Infinity;
  for (let s = 0; s < total; s += DECK_STEP) {
    sampleLoop(s, probe);
    crest = Math.max(crest, ground(probe.x, probe.z));
  }
  const deckY = crest + CLEARANCE;
  /** Rail-top height: where car origins (rail contact y=0) sit. */
  const railY = deckY + 0.14;
  const platformY = deckY + 0.5;

  const stations: Station[] = STATION_DEFS.map((def) => {
    const s = prefix[def.segment] + segments[def.segment].length / 2;
    sampleLoop(s, probe);
    // Inward (park-centre) lateral for this clockwise orientation.
    return {
      name: def.name,
      s,
      x: probe.x,
      z: probe.z,
      hx: probe.hx,
      hz: probe.hz,
      ix: -probe.hz,
      iz: probe.hx,
    };
  });

  // -------------------------------------------------------------------------
  // Static geometry: viaduct ribbon, piers, and the three stations, merged
  // into ONE vertex-coloured mesh (a single draw call for all of it).
  // -------------------------------------------------------------------------

  const parts: Part[] = [];
  const colliders: { x: number; z: number; radius: number }[] = [];

  // Track ribbon: short straight pieces that hug the arcs. Each piece is a
  // cream deck slab, two strawberry edge trims, and two dark running rails at
  // the wheel gauge (+-0.62, matching `railWheels`).
  const pieceCount = Math.ceil(total / DECK_STEP);
  const pieceLen = total / pieceCount;
  for (let i = 0; i < pieceCount; i += 1) {
    sampleLoop((i + 0.5) * pieceLen, probe);
    const yaw = Math.atan2(probe.hx, probe.hz);
    const rot = new THREE.Euler(0, yaw, 0);
    const px = probe.hz; // unit lateral (either side; pieces are symmetric)
    const pz = -probe.hx;
    at(parts, box(2.6, 0.3, pieceLen + 0.1, PAINT.cream), probe.x, deckY - 0.15, probe.z, rot);
    for (const side of [-1, 1]) {
      at(
        parts,
        box(0.16, 0.16, pieceLen + 0.1, STRAWBERRY),
        probe.x + px * side * 1.22, deckY - 0.02, probe.z + pz * side * 1.22,
        rot,
      );
      at(
        parts,
        box(0.12, 0.14, pieceLen + 0.1, PAINT.smile),
        probe.x + px * side * 0.62, deckY + 0.07, probe.z + pz * side * 0.62,
        rot,
      );
    }
  }

  // Piers: tapered mint columns down to the lawn, with a cream cap beam.
  const pierCount = Math.round(total / PIER_SPACING);
  for (let i = 0; i < pierCount; i += 1) {
    sampleLoop((i * total) / pierCount, probe);
    const yaw = Math.atan2(probe.hx, probe.hz);
    const base = ground(probe.x, probe.z) - 0.5;
    const top = deckY - 0.3;
    at(parts, cyl(0.34, 0.44, top - base, 8, MINT_PASTEL), probe.x, (top + base) / 2, probe.z);
    at(parts, box(2.3, 0.24, 1.1, PAINT.cream), probe.x, deckY - 0.36, probe.z, new THREE.Euler(0, yaw, 0));
    colliders.push({ x: probe.x, z: probe.z, radius: 0.55 });
  }

  // Stations. Everything is authored in a station-local frame — lx along the
  // INWARD lateral (toward the park centre, where the platform hangs), lz along
  // the track — then placed in world space directly, so no post-merge reframe.
  STATION_DEFS.forEach((def, index) => {
    const st = stations[index];
    const yaw = Math.atan2(st.hx, st.hz);
    const place = (lx: number, lz: number): { x: number; z: number } => ({
      x: st.x + st.ix * lx + st.hx * lz,
      z: st.z + st.iz * lx + st.hz * lz,
    });
    const rot = new THREE.Euler(0, yaw, 0);
    const sat = (part: Part, lx: number, y: number, lz: number, rotation?: THREE.Euler, scale?: THREE.Vector3): void => {
      const p = place(lx, lz);
      at(parts, part, p.x, y, p.z, rotation ?? rot, scale);
    };

    // Platform slab + accent skirt band, edge 5 cm shy of the deck edge.
    sat(box(PLATFORM_WIDTH, 0.5, PLATFORM_LENGTH, PAINT.cream), PLATFORM_OFFSET, deckY + 0.25, 0);
    sat(box(PLATFORM_WIDTH + 0.08, 0.14, PLATFORM_LENGTH + 0.08, def.trim), PLATFORM_OFFSET, deckY + 0.4, 0);

    // Two support columns to the lawn.
    for (const side of [-1, 1]) {
      const p = place(PLATFORM_OFFSET, side * 3.2);
      const base = ground(p.x, p.z) - 0.5;
      at(parts, cyl(0.3, 0.4, deckY - base, 8, def.trim === PAINT.cream ? MINT_PASTEL : PAINT.cream), p.x, (deckY + base) / 2, p.z);
      colliders.push({ x: p.x, z: p.z, radius: 0.55 });
    }

    // Canopy: four posts and a squashed-cylinder roof with a cream ridge.
    // Local Z maps to world -Y after the X-rotation (T*R*S composition), so the
    // (1, 1, 0.32) scale flattens the roof's height, not its length.
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        sat(cyl(0.06, 0.06, 2.2, 6, MINT_PASTEL), PLATFORM_OFFSET + side * 0.8, platformY + 1.1, end * 3.4);
      }
    }
    sat(
      cyl(1.6, 1.6, PLATFORM_LENGTH + 0.8, 10, def.accent),
      PLATFORM_OFFSET, platformY + 2.2, 0,
      new THREE.Euler(Math.PI / 2, yaw, 0, 'YXZ'),
      new THREE.Vector3(1, 1, 0.32),
    );
    sat(box(0.5, 0.12, PLATFORM_LENGTH + 0.9, PAINT.cream), PLATFORM_OFFSET, platformY + 2.76, 0);

    // Two butter benches facing the track.
    for (const side of [-1, 1]) {
      sat(box(1.1, 0.14, 0.4, BUTTER), PLATFORM_OFFSET + 0.75, platformY + 0.32, side * 1.7);
      sat(box(1.1, 0.4, 0.1, BUTTER), PLATFORM_OFFSET + 0.98, platformY + 0.3, side * 1.7);
    }

    // Name board on a post at the platform end, readable along the platform.
    sat(cyl(0.05, 0.05, 1.2, 6, PAINT.smile), PLATFORM_OFFSET + 1.0, platformY + 0.6, -PLATFORM_LENGTH / 2 + 0.5);
    sat(box(0.12, 0.62, 1.66, def.accent), PLATFORM_OFFSET + 1.0, platformY + 1.5, -PLATFORM_LENGTH / 2 + 0.5);
    sat(box(0.14, 0.5, 1.5, PAINT.cream), PLATFORM_OFFSET + 1.0, platformY + 1.5, -PLATFORM_LENGTH / 2 + 0.5);

    // Berrybell gets the little clock under the canopy (axis turned onto the
    // lateral so the face looks up and down the platform).
    if (index === 0) {
      sat(cyl(0.26, 0.26, 0.08, 10, 0xffffff), PLATFORM_OFFSET, platformY + 1.85, PLATFORM_LENGTH / 2 - 0.8, new THREE.Euler(0, yaw, Math.PI / 2, 'YXZ'));
      sat(cyl(0.05, 0.05, 0.12, 6, PAINT.pupil), PLATFORM_OFFSET, platformY + 1.85, PLATFORM_LENGTH / 2 - 0.8, new THREE.Euler(0, yaw, Math.PI / 2, 'YXZ'));
    }

    // Stairs: a ziggurat of full-height boxes descending into the lawn, so the
    // flight reads solid from every angle without interior faces.
    const stairTop = place(PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + 1.5, 0);
    const lawn = ground(stairTop.x, stairTop.z);
    const drop = platformY - lawn;
    const steps = Math.max(4, Math.ceil(drop / 0.42));
    const stepH = drop / steps;
    const run = 0.62;
    for (let k = 0; k < steps; k += 1) {
      const topY = platformY - k * stepH;
      const h = topY - lawn + 0.4;
      sat(box(1.7, h, run, k % 2 === 0 ? def.accent : PAINT.cream), PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + (k + 0.5) * run, topY - h / 2, 0);
    }
    const runTotal = steps * run;
    colliders.push(
      { x: place(PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + runTotal * 0.28, 0).x, z: place(PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + runTotal * 0.28, 0).z, radius: 1.3 },
      { x: place(PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + runTotal * 0.75, 0).x, z: place(PLATFORM_OFFSET + PLATFORM_WIDTH / 2 + runTotal * 0.75, 0).z, radius: 1.3 },
    );
  });

  const staticGeometry = merge(parts);
  const staticTriangles = staticGeometry.getIndex()!.count / 3;

  // -------------------------------------------------------------------------
  // The train: engine + two coaches + riders in ONE BatchedMesh (+ ink mirror).
  // -------------------------------------------------------------------------

  const catalog = buildTrainCatalog();
  const cars: readonly TrainCarModel[] = [catalog.engine, ...catalog.coaches];
  const riders = buildRiderVariants();

  interface Seat {
    readonly car: number;
    readonly slot: { x: number; y: number; z: number; scale: number; yaw?: number };
    readonly variant: number;
    instance: number;
    outlineInstance: number;
  }
  const seats: Seat[] = [];
  cars.forEach((car, carIndex) => {
    car.seatSlots.forEach((slot) => {
      // The engine driver is always aboard, and always variant 0 (the cream
      // bear) — a fixed face reads as a uniform. Coach seats fill at 80%.
      if (carIndex === 0) {
        seats.push({ car: carIndex, slot, variant: 0, instance: -1, outlineInstance: -1 });
        return;
      }
      const occupied = rng() < 0.8;
      const variant = Math.floor(rng() * riders.length);
      if (occupied) seats.push({ car: carIndex, slot, variant, instance: -1, outlineInstance: -1 });
    });
  });

  let vertexBudget = 0;
  let indexBudget = 0;
  const addBudget = (geometry: THREE.BufferGeometry): void => {
    vertexBudget += geometry.getAttribute('position').count;
    indexBudget += geometry.getIndex()!.count;
  };
  for (const car of cars) {
    addBudget(car.body);
    addBudget(car.wheel);
    if (car.eyes) addBudget(car.eyes);
  }
  for (const variant of riders) addBudget(variant.geometry);
  const maxInstances = cars.reduce((sum, car) => sum + 1 + car.wheelSlots.length, 0) + 1 + seats.length;

  const ramp = createToonRamp();
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: ramp, fog: true });
  const batched = new THREE.BatchedMesh(maxInstances, vertexBudget, indexBudget, material);
  batched.name = 'rail-train';
  batched.castShadow = true;
  batched.receiveShadow = false;

  const carIds = cars.map((car) => ({
    body: batched.addGeometry(car.body),
    wheel: batched.addGeometry(car.wheel),
    eyes: car.eyes ? batched.addGeometry(car.eyes) : -1,
    triangles:
      (car.body.getIndex()!.count +
        car.wheel.getIndex()!.count * car.wheelSlots.length +
        (car.eyes ? car.eyes.getIndex()!.count : 0)) /
      3,
  }));
  const riderIds = riders.map((variant) => ({
    id: batched.addGeometry(variant.geometry),
    triangles: variant.geometry.getIndex()!.count / 3,
  }));

  // Ink mirror, exactly the TrafficSystem arrangement: hulls baked onto clones
  // so the paint batch's vertex layout stays untouched.
  const outlineEnabled = options.outline ?? true;
  const outlineMaterial = outlineEnabled ? createOutlineMaterial() : null;
  let outlineBatch: THREE.BatchedMesh | null = null;
  let outlineCarIds: readonly { body: number; wheel: number; eyes: number }[] = [];
  let outlineRiderIds: readonly number[] = [];
  if (outlineMaterial) {
    outlineBatch = new THREE.BatchedMesh(maxInstances, vertexBudget, indexBudget, outlineMaterial.material);
    outlineBatch.name = 'rail-train-outline';
    outlineBatch.castShadow = false;
    outlineBatch.receiveShadow = false;
    outlineCarIds = cars.map((car) => {
      const body = car.body.clone();
      const wheel = car.wheel.clone();
      bakeOutlineNormals(body);
      bakeOutlineNormals(wheel);
      let eyes = -1;
      if (car.eyes) {
        const clone = car.eyes.clone();
        bakeOutlineNormals(clone);
        eyes = outlineBatch!.addGeometry(clone);
      }
      return { body: outlineBatch!.addGeometry(body), wheel: outlineBatch!.addGeometry(wheel), eyes };
    });
    outlineRiderIds = riders.map((variant) => {
      const clone = variant.geometry.clone();
      bakeOutlineNormals(clone);
      return outlineBatch!.addGeometry(clone);
    });
  }

  interface CarInstance {
    readonly body: number;
    readonly eyes: number;
    readonly wheels: readonly number[];
    readonly outlineBody: number;
    readonly outlineEyes: number;
    readonly outlineWheels: readonly number[];
  }
  const carInstances: CarInstance[] = cars.map((car, i) => ({
    body: batched.addInstance(carIds[i].body),
    eyes: carIds[i].eyes >= 0 ? batched.addInstance(carIds[i].eyes) : -1,
    wheels: car.wheelSlots.map(() => batched.addInstance(carIds[i].wheel)),
    outlineBody: outlineBatch ? outlineBatch.addInstance(outlineCarIds[i].body) : -1,
    outlineEyes: outlineBatch && outlineCarIds[i].eyes >= 0 ? outlineBatch.addInstance(outlineCarIds[i].eyes) : -1,
    outlineWheels: outlineBatch ? car.wheelSlots.map(() => outlineBatch!.addInstance(outlineCarIds[i].wheel)) : [],
  }));
  for (const seat of seats) {
    seat.instance = batched.addInstance(riderIds[seat.variant].id);
    seat.outlineInstance = outlineBatch ? outlineBatch.addInstance(outlineRiderIds[seat.variant]) : -1;
  }

  const staticMesh = new THREE.Mesh(staticGeometry, material);
  staticMesh.name = 'rail-viaduct';
  staticMesh.castShadow = true;
  staticMesh.receiveShadow = true;

  const group = new THREE.Group();
  group.name = 'rail';
  group.add(staticMesh);
  group.add(batched);
  if (outlineBatch) group.add(outlineBatch);
  // The batches ink themselves; WorldOutlines must not double-hull them. The
  // static viaduct mesh stays UNMARKED on purpose — it inks through the shared
  // world pass like every other prop.
  markNoOutline(batched);
  if (outlineBatch) markNoOutline(outlineBatch);
  options.scene.add(group);

  // -------------------------------------------------------------------------
  // Timetable: dwell at each stop, cosine-eased run to the next. Closed form
  // in `railClock`, so freeze/pause holds the exact pose.
  // -------------------------------------------------------------------------

  const consistLength =
    cars.reduce((sum, car) => sum + car.length, 0) + COUPLER_GAP * (cars.length - 1);
  // The schedule tracks the ENGINE's centre; offsetting each stop by half the
  // trailing consist centres the whole train on the platform.
  const stopOffset = consistLength / 2 - cars[0].length / 2;

  interface Leg {
    readonly dwellEnd: number;
    readonly end: number;
    readonly s0: number;
    readonly dist: number;
    readonly travel: number;
    readonly distBefore: number;
  }
  const legs: Leg[] = [];
  let periodAcc = 0;
  let distAcc = 0;
  for (let i = 0; i < stations.length; i += 1) {
    const s0 = (stations[i].s + stopOffset) % total;
    const s1 = (stations[(i + 1) % stations.length].s + stopOffset) % total;
    const dist = ((s1 - s0) % total + total) % total;
    const travel = dist / CRUISE;
    legs.push({ dwellEnd: periodAcc + DWELL, end: periodAcc + DWELL + travel, s0, dist, travel, distBefore: distAcc });
    periodAcc += DWELL + travel;
    distAcc += dist;
  }
  const period = periodAcc;

  interface TrainState {
    s: number;
    speed: number;
    dwelling: boolean;
    /** Monotonic distance rolled, for the wheel phase. */
    travelled: number;
  }
  const trainState: TrainState = { s: 0, speed: 0, dwelling: true, travelled: 0 };

  function trainAt(clock: number, out: TrainState): TrainState {
    const laps = Math.floor(clock / period);
    const u = clock - laps * period;
    const lapDist = laps * distAcc;
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      if (u > leg.end && i < legs.length - 1) continue;
      if (u <= leg.dwellEnd - DWELL) break; // before this leg (numeric guard)
      if (u <= leg.dwellEnd) {
        out.s = leg.s0;
        out.speed = 0;
        out.dwelling = true;
        out.travelled = lapDist + leg.distBefore;
        return out;
      }
      const v = Math.min(1, (u - leg.dwellEnd) / leg.travel);
      const ease = (1 - Math.cos(Math.PI * v)) / 2;
      out.s = leg.s0 + leg.dist * ease;
      out.speed = ((leg.dist * Math.PI) / (2 * leg.travel)) * Math.sin(Math.PI * v);
      out.dwelling = false;
      out.travelled = lapDist + leg.distBefore + leg.dist * ease;
      return out;
    }
    out.s = legs[0].s0;
    out.speed = 0;
    out.dwelling = true;
    out.travelled = lapDist;
    return out;
  }

  // Each car's centre trails the engine's by its offset down the consist.
  const relOffsets: number[] = [];
  {
    let acc = 0;
    for (const car of cars) {
      relOffsets.push(acc + car.length / 2 - cars[0].length / 2);
      acc += car.length + COUPLER_GAP;
    }
  }

  // -------------------------------------------------------------------------
  // Pose
  // -------------------------------------------------------------------------

  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const unitScale = new THREE.Vector3(1, 1, 1);
  const euler = new THREE.Euler();
  const matrix = new THREE.Matrix4();
  const wheelLocal = new THREE.Matrix4();
  const wheelSpin = new THREE.Matrix4();
  const wheelMatrix = new THREE.Matrix4();
  const riderLocal = new THREE.Matrix4();
  const riderScale = new THREE.Matrix4();
  const riderMatrix = new THREE.Matrix4();
  const eyeLid = new THREE.Matrix4();
  const eyeMatrix = new THREE.Matrix4();
  const front: LoopSample = { x: 0, z: 0, hx: 0, hz: 0 };
  const rear: LoopSample = { x: 0, z: 0, hx: 0, hz: 0 };

  let railClock = 0;
  let blinkClock = 0;
  const engineBlinkPhase = blinkPhase(7);

  function pose(): void {
    trainAt(railClock, trainState);
    for (let j = 0; j < cars.length; j += 1) {
      const car = cars[j];
      const sCentre = trainState.s - relOffsets[j];
      // Two-point sampling at the bogie positions keeps the car chorded across
      // the corner arcs instead of tangent-kinking at its centre.
      const axle = car.length * 0.32;
      sampleLoop(sCentre + axle, front);
      sampleLoop(sCentre - axle, rear);
      let hx = front.x - rear.x;
      let hz = front.z - rear.z;
      const mag = Math.hypot(hx, hz) || 1;
      hx /= mag;
      hz /= mag;
      // Rigs face -Z: yaw that maps local -Z onto the heading.
      const yaw = Math.atan2(-hx, -hz);
      euler.set(0, yaw, 0);
      quaternion.setFromEuler(euler);
      position.set((front.x + rear.x) / 2, railY, (front.z + rear.z) / 2);
      matrix.compose(position, quaternion, unitScale);
      const inst = carInstances[j];
      batched.setMatrixAt(inst.body, matrix);
      if (outlineBatch) outlineBatch.setMatrixAt(inst.outlineBody, matrix);

      if (inst.eyes >= 0 && car.eyeAnchor) {
        const lid = blinkLid(blinkClock, engineBlinkPhase);
        eyeLid.makeScale(1, LID_FLOOR + (1 - LID_FLOOR) * lid, 1);
        eyeMatrix.copy(matrix).multiply(car.eyeAnchor).multiply(eyeLid);
        batched.setMatrixAt(inst.eyes, eyeMatrix);
        if (outlineBatch && inst.outlineEyes >= 0) outlineBatch.setMatrixAt(inst.outlineEyes, eyeMatrix);
      }

      // Forward is -Z, so rolling forward is a NEGATIVE rotation about local X.
      wheelSpin.makeRotationX(-(trainState.travelled % (Math.PI * 2000)) / car.wheelRadius);
      car.wheelSlots.forEach((slot, k) => {
        wheelLocal.makeTranslation(slot.x, slot.y, slot.z);
        wheelMatrix.copy(matrix).multiply(wheelLocal).multiply(wheelSpin);
        batched.setMatrixAt(inst.wheels[k], wheelMatrix);
        if (outlineBatch) outlineBatch.setMatrixAt(inst.outlineWheels[k], wheelMatrix);
      });
    }

    for (const seat of seats) {
      const inst = carInstances[seat.car];
      // Recompose the seat's car matrix cheaply from the stored body matrix.
      batched.getMatrixAt(inst.body, matrix);
      // Main's rider pool bakes ~1.0-tall figures; the coaches were authored
      // around smaller passengers, so the seat scale shrinks them to fit.
      riderLocal.makeRotationY(seat.slot.yaw ?? 0);
      riderScale.makeScale(seat.slot.scale, seat.slot.scale, seat.slot.scale);
      riderLocal.multiply(riderScale).setPosition(seat.slot.x, seat.slot.y, seat.slot.z);
      riderMatrix.copy(matrix).multiply(riderLocal);
      batched.setMatrixAt(seat.instance, riderMatrix);
      if (outlineBatch && seat.outlineInstance >= 0) outlineBatch.setMatrixAt(seat.outlineInstance, riderMatrix);
    }
  }

  pose();

  // -------------------------------------------------------------------------
  // Public surface
  // -------------------------------------------------------------------------

  let disposed = false;

  return {
    group,
    colliders,

    update(ctx: FrameContext): void {
      if (disposed) return;
      const reducedMotion = ctx.reducedMotion ?? false;
      const delta = ctx.paused ? 0 : ctx.delta;
      if (delta > 0 && !reducedMotion) {
        railClock += Math.min(delta, 0.1);
        blinkClock += delta;
      }
      pose();
      if (outlineMaterial) {
        const camera = ctx.camera as THREE.PerspectiveCamera;
        if (typeof camera.fov === 'number') {
          outlineMaterial.setPixelScale(
            pixelScaleFor(camera.fov, typeof window === 'undefined' ? 720 : window.innerHeight),
          );
        }
      }
    },

    diagnostics(): RailDiagnostics {
      trainAt(railClock, trainState);
      let triangles = staticTriangles;
      let batchedTriangles = 0;
      for (const id of carIds) batchedTriangles += id.triangles;
      for (const seat of seats) batchedTriangles += riderIds[seat.variant].triangles;
      triangles += outlineBatch ? batchedTriangles * 2 : batchedTriangles;
      return {
        stations: stations.length,
        cars: cars.length,
        riders: seats.length,
        speed: Math.round(trainState.speed * 100) / 100,
        dwelling: trainState.dwelling,
        drawCalls: outlineBatch ? 3 : 2,
        triangles: Math.round(triangles),
        outlined: outlineBatch !== null,
      };
    },

    stageDemo(): { x: number; z: number; look: { x: number; z: number } } {
      // Park the train mid-dwell at Berrybell (leg 0 starts there) and stand
      // on the lawn past the stair foot, looking back at the platform.
      railClock = DWELL * 0.5;
      pose();
      const st = stations[0];
      const stand = {
        x: st.x + st.ix * 15 + st.hx * 6,
        z: st.z + st.iz * 15 + st.hz * 6,
      };
      const look = { x: st.x + st.ix * PLATFORM_OFFSET, z: st.z + st.iz * PLATFORM_OFFSET };
      return { x: stand.x, z: stand.z, look };
    },

    dispose(): void {
      disposed = true;
      options.scene.remove(group);
      staticGeometry.dispose();
      batched.dispose();
      outlineBatch?.dispose();
      outlineMaterial?.dispose();
      material.dispose();
      ramp.dispose();
      for (const car of cars) {
        car.body.dispose();
        car.wheel.dispose();
        car.eyes?.dispose();
      }
      for (const variant of riders) variant.geometry.dispose();
    },
  };
}
