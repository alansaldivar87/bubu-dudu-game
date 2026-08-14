import * as THREE from 'three';
import {
  type Part,
  type SeatSlot,
  type VehicleFace,
  PAINT,
  at,
  box,
  cyl,
  face,
  merge,
  sphere,
  wheelGeometry,
} from './VehicleCatalog';

/**
 * The metro rolling stock — one cheerful engine and its open-window coaches,
 * authored from primitives with baked vertex colours exactly like the road
 * fleet in [VehicleCatalog.ts](./VehicleCatalog.ts).
 *
 * Conventions (match the fleet):
 *  - Forward is **-Z**; the engine's face sits on the nose.
 *  - RAIL level is y = 0: wheel centres at y = wheelRadius, body above. The
 *    RailSystem places car origins on the track deck, so the whole consist
 *    inherits the viaduct's height for free.
 *  - Chibi toy scale — a coach is 3.3 long against the fleet's 3.2 cars.
 *
 * Only the engine gets the shared blink-able face; coaches carry riders
 * instead (see `seatSlots` / `buildRiderVariants`), visible through a full
 * open window band — no glass, because glass at this scale just hides the
 * passengers, and seeing who's aboard is the whole point of a toy train.
 */

export interface TrainCarModel extends Partial<VehicleFace> {
  readonly id: string;
  /** Vertex-coloured body, forward -Z, rail contact at y = 0. */
  readonly body: THREE.BufferGeometry;
  readonly wheel: THREE.BufferGeometry;
  readonly wheelSlots: readonly { x: number; y: number; z: number }[];
  readonly wheelRadius: number;
  /** Rider positions (seat surface) in car-local space. */
  readonly seatSlots: readonly SeatSlot[];
  /** Coupler-to-coupler length along Z; consecutive cars sit this far apart. */
  readonly length: number;
}

const WHEEL_R = 0.2;
/** Floor height shared by both cars so the consist reads as one train. */
const FLOOR = 0.52;

/** The shared lower hull: floor slab, skirt stripe, and four rail wheels. */
function chassis(parts: Part[], length: number, bodyColor: number): void {
  at(parts, box(1.5, 0.3, length - 0.3, bodyColor), 0, FLOOR - 0.15, 0);
  at(parts, box(1.56, 0.1, length - 0.24, PAINT.coral), 0, FLOOR - 0.32, 0);
}

function railWheels(halfBase: number): { x: number; y: number; z: number }[] {
  const slots: { x: number; y: number; z: number }[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) slots.push({ x: sx * 0.62, y: WHEEL_R, z: sz * halfBase });
  return slots;
}

function minteryEngine(): TrainCarModel {
  const parts: Part[] = [];
  const LEN = 3.5;
  chassis(parts, LEN, PAINT.mint);
  // Cab at the rear: tall mint box with a cream roof curve.
  at(parts, box(1.5, 1.15, 1.35, PAINT.mint), 0, FLOOR + 0.55, 0.85);
  // `at()` composes T·R·S, so the squash is authored in LOCAL axes: local X
  // becomes world Y after the Z-rotation, giving a low 0.27-high cap.
  at(parts, cyl(0.78, 0.78, 1.4, 10, PAINT.cream), 0, FLOOR + 1.12, 0.85, new THREE.Euler(0, 0, Math.PI / 2), new THREE.Vector3(0.35, 1, 0.85));
  // Cab window band.
  at(parts, box(1.54, 0.4, 1.0, PAINT.glass), 0, FLOOR + 0.82, 0.85);
  // Boiler-ish rounded bonnet running to the nose.
  at(parts, cyl(0.62, 0.62, 1.9, 12, PAINT.mint), 0, FLOOR + 0.5, -0.6, new THREE.Euler(Math.PI / 2, 0, 0));
  at(parts, sphere(0.62, PAINT.mint, 12, 8), 0, FLOOR + 0.5, -1.55);
  // Golden dome and a stubby cream funnel with a coral lip.
  at(parts, sphere(0.22, PAINT.horn, 8, 6), 0, FLOOR + 1.16, -0.25);
  at(parts, cyl(0.18, 0.24, 0.42, 10, PAINT.cream), 0, FLOOR + 1.28, -1.0);
  at(parts, cyl(0.26, 0.26, 0.1, 10, PAINT.coral), 0, FLOOR + 1.5, -1.0);
  // Cowcatcher wedge under the nose.
  at(parts, box(1.3, 0.34, 0.5, PAINT.coral), 0, 0.24, -1.62, new THREE.Euler(-0.5, 0, 0));
  // The face on the smokebox front, pitched slightly up like the carrot's.
  const eyes = face(parts, FLOOR + 0.56, -2.02, 0.26, 0.82);
  return {
    id: 'mintery-engine', ...eyes,
    body: merge(parts), wheel: wheelGeometry(WHEEL_R, 0.18, PAINT.horn),
    wheelSlots: railWheels(1.15), wheelRadius: WHEEL_R,
    seatSlots: [{ x: 0, y: FLOOR + 0.16, z: 0.85, scale: 0.7 }],
    length: 3.9,
  };
}

function berryCoach(id: string, bodyColor: number, roofColor: number): TrainCarModel {
  const parts: Part[] = [];
  const LEN = 3.3;
  chassis(parts, LEN, bodyColor);
  // Low side walls with an OPEN window band above (pillars only), then the roof:
  // riders' heads sit in the gap, so a passing train reads as full of friends.
  at(parts, box(1.5, 0.42, LEN - 0.3, bodyColor), 0, FLOOR + 0.21, 0);
  for (const z of [-(LEN / 2) + 0.25, -0.55, 0.55, LEN / 2 - 0.25]) {
    for (const sx of [-1, 1]) at(parts, box(0.1, 0.62, 0.14, bodyColor), sx * 0.7, FLOOR + 0.72, z);
  }
  // End bulkheads close the band so the coach doesn't read as a raft.
  for (const sz of [-1, 1]) at(parts, box(1.5, 0.62, 0.14, bodyColor), 0, FLOOR + 0.72, sz * (LEN / 2 - 0.08));
  // Rounded roof with a little clerestory bump.
  // Local Z maps to world Y after the X-rotation (T·R·S), so squashing local Z
  // flattens the roof's height while local Y keeps the full coach length.
  at(parts, cyl(0.82, 0.82, LEN - 0.2, 12, roofColor), 0, FLOOR + 1.06, 0, new THREE.Euler(Math.PI / 2, 0, 0), new THREE.Vector3(1, 1, 0.42));
  at(parts, box(0.5, 0.12, LEN - 1.0, PAINT.cream), 0, FLOOR + 1.44, 0);
  // Bench hint under the riders.
  at(parts, box(1.2, 0.14, LEN - 0.7, PAINT.cream), 0, FLOOR + 0.36, 0);
  return {
    id,
    body: merge(parts), wheel: wheelGeometry(WHEEL_R, 0.18, PAINT.horn),
    wheelSlots: railWheels(1.05), wheelRadius: WHEEL_R,
    // Two rows of two, seat surface on the bench, heads in the window band.
    seatSlots: [
      { x: -0.36, y: FLOOR + 0.42, z: -0.72, scale: 0.7 },
      { x: 0.36, y: FLOOR + 0.42, z: -0.72, scale: 0.7 },
      { x: -0.36, y: FLOOR + 0.42, z: 0.42, scale: 0.7 },
      { x: 0.36, y: FLOOR + 0.42, z: 0.42, scale: 0.7 },
    ],
    length: 3.7,
  };
}

export interface TrainCatalog {
  readonly engine: TrainCarModel;
  readonly coaches: readonly TrainCarModel[];
}

export function buildTrainCatalog(): TrainCatalog {
  return {
    engine: minteryEngine(),
    coaches: [
      berryCoach('berry-coach', PAINT.liner, PAINT.cream),
      berryCoach('banana-coach', PAINT.banana, PAINT.mint),
    ],
  };
}
