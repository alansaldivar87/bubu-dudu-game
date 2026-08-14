import * as THREE from 'three';
import {
  type Part,
  type SeatSlot,
  type VehicleFace,
  PAINT,
  at,
  box,
  cone,
  cyl,
  face,
  merge,
  sphere,
} from './VehicleCatalog';

/**
 * Ambient sky traffic — a bumbling helicopter, a little high-wing plane and a
 * zippy skyjet, authored from primitives with baked vertex colours exactly
 * like the road fleet in [VehicleCatalog.ts](./VehicleCatalog.ts).
 *
 * Conventions:
 *  - Forward is **-Z**; every nose wears the shared face.
 *  - The FLIGHT origin is the body centre at y = 0 (no ground contact — the
 *    SkyTrafficSystem owns altitude), so a roll/pitch banks about the hull.
 *  - Cockpits are open-top wells with `seatSlots`, so the riders (see
 *    `buildRiderVariants`) are visible from the town below and beside.
 *
 * Spinning parts (rotor, prop) are separate geometries instanced per
 * `spinnerSlots` entry — same trick as the fleet's wheels, so the whole flight
 * shares one BatchedMesh and the spin is a per-instance matrix write.
 */

export interface SpinnerSlot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Spin axis in body space. */
  readonly axis: 'x' | 'y' | 'z';
  /** Uniform scale for reusing one geometry at two sizes (tail rotor). */
  readonly scale?: number;
  /** Spin rate multiplier (tail rotors whirr faster). */
  readonly rate?: number;
}

export interface AircraftModel extends VehicleFace {
  readonly id: string;
  /** Vertex-coloured hull, forward -Z, origin at the body centre. */
  readonly body: THREE.BufferGeometry;
  /** One spinnable geometry (rotor/prop), or null for the jet. */
  readonly spinner: THREE.BufferGeometry | null;
  readonly spinnerSlots: readonly SpinnerSlot[];
  readonly seatSlots: readonly SeatSlot[];
  /** Level cruising speed, m/s. */
  readonly cruise: number;
  /** Loop radius preference — the jet flies wide, the heli putters close. */
  readonly turnRadius: number;
}

/** A rounded 3-blade rotor: hub sphere + flattened blade boxes, axis +Y. */
function rotorGeometry(radius: number, color: number): THREE.BufferGeometry {
  const parts: Part[] = [];
  at(parts, sphere(0.14, PAINT.horn, 8, 6), 0, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * Math.PI * 2;
    at(
      parts,
      box(0.22, 0.045, radius, color),
      Math.sin(a) * (radius / 2), 0, Math.cos(a) * (radius / 2),
      new THREE.Euler(0, a, 0.06),
    );
  }
  return merge(parts);
}

/** A 2-blade nose propeller with a spinner cone, axis +Z (nose axis). */
function propGeometry(radius: number, color: number): THREE.BufferGeometry {
  const parts: Part[] = [];
  at(parts, cone(0.14, 0.26, 8, PAINT.horn), 0, 0, -0.1, new THREE.Euler(-Math.PI / 2, 0, 0));
  for (const side of [-1, 1]) {
    at(parts, box(0.16, radius, 0.05, color), 0, side * (radius / 2), 0.04, new THREE.Euler(0, 0, side * 0.1));
  }
  return merge(parts);
}

function bumbleCopter(): AircraftModel {
  const parts: Part[] = [];
  // Plump coral cabin, open on top: shell, floor, and a windscreen lip.
  at(parts, sphere(0.85, PAINT.coral, 14, 10), 0, 0, 0, undefined, new THREE.Vector3(1, 0.88, 1.15));
  // Open cockpit well: cream inner tub sunk into the top rear.
  at(parts, cyl(0.52, 0.58, 0.34, 12, PAINT.cream), 0, 0.52, 0.18);
  // Windscreen: glass wedge ahead of the well.
  at(parts, box(0.86, 0.3, 0.1, PAINT.glass), 0, 0.62, -0.42, new THREE.Euler(0.5, 0, 0));
  // Tail boom, fin and a banana-yellow tail bumper.
  at(parts, cyl(0.16, 0.24, 1.5, 10, PAINT.coral), 0, 0.12, 1.5, new THREE.Euler(Math.PI / 2, 0, 0));
  at(parts, box(0.08, 0.5, 0.42, PAINT.banana), 0, 0.42, 2.2);
  // Skids on struts.
  for (const side of [-1, 1]) {
    at(parts, cyl(0.05, 0.05, 2.0, 8, PAINT.cream), side * 0.55, -0.85, 0, new THREE.Euler(Math.PI / 2, 0, 0));
    for (const z of [-0.5, 0.5]) {
      at(parts, cyl(0.04, 0.04, 0.45, 6, PAINT.cream), side * 0.5, -0.62, z, new THREE.Euler(0, 0, side * 0.35));
    }
  }
  // Rotor mast.
  at(parts, cyl(0.08, 0.1, 0.35, 8, PAINT.smile), 0, 0.88, -0.1);
  const eyes = face(parts, 0.05, -0.94, 0.3, 1.0, -0.15);
  return {
    id: 'bumble-copter', ...eyes,
    body: merge(parts),
    spinner: rotorGeometry(1.5, PAINT.cream),
    spinnerSlots: [
      { x: 0, y: 1.1, z: -0.1, axis: 'y' },
      { x: -0.12, y: 0.42, z: 2.2, axis: 'x', scale: 0.24, rate: 2.6 },
    ],
    seatSlots: [
      { x: -0.24, y: 0.42, z: 0.18, scale: 0.7 },
      { x: 0.26, y: 0.42, z: 0.3, scale: 0.7 },
    ],
    cruise: 4.2,
    turnRadius: 24,
  };
}

function puddleJumper(): AircraftModel {
  const parts: Part[] = [];
  // Stubby banana fuselage with a cream belly.
  at(parts, cyl(0.55, 0.55, 2.0, 12, PAINT.banana), 0, 0, -0.2, new THREE.Euler(Math.PI / 2, 0, 0));
  at(parts, sphere(0.55, PAINT.banana, 12, 8), 0, 0, -1.2);
  at(parts, cyl(0.42, 0.55, 1.0, 12, PAINT.banana), 0, 0, 1.3, new THREE.Euler(Math.PI / 2, 0, 0));
  at(parts, box(1.0, 0.16, 1.8, PAINT.cream), 0, -0.5, -0.2);
  // Open tandem cockpit: two wells cut as cream tubs proud of the spine.
  at(parts, cyl(0.34, 0.38, 0.3, 10, PAINT.cream), 0, 0.5, 0.05);
  at(parts, cyl(0.34, 0.38, 0.3, 10, PAINT.cream), 0, 0.5, 0.85);
  at(parts, box(0.62, 0.24, 0.08, PAINT.glass), 0, 0.6, -0.38, new THREE.Euler(0.45, 0, 0));
  // High wing over the cockpit on mint struts, coral tips.
  at(parts, box(3.4, 0.1, 0.85, PAINT.mint), 0, 0.78, 0.1);
  for (const side of [-1, 1]) {
    at(parts, box(0.4, 0.1, 0.85, PAINT.coral), side * 1.9, 0.78, 0.1);
    at(parts, cyl(0.04, 0.04, 0.7, 6, PAINT.cream), side * 0.85, 0.35, 0.1, new THREE.Euler(0, 0, side * 0.5));
  }
  // Tail: fin + stabiliser.
  at(parts, box(0.08, 0.6, 0.5, PAINT.coral), 0, 0.5, 1.65);
  at(parts, box(1.3, 0.08, 0.45, PAINT.mint), 0, 0.3, 1.65);
  // Fixed gear with cute wheel spats.
  for (const side of [-1, 1]) {
    at(parts, cyl(0.04, 0.04, 0.5, 6, PAINT.smile), side * 0.35, -0.7, -0.3, new THREE.Euler(0, 0, side * 0.5));
    at(parts, sphere(0.18, PAINT.coral, 8, 6), side * 0.46, -0.92, -0.3, undefined, new THREE.Vector3(0.55, 1, 1.2));
  }
  const eyes = face(parts, 0.1, -1.62, 0.26, 0.85);
  return {
    id: 'puddle-jumper', ...eyes,
    body: merge(parts),
    spinner: propGeometry(0.95, PAINT.coral),
    spinnerSlots: [{ x: 0, y: 0, z: -1.78, axis: 'z' }],
    seatSlots: [
      { x: 0, y: 0.44, z: 0.05, scale: 0.7 },
      { x: 0, y: 0.44, z: 0.85, scale: 0.7 },
    ],
    cruise: 7.0,
    turnRadius: 38,
  };
}

function zoomJet(): AircraftModel {
  const parts: Part[] = [];
  // Sleek mint teardrop hull.
  at(parts, sphere(1, PAINT.mint, 14, 10), 0, 0, 0.2, undefined, new THREE.Vector3(0.55, 0.5, 1.9));
  // Open canopy notch with a cream tub (single pilot, visible).
  at(parts, cyl(0.32, 0.36, 0.28, 10, PAINT.cream), 0, 0.4, 0.1);
  at(parts, box(0.56, 0.22, 0.08, PAINT.glass), 0, 0.52, -0.3, new THREE.Euler(0.5, 0, 0));
  // Swept delta wings with rainbow tip stripes.
  for (const side of [-1, 1]) {
    at(parts, box(1.5, 0.08, 0.9, PAINT.cream), side * 0.95, -0.08, 0.75, new THREE.Euler(0, side * 0.55, 0));
    at(parts, box(0.34, 0.09, 0.7, PAINT.rainbow[side > 0 ? 0 : 4]), side * 1.52, -0.08, 1.02, new THREE.Euler(0, side * 0.55, 0));
  }
  // Twin canted tail fins and two round coral exhausts.
  for (const side of [-1, 1]) {
    at(parts, box(0.07, 0.55, 0.55, PAINT.coral), side * 0.35, 0.4, 1.75, new THREE.Euler(0, 0, side * -0.35));
    at(parts, cyl(0.16, 0.2, 0.3, 10, PAINT.coral), side * 0.2, 0, 2.05, new THREE.Euler(Math.PI / 2, 0, 0));
  }
  // Belly strake keeps the silhouette jet-like from below.
  at(parts, box(0.1, 0.24, 1.0, PAINT.mint), 0, -0.32, 1.2);
  const eyes = face(parts, 0.12, -1.44, 0.24, 0.8, -0.2);
  return {
    id: 'zoom-jet', ...eyes,
    body: merge(parts),
    spinner: null,
    spinnerSlots: [],
    seatSlots: [{ x: 0, y: 0.34, z: 0.1, scale: 0.7 }],
    cruise: 12.0,
    turnRadius: 60,
  };
}

/** Spawn-rotation order: one of each before any repeats. */
export function buildAircraftCatalog(): AircraftModel[] {
  return [bumbleCopter(), puddleJumper(), zoomJet()];
}
