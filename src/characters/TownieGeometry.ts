/**
 * The townsperson, in one place.
 *
 * There used to be two: `NpcDirector`'s instanced crowd, and a hand-rolled
 * lookalike in `VehicleCatalog.riderFigure` that guessed at the same look with
 * its own numbers — different head radius, sphere eyeballs instead of the
 * crowd's flat discs, its own ear table. A rider therefore never matched the
 * townsperson standing next to the car, and could not be fixed by nudging, only
 * by deleting one of the two implementations.
 *
 * This module IS the townsperson. It owns the spec (every proportion below) and
 * both ways of building it:
 *
 *   - `NpcDirector` imports the spec and lays the parts out itself, because the
 *     crowd needs per-instance shader attributes (ear morph, motion groups,
 *     colour slots) that a baked geometry cannot carry.
 *   - `buildTownieGeometry` bakes ONE townsperson to a static vertex-coloured
 *     geometry, for anywhere a shader-driven instance is the wrong tool — a
 *     rider bolted into a vehicle's BatchedMesh, a portrait, an editor preview.
 *
 * Both read the same constants, so a proportion change lands on the whole cast
 * at once. Nothing here may fork them again.
 */

import * as THREE from 'three';

import type { NpcAppearance } from './NpcAppearance';
import { createPlushieGeometry } from './plushieGeometry';

// ---------------------------------------------------------------------------
// The spec
//
// Formerly private to `NpcDirector`. The comments are its, kept verbatim where
// they explain WHY a number is what it is.
// ---------------------------------------------------------------------------

/** Head width : height. Bubu is 1.20, Dudu 1.25 — townsfolk stay just under. */
export const HEAD_ASPECT = 1.18;
export const HH = 1 / HEAD_ASPECT;

export const HEAD_RADIUS = 0.5;
export const HEAD_DEPTH = 0.91;
export const HEAD_LUMPS = 5;
export const HEAD_LUMP_AMPLITUDE = 0.03;
/** Cheek line, verbatim from `ChibiRig`'s head params. */
export const HEAD_BULGE = { latitude: 0.62, amplitude: 0.05, sigma: 0.18 } as const;
export const CHIN_FLATTEN = { fromLatitude: 0.75, yScale: 0.8 } as const;

export const BODY_LUMPS = 4;
export const BODY_LUMP_AMPLITUDE = 0.035;
export const BODY = {
  width: 0.7,
  height: 0.78 * HH,
  depth: 0.63,
  widestLatitude: 0.66,
  bulge: 0.04,
} as const;
export const BODY_RADIUS = BODY.width / 2;
/** `ChibiRig`: semiY * (1 + bottomHemisphereYScale) = target height. */
export const BODY_SEMI_Y = BODY.height / 1.8;
export const BODY_CENTER_Y = BODY_SEMI_Y * 0.8;
export const BODY_TOP = BODY_CENTER_Y + BODY_SEMI_Y;

export const ARM = { length: 0.27, radius: 0.092, splayDegrees: 42 } as const;
/** Local +Y of the arm ellipsoid rolled to this angle becomes the arm axis. */
export const ARM_ANGLE = THREE.MathUtils.degToRad(90 + ARM.splayDegrees);
export const ARM_AXIS_X = Math.sin(ARM_ANGLE);
export const ARM_AXIS_Y = Math.cos(ARM_ANGLE);
/** Attach point on the body's widest latitude (§10.1), = the arm's midpoint. */
export const ARM_MID_X = BODY_RADIUS - ARM.radius * 0.15;
export const ARM_MID_Y = BODY_TOP - 0.28 * BODY.height;
/** Shoulder joint: half an arm back up the arm axis from the midpoint. */
export const ARM_PIVOT_X = ARM_MID_X - ARM_AXIS_X * ARM.length * 0.5;
export const ARM_PIVOT_Y = ARM_MID_Y - ARM_AXIS_Y * ARM.length * 0.5;

export const LEG = { length: 0.21 * HH, radius: 0.072, x: 0.2, tiltDegrees: 10 } as const;
export const LEG_HALF = LEG.length * 0.5 + LEG.radius;
export const HIP_Y = LEG_HALF * 1.92;

export const HEAD_OVERLAP = 0.2;
export const HEAD_BASE_Y = BODY_TOP - HEAD_OVERLAP * HH + HH / 2;

export const P = {
  headRx: HEAD_RADIUS,
  headRy: HEAD_RADIUS * HH,
  headRz: HEAD_RADIUS * HEAD_DEPTH,
  headY: HEAD_BASE_Y,
  bodyY: BODY_CENTER_Y,
  bodyRx: BODY_RADIUS,
  bodyRy: BODY_SEMI_Y,
  bodyRz: BODY_RADIUS * (BODY.depth / BODY.width),
  earPivotX: 0.36,
  earPivotY: HEAD_BASE_Y + 0.44 * HH,
  earD: 0.26,
  tailY: BODY_CENTER_Y + BODY_SEMI_Y * 0.15,
  tailZ: BODY_RADIUS * (BODY.depth / BODY.width) * 1.16,
  tailD: 0.15,
  /**
   * Rotation centre for the head chain. `ChibiRig` rolls `this.head` about its
   * own origin — the head centre — and the ears ride along as children, so the
   * NPC pivot is the head centre too, not the fake neck it used to be.
   */
  headPivot: [0, HEAD_BASE_Y, 0] as const,
  /** `ChibiRig` scales `bodyGroup` about the floor; legs are outside it. */
  torsoPivot: [0, 0, 0] as const,
} as const;

/**
 * Skull crown at sizeScale 1: 1.339. Times §10.2's 0.85-0.95 that is
 * 1.138-1.272, against Bubu's 1.317 and Dudu's 1.436 — heroes stay tallest.
 */
export const CROWN_Y = P.headY + P.headRy;

/**
 * The blob seed. One geometry serves the whole crowd, so this is a constant
 * rather than per-NPC: the lumps are the plushie's *fabric*, and every
 * silhouette difference the cast has is a per-instance attribute instead.
 */
export const TOWNIE_BLOB_SEED = 41;

// ---------------------------------------------------------------------------
// Shared placement helpers
// ---------------------------------------------------------------------------

const scratchMatrix = new THREE.Matrix4();
const scratchPosition = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchScale = new THREE.Vector3();
const scratchNormal = new THREE.Vector3();
const FORWARD_Z = new THREE.Vector3(0, 0, 1);

export function place(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.identity(),
    scratchScale.set(sx, sy, sz),
  );
}

export function placeRot(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  axis: THREE.Vector3,
  angle: number,
): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.setFromAxisAngle(axis, angle),
    scratchScale.set(sx, sy, sz),
  );
}

export interface Decal {
  readonly matrix: THREE.Matrix4;
  readonly pivot: readonly [number, number, number];
}

/**
 * Project a face decal onto the head and orient it along the surface normal, so
 * blush wraps onto the cheek in 3/4 view instead of floating as a billboard.
 * (`CharacterRig` learned this the hard way — see its blush comment.)
 *
 * `latitude` is measured crown (0) -> chin (1), the same axis `ChibiRig` places
 * eyes/mouth/blush on, so the two rigs can share literal spec numbers. The head
 * is a plushie BLOB, not the bare ellipsoid this used to solve against: the
 * cheek bulge is reproduced here (identical latitude/sigma) and `lift` clears
 * the lump amplitude, or a decal sinks into the cheek exactly where the blush
 * belongs.
 */
export function faceDecal(
  dx: number,
  latitude: number,
  width: number,
  height: number,
  lift = 0.018,
): Decal {
  const u = dx / P.headRx;
  const v = 1 - 2 * latitude;
  const w = Math.sqrt(Math.max(0.05, 1 - u * u - v * v));
  const offset = (latitude - HEAD_BULGE.latitude) / HEAD_BULGE.sigma;
  const widen = 1 + HEAD_BULGE.amplitude * Math.exp(-0.5 * offset * offset);
  const x = P.headRx * u * widen;
  const y = P.headRy * v;
  const z = -P.headRz * w * widen;
  scratchNormal
    .set(x / (P.headRx * P.headRx), y / (P.headRy * P.headRy), z / (P.headRz * P.headRz))
    .normalize();
  const pivot: [number, number, number] = [
    x + scratchNormal.x * lift,
    P.headY + y + scratchNormal.y * lift,
    z + scratchNormal.z * lift,
  ];
  scratchQuaternion.setFromUnitVectors(FORWARD_Z, scratchNormal);
  const matrix = scratchMatrix.compose(
    scratchPosition.set(pivot[0], pivot[1], pivot[2]),
    scratchQuaternion,
    scratchScale.set(width, height, 1),
  );
  return { matrix, pivot };
}

/** The head blob. Segment counts are the caller's LOD choice. */
export function createTownieHead(widthSegments: number, heightSegments: number): THREE.BufferGeometry {
  return createPlushieGeometry({
    radius: HEAD_RADIUS,
    scale: { x: 1, y: HH, z: HEAD_DEPTH },
    lumps: HEAD_LUMPS,
    amplitude: HEAD_LUMP_AMPLITUDE,
    seed: TOWNIE_BLOB_SEED + 1,
    bulge: HEAD_BULGE,
    capFlatten: CHIN_FLATTEN,
    widthSegments,
    heightSegments,
  });
}

/** The body blob: pear beanbag, flat-bottomed, hips wider than shoulders. */
export function createTownieBody(widthSegments: number, heightSegments: number): THREE.BufferGeometry {
  return createPlushieGeometry({
    radius: BODY_RADIUS,
    scale: { x: 1, y: BODY_SEMI_Y / BODY_RADIUS, z: BODY.depth / BODY.width },
    lumps: BODY_LUMPS,
    amplitude: BODY_LUMP_AMPLITUDE,
    seed: TOWNIE_BLOB_SEED,
    bulge: { latitude: BODY.widestLatitude, amplitude: BODY.bulge, sigma: 0.22 },
    bottomHemisphereYScale: 0.8,
    flattenBottom: 0.12,
    widthSegments,
    heightSegments,
  });
}

// ---------------------------------------------------------------------------
// The baked build
// ---------------------------------------------------------------------------

/**
 * `seated` folds the legs forward and drops the arms onto an imaginary wheel;
 * everything above the hips is identical to `standing`. It is a pose, not a
 * different character — that distinction is the whole point of this module.
 */
export type TowniePose = 'standing' | 'seated';

export interface TownieGeometryOptions {
  readonly pose?: TowniePose;
  /**
   * Uniform scale baked into the result. Defaults to the appearance's own
   * `sizeScale`, which is what the crowd renders at.
   */
  readonly scale?: number;
}

interface BakedPart {
  readonly geometry: THREE.BufferGeometry;
  readonly color: THREE.Color;
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const X_AXIS = new THREE.Vector3(1, 0, 0);

/** Muzzle box per shape, in the units `faceDecal`'s patch is scaled by. */
const MUZZLE_SCALE: Record<string, readonly [number, number, number] | null> = {
  none: null,
  round: [0.26, 0.127, 0.16],
  bill: [0.34, 0.1, 0.26],
  snout: [0.2, 0.145, 0.3],
};

/**
 * One townsperson, baked flat: position + normal + vertex colour, indexed, ready
 * to drop into a BatchedMesh alongside geometry that knows nothing about NPCs.
 *
 * The layout below is `NpcDirector.buildChibi`'s, part for part and matrix for
 * matrix. The only things that differ are the ones a static bake cannot defer to
 * a shader: the ear morph and the muzzle shape are applied here instead of being
 * per-instance attributes, and the colour slots are resolved to actual colours.
 */
export function buildTownieGeometry(
  appearance: NpcAppearance,
  options: TownieGeometryOptions = {},
): THREE.BufferGeometry {
  const pose = options.pose ?? 'standing';
  const parts: BakedPart[] = [];
  const owned: THREE.BufferGeometry[] = [];

  const fur = new THREE.Color(appearance.colors.fur);
  const accent = new THREE.Color(appearance.colors.accent);
  const blush = new THREE.Color(appearance.colors.blush);
  const line = new THREE.Color(appearance.colors.line);
  const accessory = new THREE.Color(appearance.accessory.color);

  const unitSphere = (w: number, h: number): THREE.SphereGeometry => {
    const geometry = new THREE.SphereGeometry(0.5, w, h);
    owned.push(geometry);
    return geometry;
  };
  const disc = (segments: number): THREE.CircleGeometry => {
    const geometry = new THREE.CircleGeometry(0.5, segments);
    owned.push(geometry);
    return geometry;
  };
  const add = (source: THREE.BufferGeometry, matrix: THREE.Matrix4, color: THREE.Color): void => {
    parts.push({ geometry: source.clone().applyMatrix4(matrix), color });
  };

  const body = createTownieBody(14, 10);
  owned.push(body);
  add(body, place(0, P.bodyY, 0, 1, 1, 1), fur);

  const head = createTownieHead(16, 12);
  owned.push(head);
  add(head, place(0, P.headY, 0, 1, 1, 1), fur);

  const earGeo = unitSphere(8, 6);
  const limbGeo = unitSphere(8, 6);
  const [earSx, earSy, earSz, earTilt] = appearance.earMorph;

  for (const side of [-1, 1] as const) {
    // Ears at 10-and-2, with the morph the crowd's shader applies per instance
    // (`EAR_MORPH`) baked in instead — same table, same numbers.
    add(
      earGeo,
      placeRot(
        side * P.earPivotX,
        P.earPivotY,
        0,
        P.earD * earSx,
        P.earD * earSy,
        P.earD * earSz,
        Z_AXIS,
        -side * earTilt,
      ),
      fur,
    );
    add(
      disc(6),
      placeRot(
        side * P.earPivotX,
        P.earPivotY,
        -0.15,
        P.earD * earSx * 0.55,
        P.earD * earSy * 0.55,
        1,
        Y_AXIS,
        Math.PI,
      ),
      accent,
    );

    if (pose === 'seated') {
      // Paws forward onto the wheel: the shoulder stays put, the arm swings down
      // and forward instead of splaying out.
      const armMatrix = new THREE.Matrix4()
        .makeTranslation(side * ARM_MID_X * 0.92, ARM_MID_Y - 0.04, -0.13)
        .multiply(new THREE.Matrix4().makeRotationX(-1.15))
        .multiply(new THREE.Matrix4().makeRotationZ(-side * ARM_ANGLE));
      armMatrix.multiply(
        new THREE.Matrix4().makeScale(ARM.radius * 2, ARM.length, ARM.radius * 2),
      );
      add(limbGeo, armMatrix, fur);

      // Thighs forward off the seat, knees clear of the body.
      const legMatrix = new THREE.Matrix4()
        .makeTranslation(side * LEG.x, HIP_Y * 0.78, -(LEG.length * 0.5 + LEG.radius) * 1.25)
        .multiply(new THREE.Matrix4().makeRotationX(-1.32));
      legMatrix.multiply(
        new THREE.Matrix4().makeScale(
          LEG.radius * 2,
          LEG.length + LEG.radius * 2,
          LEG.radius * 2,
        ),
      );
      add(limbGeo, legMatrix, fur);
    } else {
      add(
        limbGeo,
        placeRot(
          side * ARM_MID_X,
          ARM_MID_Y,
          0,
          ARM.radius * 2,
          ARM.length,
          ARM.radius * 2,
          Z_AXIS,
          -side * ARM_ANGLE,
        ),
        fur,
      );
      add(
        limbGeo,
        placeRot(
          side * LEG.x,
          LEG_HALF * 0.92,
          0,
          LEG.radius * 2,
          LEG.length + LEG.radius * 2,
          LEG.radius * 2,
          Z_AXIS,
          side * THREE.MathUtils.degToRad(LEG.tiltDegrees),
        ),
        fur,
      );
    }
  }

  if (appearance.tail !== 'none') {
    const tailD = appearance.tail === 'bushy' ? P.tailD * 1.28 : P.tailD;
    add(
      unitSphere(8, 6),
      place(0, P.tailY, P.tailZ, tailD, tailD, tailD * 0.82),
      accent,
    );
  }

  // Muzzle: a flat accent patch by default (Dudu's — anything that protrudes
  // reads as a snout on everyone), sunk 0.012 into the skull.
  const muzzleScale = MUZZLE_SCALE[appearance.muzzle];
  if (muzzleScale) {
    const muzzle = faceDecal(0, 0.61, 1, 1, -0.012);
    add(
      limbGeo,
      place(muzzle.pivot[0], muzzle.pivot[1], muzzle.pivot[2], ...muzzleScale),
      accent,
    );
  }

  // Eyes: FLAT DISCS in the espresso line colour, at `BUBU_SPEC`'s spacing
  // (0.32) and latitude (0.59). Not sphere eyeballs — a protruding white ball
  // with a pupil in it is the single loudest way to make one of these read as a
  // different character than the rest of the cast.
  for (const side of [-1, 1] as const) {
    const eye = faceDecal(side * 0.16, 0.59, 0.092, 0.103);
    add(disc(7), eye.matrix, line);
  }

  // Every character has blush (§10.1).
  for (const side of [-1, 1] as const) {
    const cheek = faceDecal(side * 0.29, 0.655, 0.15, 0.1154);
    add(disc(6), cheek.matrix, blush);
  }

  // Open lens mouth: espresso rim, berry fill.
  const rim = faceDecal(0, 0.615, 0.066, 0.042, 0.032);
  add(disc(7), rim.matrix, line);
  const fill = faceDecal(0, 0.615, 0.052, 0.029, 0.036);
  add(disc(6), fill.matrix, blush);

  // Accessory (§10.2 rule 4) — the job cue.
  if (appearance.accessory.kind !== 'none' && appearance.accessory.socket === 'head') {
    add(unitSphere(8, 4), place(0, CROWN_Y - 0.07, -0.01, 0.9, 0.3, 0.82), accessory);
  } else if (appearance.accessory.socket === 'neck') {
    add(unitSphere(8, 4), place(0, BODY_TOP - 0.09, 0, 0.78, 0.17, 0.7), accessory);
  }

  const scale = options.scale ?? appearance.sizeScale;
  const geometry = bake(parts, scale);
  for (const part of parts) part.geometry.dispose();
  for (const geo of owned) geo.dispose();
  return geometry;
}

/** Flattens the parts into one indexed geometry with baked vertex colours. */
function bake(parts: readonly BakedPart[], scale: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;

  for (const part of parts) {
    const position = part.geometry.getAttribute('position');
    const normal = part.geometry.getAttribute('normal');
    const index = part.geometry.getIndex();
    for (let i = 0; i < position.count; i += 1) {
      positions.push(position.getX(i) * scale, position.getY(i) * scale, position.getZ(i) * scale);
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(part.color.r, part.color.g, part.color.b);
    }
    if (index) {
      for (let i = 0; i < index.count; i += 1) indices.push(vertexCount + index.getX(i));
    } else {
      for (let i = 0; i < position.count; i += 1) indices.push(vertexCount + i);
    }
    vertexCount += position.count;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(normals), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(colors), 3));
  geometry.setIndex(indices);
  return geometry;
}

// `X_AXIS` is exported so callers posing a baked townie do not re-declare it.
export { X_AXIS, Y_AXIS, Z_AXIS };
