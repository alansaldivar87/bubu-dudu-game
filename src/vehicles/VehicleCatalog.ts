import * as THREE from 'three';

/**
 * Procedural themed vehicles — the toy-town fleet.
 *
 * Authored from primitives exactly like [FarmStructures.ts](../world/FarmStructures.ts)
 * (see ASSETS.md: no external sources, everything bakes to vertex colours), but the
 * output stays per-model geometry rather than one static merge: the whole fleet is
 * drawn by a single `THREE.BatchedMesh` in `TrafficSystem`, with wheels as separate
 * instances of a per-model wheel geometry so they can spin.
 *
 * Conventions (match the character rigs):
 *  - Forward is **-Z**; the face sits on the front bumper.
 *  - Ground contact at y = 0; wheel centres sit at y = wheelRadius.
 *  - Chibi scale — a car is about 3.2 long against a 1.37-tall Bubu, so the fleet
 *    reads as toys, not traffic.
 *
 * Every model gets the same face treatment (eyes, pupils, cheeks, smile): the
 * vehicles are characters — AND they carry townsfolk. Each model declares
 * `seats` (driver first) in vehicle-local space; `TrafficSystem` fills them with
 * the seated rider figures from `buildRiderVariants()`. Enclosed bodies use the
 * classic peg-people toy read: the rider's lower half sinks into the shell and
 * the head peeks out of the top.
 */

/** Pastel paint, sampled to sit beside the Kenney nature palette and the NPC wardrobe. */
export const PAINT = {
  tire: 0x3f3a45,
  hub: 0xf4ecdd,
  eyeWhite: 0xffffff,
  pupil: 0x35303c,
  cheek: 0xffa7b6,
  smile: 0x5a4550,
  glass: 0xbfe6f2,
  cream: 0xfff1dd,
  strawberry: 0xff5a6e,
  leafGreen: 0x63b84f,
  carrot: 0xff8a3d,
  carrotDark: 0xe86f22,
  pea: 0x7ec850,
  peaLight: 0xa5e06b,
  croissant: 0xe0a54f,
  croissantDark: 0xc98a35,
  liner: 0xf6a7c1,
  frosting: 0xfff3e6,
  cherry: 0xe8384f,
  banana: 0xffd94a,
  bananaTip: 0x8a6b3a,
  busWhite: 0xfdf8ef,
  unicornWhite: 0xfef7fb,
  mane: 0xff9ad5,
  horn: 0xf7c948,
  mint: 0x7fd8c9,
  coral: 0xff8e7a,
  // Honeypot taxi. Deliberately NOT the hero bears' creams or biscuit tans
  // (NpcAppearance IP firewall): saturated honey gold sits ΔE76 42+ from every
  // reserved swatch, and the checker band is espresso/amber, never cream/black.
  honeyDeep: 0xe0a53a,
  taxiAmber: 0xffd866,
  espresso: 0x332621,
  // Rainbow stripes, one entry per band.
  rainbow: [0xff6b6b, 0xffa94d, 0xffe066, 0x8ce99a, 0x74c0fc] as readonly number[],
} as const;

/**
 * Rider fur swatches, mirroring `NpcAppearance.ts`'s TOWN_FUR. The hero-family
 * creams and tans are in the pool since the 2026-08-13 owner override — the cast
 * is supposed to read like the heroes' world (bears and pandas included), and
 * the old "never hero-adjacent" ΔE rule is revoked. Only hard rule left: the
 * repo stays private (CLAUDE.md).
 */
const RIDER_FUR = {
  cream: 0xfff8f0,
  tan: 0xc89878,
  cocoa: 0x8a6b4f,
  espresso: 0x332621,
  mint: 0xa6e3cb,
  butter: 0xffd866,
  lilac: 0xc6b6f0,
  peach: 0xffbfa0,
  strawberry: 0xf1738c,
  sky: 0x8fcbf0,
} as const;

export type Part = { geometry: THREE.BufferGeometry; color: number };

export function box(w: number, h: number, d: number, color: number): Part {
  return { geometry: new THREE.BoxGeometry(w, h, d), color };
}

export function cyl(rt: number, rb: number, h: number, seg: number, color: number): Part {
  return { geometry: new THREE.CylinderGeometry(rt, rb, h, seg), color };
}

export function sphere(r: number, color: number, wSeg = 8, hSeg = 6): Part {
  return { geometry: new THREE.SphereGeometry(r, wSeg, hSeg), color };
}

export function cone(r: number, h: number, seg: number, color: number): Part {
  return { geometry: new THREE.ConeGeometry(r, h, seg), color };
}

/** An arc of tube in the XY plane, facing ±Z. Used for the smile. */
export function arc(radius: number, tube: number, sweep: number, color: number): Part {
  return { geometry: new THREE.TorusGeometry(radius, tube, 5, 12, sweep), color };
}

/** Positions a part in vehicle-local space (optionally rotated/scaled) and folds it in. */
export function at(
  parts: Part[],
  part: Part,
  x: number,
  y: number,
  z: number,
  rotation?: THREE.Euler,
  scale?: THREE.Vector3,
): void {
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  if (rotation) quaternion.setFromEuler(rotation);
  matrix.compose(
    new THREE.Vector3(x, y, z),
    quaternion,
    scale ?? new THREE.Vector3(1, 1, 1),
  );
  part.geometry.applyMatrix4(matrix);
  parts.push(part);
}

/**
 * The shared face: eyes, pupils, cheeks and a smile on the front bumper plane.
 *
 * The first version of this was, in the player's words, terrifying, and the
 * geometry says why. Three things make a cartoon face read as friendly rather
 * than as a thing that has seen you, and it had none of them:
 *
 *   - THE MOUTH WAS A STRAIGHT BAR. `box(0.26, 0.05, 0.06)` named `smile` is a
 *     letterbox slot. A smile is a CURVE; nothing else in a face carries as much
 *     of the read, and a flat dark rectangle under two eyes is a rictus. It is
 *     now an arc of tube, opening upward.
 *   - THE PUPILS WERE TINY. 0.065 against a 0.13 eye is a quarter of the eye
 *     area, and small pupils on big whites is the exact signature of a stare.
 *     Cute is the opposite: pupil 0.105 against a 0.155 eye, so the dark takes
 *     most of the eye, plus a highlight, which is what makes an eye look alive
 *     rather than painted.
 *   - THE EYES WERE FULL SPHERES stuck on the outside, so they read as ping-pong
 *     balls glued to a car. Flattened against the surface now, so they read as
 *     part of the face.
 *
 * Cheeks were also placed at `spread + 0.24` and pushed 0.02 BEHIND the face
 * plane (forward is -Z, so +z is into the body). On a wide flat front that
 * buried them; on anything narrow -- the scooter, the bicycle -- they floated in
 * mid-air outboard of the body, two pink dots next to the vehicle. Pulled in and
 * moved slightly proud of the plane so they sit on the face on every model.
 *
 * `tilt` (radians about X, negative pitches the face upward) exists because the
 * face is a flat XY arrangement and not every model has a flat vertical front to
 * put it on. On the carrot the front IS the taper, so an untilted face either
 * sinks into the cone or hovers off it; laid on the upper slope and pitched to
 * match, it sits on the bodywork and still reads from the play camera.
 *
 * BLINKING splits the eyes out of the body. The whites, pupils and glints are
 * merged into their own geometry with its origin ON THE EYE ROW, and returned
 * alongside the matrix that places that row on the bodywork. `TrafficSystem`
 * registers it as one more geometry in the SAME `BatchedMesh` and scales its
 * per-instance matrix in Y — so a car blinks for zero extra draw calls, and the
 * squash happens about the eye centre rather than about the wheels.
 *
 * Cheeks and the smile stay in the body: a blink moves eyelids, not cheeks, and
 * leaving them merged keeps the split down to the parts that actually animate.
 */
export interface VehicleFace {
  /** Whites, pupils and glints. Origin is the centre of the eye row. */
  readonly eyes: THREE.BufferGeometry;
  /** Places the eye row on the bodywork (the `y` / `z` / `tilt` arguments). */
  readonly eyeAnchor: THREE.Matrix4;
}

export function face(
  parts: Part[],
  y: number,
  z: number,
  spread = 0.34,
  size = 1,
  tilt = 0,
): VehicleFace {
  // Assembled about its own origin so `tilt` can rotate the whole face as a unit
  // -- rotating each feature in place would swing the eyes off the cheeks.
  const local: Part[] = [];
  const eyeParts: Part[] = [];
  // Squashed along Z so the eye sits against the bodywork instead of bulging off it.
  const lidFlatten = new THREE.Vector3(1, 1.04, 0.62);
  for (const side of [-1, 1]) {
    at(eyeParts, sphere(0.155 * size, PAINT.eyeWhite, 10, 8), side * spread, 0, 0, undefined, lidFlatten);
    at(
      eyeParts,
      sphere(0.105 * size, PAINT.pupil, 10, 8),
      side * spread, -0.012 * size, -0.055 * size,
      undefined, new THREE.Vector3(1, 1, 0.7),
    );
    // The glint. One small light dot up and inboard on each pupil is the whole
    // difference between "eye" and "hole".
    at(
      eyeParts,
      sphere(0.042 * size, PAINT.eyeWhite, 6, 5),
      side * (spread - 0.045 * size), 0.05 * size, -0.1 * size,
    );
    at(
      local,
      sphere(0.062 * size, PAINT.cheek, 8, 6),
      side * (spread + 0.17 * size), -0.15 * size, -0.012 * size,
      undefined, new THREE.Vector3(1.15, 0.85, 0.5),
    );
  }
  // Sweep is centred on the bottom of the circle so the arc opens upward: a
  // smile, not a frown, and not the flat bar this replaces.
  const sweep = 1.85;
  at(
    local,
    arc(0.17 * size, 0.032 * size, sweep, PAINT.smile),
    0, -0.13 * size, -0.025 * size,
    new THREE.Euler(0, 0, (3 * Math.PI) / 2 - sweep / 2),
  );

  const place = new THREE.Matrix4().compose(
    new THREE.Vector3(0, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, 0, 0)),
    new THREE.Vector3(1, 1, 1),
  );
  for (const part of local) {
    part.geometry.applyMatrix4(place);
    parts.push(part);
  }
  // The eyes are NOT baked through `place`; the anchor carries it instead, so the
  // geometry stays centred on the eye row and a Y scale is a clean blink.
  return { eyes: merge(eyeParts), eyeAnchor: place };
}

/** Merges parts into one indexed BufferGeometry with baked vertex colours. */
export function merge(parts: Part[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;
  const tint = new THREE.Color();

  for (const part of parts) {
    const position = part.geometry.getAttribute('position');
    const normal = part.geometry.getAttribute('normal');
    const index = part.geometry.getIndex();
    tint.setHex(part.color);
    for (let i = 0; i < position.count; i += 1) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(tint.r, tint.g, tint.b);
    }
    if (index) {
      for (let i = 0; i < index.count; i += 1) indices.push(vertexCount + index.getX(i));
    } else {
      for (let i = 0; i < position.count; i += 1) indices.push(vertexCount + i);
    }
    vertexCount += position.count;
    part.geometry.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(normals), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(colors), 3));
  geometry.setIndex(indices);
  return geometry;
}

/** A wheel: dark tire + light hub, axis along local X so spin is a rotation about X. */
export function wheelGeometry(radius: number, width: number, hubColor: number = PAINT.hub): THREE.BufferGeometry {
  const parts: Part[] = [];
  const spin = new THREE.Euler(0, 0, Math.PI / 2);
  at(parts, cyl(radius, radius, width, 10, PAINT.tire), 0, 0, 0, spin);
  at(parts, cyl(radius * 0.55, radius * 0.55, width + 0.05, 10, hubColor), 0, 0, 0, spin);
  return merge(parts);
}

export type VehicleKind = 'car' | 'motorcycle' | 'bicycle';

/**
 * A rider anchor in vehicle-local space (forward -Z): where a seated figure's
 * bottom rests. `scale` shrinks the rider to fit the cabin; enclosed shells sit
 * riders low so only head and ears peek above the bodywork.
 */
export interface SeatSlot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
}

export interface VehicleModel extends VehicleFace {
  readonly id: string;
  readonly kind: VehicleKind;
  /** Vertex-coloured body, forward -Z, ground at y = 0. Eyes are NOT in here. */
  readonly body: THREE.BufferGeometry;
  /** One wheel, axis along X; instanced at every `wheelSlots` entry. */
  readonly wheel: THREE.BufferGeometry;
  readonly wheelSlots: readonly { x: number; y: number; z: number }[];
  readonly wheelRadius: number;
  /** Half the bumper-to-bumper length; used for stop bars and following gaps. */
  readonly halfLength: number;
  /** Preferred street cruising speed, m/s (the class speed limit still caps it). */
  readonly cruise: number;
  /** Slow, small vehicles keep off the highways. */
  readonly highwayOk: boolean;
  /** Rider anchors, driver first. Two-wheelers have exactly one; it is always filled. */
  readonly seats: readonly SeatSlot[];
}

// ---------------------------------------------------------------------------
// Riders — seated townsfolk figures for the seats above.
// ---------------------------------------------------------------------------

export interface RiderVariant {
  readonly id: string;
  /** Vertex-coloured seated figure, forward -Z, bottom at y = 0, ~1.0 tall. */
  readonly geometry: THREE.BufferGeometry;
}

type RiderEar = 'round' | 'tall' | 'droop' | 'tuft';

/**
 * One seated plushie: pear body, stubby paws reaching for the wheel, big head
 * with a species-flavoured ear silhouette, and the same face treatment as the
 * vehicles so cast and fleet share a style. Origin is the seat contact point.
 */
function riderFigure(id: string, fur: number, ear: RiderEar, earColor = fur): RiderVariant {
  const parts: Part[] = [];
  // Seated pear body, slightly forward-leaning.
  at(parts, sphere(0.26, fur, 10, 8), 0, 0.22, 0.02, undefined, new THREE.Vector3(1.05, 0.8, 0.95));
  // Paw stubs, raised toward the (imaginary) wheel.
  for (const side of [-1, 1]) at(parts, sphere(0.085, fur, 7, 6), side * 0.22, 0.3, -0.16);
  // Head — wider than tall, like the whole cast.
  at(parts, sphere(0.3, fur, 12, 9), 0, 0.62, 0, undefined, new THREE.Vector3(1.05, 0.95, 0.95));
  // Ears: the one silhouette cue that keeps a bus full of riders from twinning.
  if (ear === 'round') {
    for (const side of [-1, 1]) {
      at(parts, sphere(0.105, earColor, 8, 6), side * 0.18, 0.88, 0, undefined, new THREE.Vector3(1, 1, 0.6));
    }
  } else if (ear === 'tall') {
    for (const side of [-1, 1]) {
      at(parts, sphere(0.1, fur, 8, 6), side * 0.13, 0.98, 0, undefined, new THREE.Vector3(0.55, 2.0, 0.5));
    }
  } else if (ear === 'droop') {
    for (const side of [-1, 1]) {
      at(
        parts,
        sphere(0.1, fur, 8, 6),
        side * 0.24, 0.78, 0,
        new THREE.Euler(0, 0, side * 1.1),
        new THREE.Vector3(0.6, 1.5, 0.5),
      );
    }
  } else {
    for (const side of [-1, 1]) {
      at(parts, cone(0.07, 0.18, 6, fur), side * 0.16, 0.94, 0, new THREE.Euler(0, 0, -side * 0.35));
    }
  }
  // Face on the -Z hemisphere.
  for (const side of [-1, 1]) {
    at(parts, sphere(0.055, PAINT.eyeWhite, 7, 5), side * 0.11, 0.66, -0.25);
    at(parts, sphere(0.028, PAINT.pupil, 6, 4), side * 0.11, 0.66, -0.29);
    at(parts, sphere(0.045, PAINT.cheek, 6, 4), side * 0.2, 0.57, -0.2);
  }
  at(parts, box(0.1, 0.03, 0.04, PAINT.smile), 0, 0.55, -0.28);
  return { id, geometry: merge(parts) };
}

/**
 * The rider pool, in assignment-rotation order. Nine figures — bears and pandas
 * first (2026-08-13 owner override: the cast reads like the heroes' world), the
 * pastel townsfolk interleaved so a full bus still shows variety and never
 * seats two identical riders side by side.
 */
export function buildRiderVariants(): RiderVariant[] {
  return [
    riderFigure('rider-cream-bear', RIDER_FUR.cream, 'round'),
    riderFigure('rider-butter-tall', RIDER_FUR.butter, 'tall'),
    riderFigure('rider-tan-bear', RIDER_FUR.tan, 'round'),
    riderFigure('rider-lilac-droop', RIDER_FUR.lilac, 'droop'),
    riderFigure('rider-panda', RIDER_FUR.cream, 'round', RIDER_FUR.espresso),
    riderFigure('rider-peach-tuft', RIDER_FUR.peach, 'tuft'),
    riderFigure('rider-cocoa-bear', RIDER_FUR.cocoa, 'round'),
    riderFigure('rider-sky-tall', RIDER_FUR.sky, 'tall'),
    riderFigure('rider-strawberry-round', RIDER_FUR.strawberry, 'round'),
  ];
}

function carWheels(r: number, halfTrack: number, halfBase: number): { x: number; y: number; z: number }[] {
  const slots: { x: number; y: number; z: number }[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) slots.push({ x: sx * halfTrack, y: r, z: sz * halfBase });
  return slots;
}

// ---------------------------------------------------------------------------
// Fruit
// ---------------------------------------------------------------------------

function strawberryCoupe(): VehicleModel {
  const r = 0.32;
  const parts: Part[] = [];
  // Berry body: a squashed sphere, nose dipping toward the front.
  at(parts, sphere(1, PAINT.strawberry, 12, 9), 0, 0.85, 0.1, undefined, new THREE.Vector3(0.95, 0.72, 1.5));
  // Seeds: little cream flecks over the haunches.
  for (const [x, y, z] of [
    [-0.55, 1.0, 0.6], [0.55, 1.0, 0.6], [-0.62, 0.75, -0.35],
    [0.62, 0.75, -0.35], [-0.4, 1.15, 0.05], [0.4, 1.15, 0.05],
  ] as const) {
    at(parts, box(0.07, 0.12, 0.05, PAINT.cream), x, y, z);
  }
  // Leafy cap and stem.
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    at(
      parts,
      box(0.5, 0.06, 0.32, PAINT.leafGreen),
      Math.cos(a) * 0.3, 1.5, 0.35 + Math.sin(a) * 0.3,
      new THREE.Euler(0, -a, 0.28 * (Math.cos(a) >= 0 ? 1 : -1)),
    );
  }
  at(parts, cyl(0.05, 0.07, 0.3, 6, PAINT.leafGreen), 0, 1.66, 0.35);
  const eyes = face(parts, 0.82, -1.34);
  return {
    id: 'strawberry-coupe', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.24),
    wheelSlots: carWheels(r, 0.72, 0.95), wheelRadius: r,
    halfLength: 1.55, cruise: 6.4, highwayOk: true,
    // Two peg-riders sunk into the berry, heads clearing the leafy cap line.
    seats: [
      { x: 0.3, y: 1.02, z: 0.35, scale: 0.8 },
      { x: -0.3, y: 1.02, z: 0.35, scale: 0.8 },
    ],
  };
}

function bananaBuggy(): VehicleModel {
  const r = 0.3;
  const parts: Part[] = [];
  // Three segments swept into a shallow smile-curve; tips dipped in brown.
  // The end segments were pitched so both tips curled DOWN, which is an upside-
  // down banana -- the silhouette read as a frown, and with the brown tip block
  // sitting at y 1.15 z -1.5 it also covered the face completely. Signs flipped
  // so the ends rise, and the tips lifted clear of the front.
  at(parts, box(1.0, 0.62, 1.5, PAINT.banana), 0, 0.72, 0);
  at(parts, box(0.9, 0.58, 0.9, PAINT.banana), 0, 0.88, -1.05, new THREE.Euler(0.35, 0, 0));
  at(parts, box(0.9, 0.58, 0.9, PAINT.banana), 0, 0.88, 1.05, new THREE.Euler(-0.35, 0, 0));
  at(parts, box(0.42, 0.34, 0.34, PAINT.bananaTip), 0, 1.36, -1.46, new THREE.Euler(0.7, 0, 0));
  at(parts, box(0.42, 0.34, 0.34, PAINT.bananaTip), 0, 1.36, 1.46, new THREE.Euler(-0.7, 0, 0));
  // Open cockpit notch: a cream seat block peeking over the middle.
  at(parts, box(0.62, 0.3, 0.5, PAINT.cream), 0, 1.1, 0.28);
  // Pitched to match the raised front segment it sits on.
  const eyes = face(parts, 1.0, -1.5, 0.28, 0.85, 0.35);
  return {
    id: 'banana-buggy', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.22),
    wheelSlots: carWheels(r, 0.62, 0.92), wheelRadius: r,
    halfLength: 1.6, cruise: 6.6, highwayOk: true,
    // Open cockpit: driver on the cream seat block, pillion up the rear curve.
    seats: [
      { x: 0, y: 1.22, z: 0.28, scale: 0.85 },
      { x: 0, y: 1.28, z: 0.9, scale: 0.75 },
    ],
  };
}

// ---------------------------------------------------------------------------
// Vegetables
// ---------------------------------------------------------------------------

function carrotPickup(): VehicleModel {
  const r = 0.34;
  const parts: Part[] = [];
  // Tapered carrot body lying along Z, point forward.
  //
  // The radii were the wrong way round, which is why this read as a pumpkin
  // rather than a carrot. `CylinderGeometry(radiusTop, radiusBottom, ...)` puts
  // radiusTop at +Y, and the +PI/2 rotation about X maps +Y to +Z -- the REAR.
  // So `cyl(0.42, 0.78)` put the fat end at the front and tapered backwards.
  // Fat at the back, point at the front, which is also where the greens belong.
  const NOSE = 0.42;
  const BUTT = 0.78;
  const BODY_LEN = 2.7;
  const BODY_MID = 0.1;
  const FRONT_Z = BODY_MID - BODY_LEN / 2;
  at(parts, cyl(BUTT, NOSE, BODY_LEN, 10, PAINT.carrot), 0, 0.85, BODY_MID, new THREE.Euler(Math.PI / 2, 0, 0));
  // A slim spike off the middle of the front disc, not a full-width cap. Grown to
  // the body's own radius the cone WAS the whole front, leaving nowhere flat for
  // a face; narrow, it reads more like a carrot tip anyway and frees the disc.
  at(parts, cone(0.2, 0.75, 10, PAINT.carrot), 0, 0.85, FRONT_Z - 0.375, new THREE.Euler(-Math.PI / 2, 0, 0));
  // Groove rings, slightly darker. Measured at the ring's OWN z: the old formula
  // used the loop variable and ignored the body's 0.1 offset, so every ring came
  // out narrower than the body it was meant to band and sat buried inside it.
  for (const z of [-0.55, 0.15, 0.85]) {
    const taper = NOSE + ((z - FRONT_Z) / BODY_LEN) * (BUTT - NOSE);
    at(parts, cyl(taper + 0.014, taper + 0.014, 0.055, 10, PAINT.carrotDark), 0, 0.85, z, new THREE.Euler(Math.PI / 2, 0, 0));
  }
  // Domed cockpit rather than the flat glass slab this replaces -- a horizontal
  // box on a round tapering body touches it along one line and floats everywhere
  // else, which is exactly how it looked.
  at(parts, sphere(0.42, PAINT.glass, 12, 8), 0, 1.28, -0.3, undefined, new THREE.Vector3(0.92, 0.66, 1.3));
  for (const [x, z, lean] of [[-0.2, 1.1, 0.3], [0.22, 1.2, -0.25], [0, 1.35, 0]] as const) {
    at(parts, cone(0.2, 0.9, 6, PAINT.leafGreen), x, 1.55, z, new THREE.Euler(lean, 0, lean * 0.6));
  }
  // On the flat front disc, set low and wide so the eyes and the ends of the
  // smile both clear the spike growing out of the middle of it.
  const eyes = face(parts, 0.78, FRONT_Z - 0.02, 0.27, 0.78);
  return {
    id: 'carrot-pickup', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.26),
    wheelSlots: carWheels(r, 0.7, 1.0), wheelRadius: r,
    halfLength: 1.8, cruise: 6.0, highwayOk: true,
    // Solo driver behind the glass band; the bed belongs to the leaves.
    seats: [{ x: 0, y: 1.12, z: -0.45, scale: 0.8 }],
  };
}

function peapodVan(): VehicleModel {
  const r = 0.32;
  const parts: Part[] = [];
  // Pod: capsule lying along Z.
  at(parts, cyl(0.8, 0.8, 2.0, 12, PAINT.pea), 0, 0.95, 0, new THREE.Euler(Math.PI / 2, 0, 0));
  at(parts, sphere(0.8, PAINT.pea, 12, 8), 0, 0.95, -1.0);
  at(parts, sphere(0.8, PAINT.pea, 12, 8), 0, 0.95, 1.0);
  // Three peas peeking out of the split top.
  for (const z of [-0.7, 0, 0.7]) at(parts, sphere(0.42, PAINT.peaLight, 10, 7), 0, 1.62, z);
  const eyes = face(parts, 1.0, -1.7, 0.32);
  return {
    id: 'peapod-van', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.24),
    wheelSlots: carWheels(r, 0.68, 0.95), wheelRadius: r,
    halfLength: 1.8, cruise: 5.8, highwayOk: true,
    // Driver peeks out ahead of the front pea; the peas stay the cargo.
    seats: [{ x: 0, y: 1.25, z: -1.25, scale: 0.75 }],
  };
}

// ---------------------------------------------------------------------------
// Pastry
// ---------------------------------------------------------------------------

function croissantVan(): VehicleModel {
  const r = 0.33;
  const parts: Part[] = [];
  // Crescent: fat centre, two smaller lobes angled forward, tips curling in.
  at(parts, box(1.5, 1.15, 1.35, PAINT.croissant), 0, 0.95, 0.15);
  for (const side of [-1, 1]) {
    at(parts, box(0.95, 0.95, 1.0, PAINT.croissant), side * 1.0, 0.85, -0.25, new THREE.Euler(0, -side * 0.55, 0));
    at(parts, box(0.55, 0.7, 0.6, PAINT.croissant), side * 1.55, 0.75, -0.85, new THREE.Euler(0, -side * 1.0, 0));
  }
  // Bake lines across the top.
  for (const x of [-0.55, 0, 0.55]) at(parts, box(0.14, 0.08, 1.4, PAINT.croissantDark), x, 1.55, 0.12);
  const eyes = face(parts, 0.95, -0.62, 0.3);
  return {
    id: 'croissant-van', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.26),
    wheelSlots: carWheels(r, 0.78, 0.85), wheelRadius: r,
    halfLength: 1.5, cruise: 5.6, highwayOk: true,
    // Bench pair between the bake lines.
    seats: [
      { x: 0.35, y: 1.2, z: 0.45, scale: 0.8 },
      { x: -0.35, y: 1.2, z: 0.45, scale: 0.8 },
    ],
  };
}

function cupcakeCar(): VehicleModel {
  const r = 0.3;
  const parts: Part[] = [];
  // Fluted paper liner, frosting swirl, cherry.
  at(parts, cyl(1.05, 0.78, 0.85, 12, PAINT.liner), 0, 0.72, 0);
  at(parts, cyl(0.95, 1.02, 0.35, 12, PAINT.frosting), 0, 1.3, 0);
  at(parts, cyl(0.68, 0.88, 0.34, 12, PAINT.frosting), 0, 1.62, 0);
  at(parts, cyl(0.36, 0.6, 0.32, 10, PAINT.frosting), 0, 1.92, 0);
  at(parts, sphere(0.22, PAINT.cherry, 8, 6), 0, 2.16, 0);
  // Sprinkles.
  const sprinkleColors = PAINT.rainbow;
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    at(
      parts,
      box(0.16, 0.05, 0.06, sprinkleColors[i % sprinkleColors.length]),
      Math.cos(a) * 0.75, 1.48 + (i % 2) * 0.28, Math.sin(a) * 0.75,
      new THREE.Euler(0, a + 0.6, 0),
    );
  }
  const eyes = face(parts, 0.85, -1.02, 0.3, 0.9);
  return {
    id: 'cupcake-car', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.24),
    wheelSlots: carWheels(r, 0.72, 0.7), wheelRadius: r,
    halfLength: 1.15, cruise: 4.6, highwayOk: false,
    // Driver rides the frosting like a topper, tucked ahead of the swirl.
    seats: [{ x: 0, y: 1.48, z: -0.62, scale: 0.7 }],
  };
}

// ---------------------------------------------------------------------------
// Rainbow & unicorn
// ---------------------------------------------------------------------------

function rainbowMicrobus(): VehicleModel {
  const r = 0.36;
  const parts: Part[] = [];
  at(parts, box(1.7, 1.5, 3.3, PAINT.busWhite), 0, 1.15, 0);
  at(parts, box(1.5, 0.25, 3.1, PAINT.busWhite), 0, 1.98, 0);
  // Rainbow wrap around the lower body.
  PAINT.rainbow.forEach((color, i) => {
    at(parts, box(1.78, 0.15, 3.38, color), 0, 0.62 + i * 0.16, 0);
  });
  // Window band.
  at(parts, box(1.74, 0.4, 2.2, PAINT.glass), 0, 1.62, 0.2);
  const eyes = face(parts, 1.45, -1.66, 0.4, 1.1);
  return {
    id: 'rainbow-microbus', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.28),
    wheelSlots: carWheels(r, 0.78, 1.15), wheelRadius: r,
    halfLength: 1.75, cruise: 5.2, highwayOk: true,
    // The people-mover: three peg-riders down the aisle, heads above the roof rack.
    seats: [
      { x: 0, y: 1.55, z: -0.9, scale: 0.85 },
      { x: 0.38, y: 1.55, z: 0.05, scale: 0.85 },
      { x: -0.38, y: 1.55, z: 0.9, scale: 0.85 },
    ],
  };
}

function unicornCar(): VehicleModel {
  const r = 0.32;
  const parts: Part[] = [];
  // Rounded white body with a soft dome cabin.
  at(parts, box(1.5, 0.8, 2.9, PAINT.unicornWhite), 0, 0.75, 0);
  at(parts, sphere(1, PAINT.unicornWhite, 12, 8), 0, 1.1, 0.15, undefined, new THREE.Vector3(0.72, 0.55, 1.05));
  // The tiny golden horn, tipped forward off the bonnet.
  at(parts, cone(0.14, 0.55, 8, PAINT.horn), 0, 1.45, -1.05, new THREE.Euler(-0.5, 0, 0));
  // Mane running down the cabin midline, tail puff at the rear.
  for (const [z, s] of [[-0.35, 1], [0.05, 1.15], [0.45, 1], [0.8, 0.8]] as const) {
    at(parts, sphere(0.2 * s, PAINT.mane, 8, 6), 0, 1.66, z);
  }
  at(parts, sphere(0.24, PAINT.mane, 8, 6), 0, 0.95, 1.5);
  // Rainbow side stripes.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i += 1) {
      at(parts, box(0.05, 0.09, 1.6, PAINT.rainbow[i]), side * 0.77, 0.72 + i * 0.11, 0.2);
    }
  }
  const eyes = face(parts, 0.95, -1.46, 0.32);
  return {
    id: 'unicorn-car', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.24, PAINT.horn),
    wheelSlots: carWheels(r, 0.72, 1.0), wheelRadius: r,
    halfLength: 1.55, cruise: 6.2, highwayOk: true,
    // Pair either side of the mane midline.
    seats: [
      { x: 0.3, y: 1.1, z: 0.25, scale: 0.75 },
      { x: -0.3, y: 1.1, z: 0.6, scale: 0.75 },
    ],
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * The town cab: a honey pot on wheels. Alan first suggested "bear taxis", and
 * the old IP firewall (revoked 2026-08-13 — bears and pandas are welcome now)
 * steered this design to keep the honey THEME without the bear: a fat golden
 * pot with a dripping lip, a checker band in espresso/amber, and a lit roof
 * sign. The pot stays because it reads great, not because bears are banned.
 */
function honeypotTaxi(): VehicleModel {
  const r = 0.32;
  const parts: Part[] = [];
  // The pot: a fat belly stretched along Z, base plinth carrying the checkers.
  at(parts, box(1.34, 0.34, 2.5, PAINT.horn), 0, 0.42, 0);
  at(parts, sphere(1, PAINT.horn, 14, 10), 0, 1.0, 0, undefined, new THREE.Vector3(0.82, 0.68, 1.38));
  // Pot lip: a proud elliptical ring at the shoulder, darker honey.
  at(parts, cyl(0.62, 0.68, 0.24, 12, PAINT.honeyDeep), 0, 1.6, 0.05, undefined, new THREE.Vector3(1.1, 1, 1.5));
  at(parts, cyl(0.52, 0.58, 0.14, 12, PAINT.horn), 0, 1.76, 0.05, undefined, new THREE.Vector3(1.05, 1, 1.42));
  // Drips running off the lip down the haunches.
  for (const [x, z, len] of [[-0.62, 0.55, 0.34], [0.66, -0.2, 0.42], [-0.5, -0.75, 0.28], [0.55, 0.95, 0.3]] as const) {
    at(parts, sphere(0.11, PAINT.honeyDeep, 8, 6), x, 1.42 - len / 2, z, undefined, new THREE.Vector3(0.8, 1 + len * 2.2, 0.8));
  }
  // Checker band on the plinth — espresso and amber, alternating, all four faces.
  for (let i = 0; i < 6; i += 1) {
    const z = -1.1 + i * 0.44;
    const color = i % 2 === 0 ? PAINT.espresso : PAINT.taxiAmber;
    at(parts, box(0.06, 0.24, 0.4, color), -0.68, 0.42, z);
    at(parts, box(0.06, 0.24, 0.4, i % 2 === 0 ? PAINT.taxiAmber : PAINT.espresso), 0.68, 0.42, z);
  }
  for (const [x, i] of [[-0.45, 0], [0, 1], [0.45, 0]] as const) {
    at(parts, box(0.4, 0.24, 0.06, i === 0 ? PAINT.espresso : PAINT.taxiAmber), x, 0.42, -1.26);
    at(parts, box(0.4, 0.24, 0.06, i === 0 ? PAINT.taxiAmber : PAINT.espresso), x, 0.42, 1.26);
  }
  // Roof sign: an espresso lozenge with amber end caps, sitting on the lid.
  at(parts, box(0.56, 0.22, 0.12, PAINT.espresso), 0, 1.95, 0.05);
  for (const x of [-0.33, 0.33]) at(parts, sphere(0.07, PAINT.taxiAmber, 8, 6), x, 1.95, 0.05);
  at(parts, box(0.34, 0.1, 0.05, PAINT.taxiAmber), 0, 1.95, -0.04);
  const eyes = face(parts, 0.98, -1.3, 0.32);
  return {
    id: 'honeypot-taxi', kind: 'car', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.26, PAINT.taxiAmber),
    wheelSlots: carWheels(r, 0.72, 0.95), wheelRadius: r,
    halfLength: 1.55, cruise: 6.0, highwayOk: true,
    // Peg-riders down in the honey: driver forward of the lip centre, the fare
    // behind, both sunk so their heads clear the pot mouth (rim seam y 1.76).
    seats: [
      { x: 0, y: 1.45, z: -0.3, scale: 0.75 },
      { x: 0, y: 1.45, z: 0.45, scale: 0.75 },
    ],
  };
}

// ---------------------------------------------------------------------------
// Two-wheelers
// ---------------------------------------------------------------------------

function mintScooter(): VehicleModel {
  const r = 0.28;
  const parts: Part[] = [];
  // Floorboard, front column with handlebar, seat over the rear hump.
  at(parts, box(0.42, 0.12, 1.0, PAINT.mint), 0, 0.42, 0);
  at(parts, box(0.34, 0.9, 0.2, PAINT.mint), 0, 0.85, -0.62, new THREE.Euler(0.22, 0, 0));
  at(parts, box(0.7, 0.1, 0.14, PAINT.tire), 0, 1.32, -0.76);
  at(parts, cyl(0.3, 0.34, 0.5, 8, PAINT.mint), 0, 0.62, 0.62);
  at(parts, box(0.4, 0.14, 0.55, PAINT.smile), 0, 0.95, 0.6);
  // Front fairing. The steering column alone is 0.34 across, so a face hung on
  // it had its eyes and cheeks out in mid-air either side of the scooter; this
  // gives the face something to sit on and reads as a scooter's front panel.
  at(parts, box(0.72, 0.62, 0.16, PAINT.mint), 0, 0.92, -0.72);
  const eyes = face(parts, 0.95, -0.82, 0.15, 0.62);
  return {
    id: 'mint-scooter', kind: 'motorcycle', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.16),
    wheelSlots: [{ x: 0, y: r, z: -0.85 }, { x: 0, y: r, z: 0.85 }], wheelRadius: r,
    halfLength: 1.05, cruise: 5.4, highwayOk: true,
    // A scooter cannot ride itself: one rider, always seated.
    seats: [{ x: 0, y: 1.0, z: 0.6, scale: 0.95 }],
  };
}

function sunnyBicycle(): VehicleModel {
  const r = 0.34;
  const parts: Part[] = [];
  // Step-through frame from thin bars, saddle, handlebar, flower basket.
  at(parts, box(0.08, 0.1, 1.15, PAINT.coral), 0, 0.62, 0, new THREE.Euler(0.18, 0, 0));
  at(parts, box(0.08, 0.55, 0.1, PAINT.coral), 0, 0.72, 0.55, new THREE.Euler(-0.15, 0, 0));
  at(parts, box(0.08, 0.62, 0.1, PAINT.coral), 0, 0.75, -0.55, new THREE.Euler(0.15, 0, 0));
  at(parts, box(0.34, 0.08, 0.2, PAINT.smile), 0, 1.06, 0.62);
  at(parts, box(0.56, 0.08, 0.1, PAINT.coral), 0, 1.1, -0.64);
  at(parts, box(0.5, 0.28, 0.32, PAINT.croissant), 0, 0.95, -0.78);
  for (const [x, c] of [[-0.1, PAINT.cherry], [0.02, PAINT.horn], [0.12, PAINT.mane]] as const) {
    at(parts, sphere(0.07, c, 6, 5), x, 1.14, -0.78);
  }
  // On the basket, not below it. A bike frame is thin bars, so the old face hung
  // in the gap above the front wheel with nothing behind it.
  const eyes = face(parts, 0.98, -0.96, 0.13, 0.5);
  return {
    id: 'sunny-bicycle', kind: 'bicycle', ...eyes,
    body: merge(parts), wheel: wheelGeometry(r, 0.09),
    wheelSlots: [{ x: 0, y: r, z: -0.62 }, { x: 0, y: r, z: 0.62 }], wheelRadius: r,
    halfLength: 1.0, cruise: 3.8, highwayOk: false,
    // One rider on the saddle.
    seats: [{ x: 0, y: 1.1, z: 0.62, scale: 0.95 }],
  };
}

/**
 * The full catalogue, in spawn-rotation order. Deliberately interleaved so a
 * small fleet still shows one of everything before any theme repeats.
 */
export function buildVehicleCatalog(): VehicleModel[] {
  return [
    strawberryCoupe(),
    croissantVan(),
    carrotPickup(),
    rainbowMicrobus(),
    unicornCar(),
    // At index 5 on purpose: the mobile fleet (8) takes one of each of the
    // first eight, so the taxi exists on phones; desktop (18 over 11) gets two.
    honeypotTaxi(),
    peapodVan(),
    cupcakeCar(),
    bananaBuggy(),
    mintScooter(),
    sunnyBicycle(),
  ];
}
