import * as THREE from 'three';
import type { FrameContext } from '../core/types';
import { createSeededRandom } from '../utils/random';
import { cityParkRect } from '../world/RoadNetwork';
import { CITY } from '../world/worldMap';
import { buildAircraftCatalog, type AircraftModel, type SpinnerSlot } from '../vehicles/AircraftCatalog';
import { buildRiderVariants } from '../vehicles/VehicleCatalog';
import { createOutlineMaterial, pixelScaleFor } from '../world/outline/OutlineMaterial';
import { bakeOutlineNormals } from '../world/outline/outlineNormals';
import { markNoOutline } from '../world/outline/outlineTags';
import { LID_FLOOR, blinkLid, blinkPhase } from '../characters/blink';

/**
 * Ambient sky traffic: the three aircraft from
 * [AircraftCatalog.ts](../vehicles/AircraftCatalog.ts) on seeded, looping
 * circles above the town, pilots and passengers visible in the open cockpits.
 *
 * Flight model: each craft flies a fixed CIRCLE — centre, radius and altitude
 * chosen once at construction — banked into the turn, with a slow altitude bob.
 * A circle is the honest choice here: it is closed-form in the clock (freeze
 * and pause hold the exact pose), it never needs collision or terrain logic
 * beyond one altitude survey, and from the ground a distant circling plane is
 * indistinguishable from one "going somewhere". Altitude = the highest ground
 * sampled under the craft's own circle + its band, so nothing ever clips a
 * hill, and the three bands are stacked (heli lowest, jet highest) so the
 * routes can cross in plan view without ever meeting in the air.
 *
 * Rendering matches `TrafficSystem`: one BatchedMesh (hulls + spinners + eyes
 * + riders), one mirrored ink batch, two draw calls total. Rotor and propeller
 * spin is a per-instance matrix write against a clock that only advances while
 * the sim runs.
 *
 * Determinism: `createSeededRandom(seed + 23029)` casts the riders and phases;
 * everything else is closed-form. Own stream: traffic 9091, npcs 13513,
 * critters 15715, birds 19919, farm 7717, rail 21023, sky 23029.
 */

const SKY_STREAM_OFFSET = 23029;

/** Radians of bank feel wrong beyond ~0.35 at toy scale. */
interface CircuitDef {
  /** Circle centre offset source, resolved at construction. */
  readonly r: number;
  /** Altitude band above the highest ground under the circle. */
  readonly band: number;
  /** +1 = counter-clockwise seen from above (a increasing), -1 = clockwise. */
  readonly dir: 1 | -1;
  readonly bank: number;
}

const CIRCUITS: readonly CircuitDef[] = [
  { r: 42, band: 14, dir: 1, bank: 0.1 }, // bumble-copter puttering over the park
  { r: 85, band: 24, dir: -1, bank: 0.22 }, // puddle-jumper lapping the town
  { r: 140, band: 34, dir: 1, bank: 0.3 }, // zoom-jet on the wide tour
];

export interface SkyTrafficSystemOptions {
  scene: THREE.Object3D;
  ground: (x: number, z: number) => number;
  seed: number;
  mobile: boolean;
  outline?: boolean;
}

export interface SkyTrafficDiagnostics {
  craft: number;
  riders: number;
  drawCalls: number;
  triangles: number;
  outlined: boolean;
}

export interface SkyTrafficSystem {
  readonly group: THREE.Group;
  update(ctx: FrameContext): void;
  diagnostics(): SkyTrafficDiagnostics;
  /**
   * Deterministically snaps every craft to the point of its circle nearest the
   * park, so all three share one frame, and returns a ground stand + look.
   * Backs `setState('sky-demo')`.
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

export function createSkyTrafficSystem(options: SkyTrafficSystemOptions): SkyTrafficSystem {
  const { ground } = options;
  const rng = createSeededRandom(options.seed + SKY_STREAM_OFFSET);
  const catalog = buildAircraftCatalog();
  const riders = buildRiderVariants();

  const park = cityParkRect();
  const parkCx = park ? (park.x0 + park.x1) / 2 : CITY.centerX;
  const parkCz = park ? (park.z0 + park.z1) / 2 : CITY.centerZ;

  // Circle centres: the heli owns the park (offset so a staged frame is never
  // dead-centre degenerate), the plane laps the town core, the jet takes the
  // wide countryside ring between them and the world edge.
  const centres: readonly { x: number; z: number }[] = [
    { x: parkCx + 10, z: parkCz + 6 },
    { x: CITY.centerX + 20, z: CITY.centerZ + 10 },
    { x: -50, z: -70 },
  ];

  interface Craft {
    readonly model: AircraftModel;
    readonly cx: number;
    readonly cz: number;
    readonly r: number;
    readonly dir: 1 | -1;
    readonly bank: number;
    readonly altitude: number;
    phase: number;
    readonly bobPhase: number;
    readonly blinkPhase: number;
    readonly bodyInstance: number;
    readonly eyeInstance: number;
    readonly spinnerInstances: readonly number[];
    readonly outlineBody: number;
    readonly outlineEyes: number;
    readonly outlineSpinners: readonly number[];
  }

  // ---------------------------------------------------------------------------
  // One BatchedMesh for the whole flight (+ ink mirror), TrafficSystem-style.
  // ---------------------------------------------------------------------------

  interface Seat {
    readonly craft: number;
    readonly slot: { x: number; y: number; z: number; scale: number; yaw?: number };
    readonly variant: number;
    instance: number;
    outlineInstance: number;
  }
  const seats: Seat[] = [];
  catalog.forEach((model, craftIndex) => {
    model.seatSlots.forEach((slot, seatIndex) => {
      // The pilot's seat is always filled; extra seats at 80%.
      const occupied = seatIndex === 0 || rng() < 0.8;
      const variant = Math.floor(rng() * riders.length);
      if (occupied) seats.push({ craft: craftIndex, slot, variant, instance: -1, outlineInstance: -1 });
    });
  });

  let vertexBudget = 0;
  let indexBudget = 0;
  const addBudget = (geometry: THREE.BufferGeometry): void => {
    vertexBudget += geometry.getAttribute('position').count;
    indexBudget += geometry.getIndex()!.count;
  };
  for (const model of catalog) {
    addBudget(model.body);
    addBudget(model.eyes);
    if (model.spinner) addBudget(model.spinner);
  }
  for (const variant of riders) addBudget(variant.geometry);
  const maxInstances =
    catalog.reduce((sum, model) => sum + 2 + model.spinnerSlots.length, 0) + seats.length;

  const ramp = createToonRamp();
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: ramp, fog: true });
  const batched = new THREE.BatchedMesh(maxInstances, vertexBudget, indexBudget, material);
  batched.name = 'sky-traffic';
  batched.castShadow = true;
  batched.receiveShadow = false;

  const modelIds = catalog.map((model) => ({
    body: batched.addGeometry(model.body),
    eyes: batched.addGeometry(model.eyes),
    spinner: model.spinner ? batched.addGeometry(model.spinner) : -1,
    triangles:
      (model.body.getIndex()!.count +
        model.eyes.getIndex()!.count +
        (model.spinner ? model.spinner.getIndex()!.count * model.spinnerSlots.length : 0)) /
      3,
  }));
  const riderIds = riders.map((variant) => ({
    id: batched.addGeometry(variant.geometry),
    triangles: variant.geometry.getIndex()!.count / 3,
  }));

  const outlineEnabled = options.outline ?? true;
  const outlineMaterial = outlineEnabled ? createOutlineMaterial() : null;
  let outlineBatch: THREE.BatchedMesh | null = null;
  let outlineModelIds: readonly { body: number; eyes: number; spinner: number }[] = [];
  let outlineRiderIds: readonly number[] = [];
  if (outlineMaterial) {
    outlineBatch = new THREE.BatchedMesh(maxInstances, vertexBudget, indexBudget, outlineMaterial.material);
    outlineBatch.name = 'sky-traffic-outline';
    outlineBatch.castShadow = false;
    outlineBatch.receiveShadow = false;
    outlineModelIds = catalog.map((model) => {
      const body = model.body.clone();
      const eyes = model.eyes.clone();
      bakeOutlineNormals(body);
      bakeOutlineNormals(eyes);
      let spinner = -1;
      if (model.spinner) {
        const clone = model.spinner.clone();
        bakeOutlineNormals(clone);
        spinner = outlineBatch!.addGeometry(clone);
      }
      return { body: outlineBatch!.addGeometry(body), eyes: outlineBatch!.addGeometry(eyes), spinner };
    });
    outlineRiderIds = riders.map((variant) => {
      const clone = variant.geometry.clone();
      bakeOutlineNormals(clone);
      return outlineBatch!.addGeometry(clone);
    });
  }

  // Altitude survey + craft construction. Phases are seeded so the three craft
  // start scattered around their circles rather than lined up.
  const crafts: Craft[] = catalog.map((model, i) => {
    const circuit = CIRCUITS[i];
    const centre = centres[i];
    let crest = -Infinity;
    for (let k = 0; k < 16; k += 1) {
      const a = (k / 16) * Math.PI * 2;
      crest = Math.max(crest, ground(centre.x + circuit.r * Math.cos(a), centre.z + circuit.r * Math.sin(a)));
    }
    crest = Math.max(crest, ground(centre.x, centre.z));
    const ids = modelIds[i];
    const inkIds = outlineBatch ? outlineModelIds[i] : null;
    return {
      model,
      cx: centre.x,
      cz: centre.z,
      r: circuit.r,
      dir: circuit.dir,
      bank: circuit.bank,
      altitude: crest + circuit.band,
      phase: rng() * Math.PI * 2,
      bobPhase: rng() * Math.PI * 2,
      blinkPhase: blinkPhase(20 + i),
      bodyInstance: batched.addInstance(ids.body),
      eyeInstance: batched.addInstance(ids.eyes),
      spinnerInstances: model.spinnerSlots.map(() => batched.addInstance(ids.spinner)),
      outlineBody: inkIds ? outlineBatch!.addInstance(inkIds.body) : -1,
      outlineEyes: inkIds ? outlineBatch!.addInstance(inkIds.eyes) : -1,
      outlineSpinners: inkIds ? model.spinnerSlots.map(() => outlineBatch!.addInstance(inkIds.spinner)) : [],
    };
  });
  for (const seat of seats) {
    seat.instance = batched.addInstance(riderIds[seat.variant].id);
    seat.outlineInstance = outlineBatch ? outlineBatch.addInstance(outlineRiderIds[seat.variant]) : -1;
  }

  const group = new THREE.Group();
  group.name = 'sky-traffic';
  group.add(batched);
  if (outlineBatch) group.add(outlineBatch);
  // Everything in this group is a self-inking batch; keep WorldOutlines out.
  markNoOutline(group);
  options.scene.add(group);

  // ---------------------------------------------------------------------------
  // Pose: closed-form circle flight.
  // ---------------------------------------------------------------------------

  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const unitScale = new THREE.Vector3(1, 1, 1);
  const euler = new THREE.Euler();
  const matrix = new THREE.Matrix4();
  const partLocal = new THREE.Matrix4();
  const partSpin = new THREE.Matrix4();
  const partScale = new THREE.Matrix4();
  const partMatrix = new THREE.Matrix4();
  const eyeLid = new THREE.Matrix4();
  const eyeMatrix = new THREE.Matrix4();

  let skyClock = 0;
  let blinkClock = 0;

  function spinnerRotation(out: THREE.Matrix4, slot: SpinnerSlot, angle: number): void {
    if (slot.axis === 'x') out.makeRotationX(angle);
    else if (slot.axis === 'y') out.makeRotationY(angle);
    else out.makeRotationZ(angle);
  }

  function craftPosition(craft: Craft, clock: number): { a: number; x: number; z: number } {
    const a = craft.phase + (craft.dir * clock * craft.model.cruise) / craft.r;
    return { a, x: craft.cx + craft.r * Math.cos(a), z: craft.cz + craft.r * Math.sin(a) };
  }

  function pose(reducedMotion: boolean): void {
    for (const craft of crafts) {
      const { a, x, z } = craftPosition(craft, skyClock);
      // Tangent of the circle in the direction of travel.
      const hx = -Math.sin(a) * craft.dir;
      const hz = Math.cos(a) * craft.dir;
      // Rigs face -Z: yaw that maps local -Z onto the heading. Roll banks INTO
      // the turn (the circle centre), which for dir=+1 is the craft's right.
      const yaw = Math.atan2(-hx, -hz);
      const roll = -craft.dir * craft.bank;
      const bob = reducedMotion ? 0 : 0.5 * Math.sin(skyClock * 1.1 + craft.bobPhase);
      euler.set(0, yaw, roll, 'YXZ');
      quaternion.setFromEuler(euler);
      position.set(x, craft.altitude + bob, z);
      matrix.compose(position, quaternion, unitScale);
      batched.setMatrixAt(craft.bodyInstance, matrix);
      if (outlineBatch) outlineBatch.setMatrixAt(craft.outlineBody, matrix);

      const lid = blinkLid(blinkClock, craft.blinkPhase);
      eyeLid.makeScale(1, LID_FLOOR + (1 - LID_FLOOR) * lid, 1);
      eyeMatrix.copy(matrix).multiply(craft.model.eyeAnchor).multiply(eyeLid);
      batched.setMatrixAt(craft.eyeInstance, eyeMatrix);
      if (outlineBatch) outlineBatch.setMatrixAt(craft.outlineEyes, eyeMatrix);

      craft.model.spinnerSlots.forEach((slot, k) => {
        const angle = skyClock * 14 * (slot.rate ?? 1);
        spinnerRotation(partSpin, slot, angle);
        partLocal.makeTranslation(slot.x, slot.y, slot.z).multiply(partSpin);
        if (slot.scale !== undefined) {
          partScale.makeScale(slot.scale, slot.scale, slot.scale);
          partLocal.multiply(partScale);
        }
        partMatrix.copy(matrix).multiply(partLocal);
        batched.setMatrixAt(craft.spinnerInstances[k], partMatrix);
        if (outlineBatch) outlineBatch.setMatrixAt(craft.outlineSpinners[k], partMatrix);
      });
    }

    for (const seat of seats) {
      const craft = crafts[seat.craft];
      batched.getMatrixAt(craft.bodyInstance, matrix);
      partLocal.makeRotationY(seat.slot.yaw ?? 0);
      partScale.makeScale(seat.slot.scale, seat.slot.scale, seat.slot.scale);
      partLocal.multiply(partScale).setPosition(seat.slot.x, seat.slot.y, seat.slot.z);
      partMatrix.copy(matrix).multiply(partLocal);
      batched.setMatrixAt(seat.instance, partMatrix);
      if (outlineBatch && seat.outlineInstance >= 0) outlineBatch.setMatrixAt(seat.outlineInstance, partMatrix);
    }
  }

  pose(true);

  // ---------------------------------------------------------------------------
  // Public surface
  // ---------------------------------------------------------------------------

  let disposed = false;

  return {
    group,

    update(ctx: FrameContext): void {
      if (disposed) return;
      const reducedMotion = ctx.reducedMotion ?? false;
      const delta = ctx.paused ? 0 : ctx.delta;
      if (delta > 0 && !reducedMotion) {
        skyClock += Math.min(delta, 0.1);
        blinkClock += delta;
      }
      pose(reducedMotion);
      if (outlineMaterial) {
        const camera = ctx.camera as THREE.PerspectiveCamera;
        if (typeof camera.fov === 'number') {
          outlineMaterial.setPixelScale(
            pixelScaleFor(camera.fov, typeof window === 'undefined' ? 720 : window.innerHeight),
          );
        }
      }
    },

    diagnostics(): SkyTrafficDiagnostics {
      let triangles = 0;
      for (const id of modelIds) triangles += id.triangles;
      for (const seat of seats) triangles += riderIds[seat.variant].triangles;
      return {
        craft: crafts.length,
        riders: seats.length,
        drawCalls: outlineBatch ? 2 : 1,
        triangles: Math.round(outlineBatch ? triangles * 2 : triangles),
        outlined: outlineBatch !== null,
      };
    },

    stageDemo(): { x: number; z: number; look: { x: number; z: number } } {
      // Snap each craft to the point of its circle nearest the park centre, so
      // one frame catches all three stacked at their different altitudes.
      for (const craft of crafts) {
        const toPark = Math.atan2(parkCz - craft.cz, parkCx - craft.cx);
        craft.phase = toPark - (craft.dir * skyClock * craft.model.cruise) / craft.r;
      }
      pose(true);
      const heli = craftPosition(crafts[0], skyClock);
      const plane = craftPosition(crafts[1], skyClock);
      let dx = heli.x - plane.x;
      let dz = heli.z - plane.z;
      const mag = Math.hypot(dx, dz) || 1;
      dx /= mag;
      dz /= mag;
      // Stand back-lit: heli in the near field, plane and jet behind it.
      return { x: heli.x + dx * 24, z: heli.z + dz * 24, look: { x: heli.x, z: heli.z } };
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
        model.eyes.dispose();
        model.spinner?.dispose();
      }
      for (const variant of riders) variant.geometry.dispose();
    },
  };
}
