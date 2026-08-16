import * as THREE from 'three';
import { createPlushieGeometry } from './plushieGeometry';
import { LID_FLOOR, LID_SPREAD, blinkLid, blinkPhase } from './blink';

/** Cosmetic one-shot overlays a rig can perform on top of its gait. */
export type RigAction = 'punch' | 'wave' | 'talk';

/**
 * Where a costume piece attaches. A superset of the four words the town cast
 * already uses (`Socket` in [NpcAppearance.ts](./NpcAppearance.ts)) so one
 * vocabulary covers the hero and the crowd — but the mechanism is the opposite
 * one: a townie bakes its accessory into a merged geometry once and wears it
 * forever, while these are live anchors a piece is parented to and taken off
 * again. See [WARDROBE.md](../../docs/WARDROBE.md) §1.
 */
export type CostumeSocket = 'head' | 'face' | 'neck' | 'front' | 'back' | 'hand' | 'feet';

/** One attach point. `feet` has two (a left and a right); everything else has one. */
export interface CostumeAnchor {
  readonly node: THREE.Object3D;
  /** -1 = left, +1 = right. Always +1 for single-anchor sockets. */
  readonly side: -1 | 1;
}

/**
 * The swappable character seam.
 *
 * Everything visual about a character lives behind this interface so art
 * decisions never touch gameplay. Player and Companion own movement; a rig
 * only owns meshes and idle/run animation.
 */
export interface CharacterRig {
  /** Root of all rig meshes. The owner adds this to its own group. */
  readonly group: THREE.Group;
  /** Per-frame cosmetic animation. `speed` is the owner's current velocity length. */
  animate(delta: number, elapsed: number, speed: number): void;
  /**
   * True once per footfall (a gait zero-crossing) since the last call, then
   * resets — edge-triggered like `consumeJumpPressed`. False while standing
   * still, even though the gait keeps a slow idle pulse.
   */
  consumeFootstep(): boolean;
  /**
   * Start a one-shot action overlay. Returns its duration in seconds, or 0 if
   * an action is already playing (the caller treats 0 as "swing refused").
   */
  playAction(action: RigAction): number;
  /** True while an action overlay is still playing — the cooldown gate. */
  readonly actionActive: boolean;
  /** Put an item in the character's hand (null clears). Rig owns the anchor. */
  holdItem(item: THREE.Object3D | null): void;
  /** Attach points for a socket. `feet` returns two; everything else returns one. */
  anchors(socket: CostumeSocket): readonly CostumeAnchor[];
  /**
   * Replace whatever is worn on a socket; `build` is called once per anchor and
   * null clears the socket. Strictly ADDITIVE: an anchor is an empty group
   * riding the existing rig, so dressing a character never touches the
   * `ChibiSpec` geometry that makes it that character.
   *
   * Returns the removed nodes so the CALLER can dispose their geometries — the
   * rig never disposes anything it did not create.
   */
  wear(
    socket: CostumeSocket,
    build: ((anchor: CostumeAnchor) => THREE.Object3D) | null,
  ): readonly THREE.Object3D[];
  dispose(): void;
}

/**
 * All ratios come from the reference study (artifacts of 2026-08-12: three
 * analysis lenses over six official sticker refs, merged by majority).
 * Lengths are in that spec's units — the character's head width = 1.0 —
 * measured y-down from the crown (latitude fractions) where noted.
 */
type ChibiSpec = {
  /** Head height and depth as fractions of head width (heads are wider than tall). */
  headHeight: number;
  headDepth: number;
  /** Cheek-line bulge (the widest latitude sits ~0.62 down from the crown). */
  cheekBulge: number;
  /** How far the head sinks into the body, in head heights (no neck). */
  headOverlap: number;
  body: { width: number; height: number; depth: number; widestLatitude: number; bulge: number };
  arm: { length: number; radius: number };
  leg: { length: number; radius: number };
  ear: {
    diameter: number;
    x: number;
    /** Above head center, in head heights. */
    y: number;
    tiltDegrees: number;
    /** Front-to-back squash (1 = full sphere). Thicker reads as a solid disc. */
    depth: number;
    /** Inner disc diameter as a fraction of ear diameter; absent = solid. */
    innerDisc?: number;
  };
  eye: { diameter: number; spacing: number; latitude: number };
  mouth:
    | { kind: 'open'; width: number; height: number; latitude: number }
    | { kind: 'cat'; arcRadius: number; latitude: number };
  blush: { width: number; x: number; latitude: number };
  /** Little round ball tail on the rump — both characters have one. */
  tail: { diameter: number };
  /** Tiny black shoes with a pointed toe (the panda wears them; the bear is barefoot). */
  shoe?: { color: string; toeLength: number };
  /** Permanent black bowtie at the neck (panda only). */
  bowtie?: { width: number; color: string };
  /** Cream muzzle patch (Dudu only): subtle, one value-step lighter than fur. */
  muzzle?: { width: number; heightFrac: number; latitude: number };
  colors: { fur: string; ear: string; innerEar?: string; blush: string; muzzle?: string };
  /** Uniform whole-rig scale (Dudu reads ~1.09× Bubu; mostly body mass). */
  scale: number;
  /** Deterministic lump seed — a different silhouette per character. */
  seed: number;
};

/**
 * One-shot overlay lengths, seconds.
 *
 * - punch: windup (0–30%), whip forward (30–55%), settle back (55–100%).
 * - wave: long enough for three flaps to read at a glance from the chase camera.
 * - talk: one short burst of nods, matched to a babble syllable (~0.5–0.8 s).
 */
const ACTION_DURATION: Record<RigAction, number> = {
  punch: 0.35,
  wave: 0.95,
  talk: 0.7,
};

/** Below this ground speed, gait is just the idle pulse — no footstep sound. */
const FOOTSTEP_SPEED_THRESHOLD = 0.5;

const OUTLINE = '#332621';
/** Face marks share the outline's espresso — the stickers never use pure black. */
const FACE = '#332621';
const MOUTH_FILL = '#ee6b8e';

/**
 * Outline stroke, world units, added to every hull radius.
 *
 * Kept in lockstep with `DEFAULT_OUTLINE_WIDTH_PX` in
 * [OutlineMaterial.ts](../world/outline/OutlineMaterial.ts) — that file carries
 * the conversion and the reasoning. 0.04 is 1.6 CSS px at the hero camera's
 * ~19-unit follow distance; the old 0.02 was 0.8 px, which is sub-pixel on a
 * 720p frame and left the whole game reading as flat-shaded.
 */
const LINE = 0.04;

/**
 * Fresnel rim on every toon surface. See `CharacterRig.toon()` for the shader.
 *
 * Warm off-white rather than pure white so the rim reads as sunlight caught in
 * fur, not as a specular highlight on plastic — the palette has no pure white
 * in it and a #ffffff rim immediately looks like a different material.
 */
const RIM_COLOR = '#fff4e2';
/**
 * Falloff exponent. Higher confines the glow closer to the silhouette; lower
 * washes it across the whole form. 3.0 keeps it inside roughly the outer fifth
 * of the surface, which is where the `BackSide` outline hull already is, so the
 * two read as one soft edge instead of as two competing rings.
 */
const RIM_POWER = 3;
/**
 * Deliberately small. This is added on top of the toon ramp, so it fights the
 * hard banding that `gradientMap` exists to produce — enough to round the
 * silhouette, not enough to smear the three-step shading into a gradient.
 */
const RIM_STRENGTH = 0.28;

/** Eyes are squashed against the skull rather than stuck on it as ping-pong balls. */
const EYE_FLATTEN = 0.55;
const HEAD_LUMPS = 5;
const HEAD_LUMP_AMPLITUDE = 0.03;
const BODY_LUMPS = 4;
const BODY_LUMP_AMPLITUDE = 0.035;
const CHIN_FLATTEN = { fromLatitude: 0.75, yScale: 0.8 };

export const BUBU_SPEC: ChibiSpec = {
  headHeight: 1 / 1.2,
  headDepth: 0.91,
  cheekBulge: 0.05,
  headOverlap: 0.2,
  // Chubby, not obese: the hip bulge was doing most of the damage (it widened
  // the body another 8% right at the waist), so it drops before the width does,
  // and the body gains height to keep the head-to-body ratio from going lollipop.
  body: { width: 0.7, height: 0.78, depth: 0.63, widestLatitude: 0.66, bulge: 0.04 },
  arm: { length: 0.27, radius: 0.092 },
  leg: { length: 0.21, radius: 0.072 },
  ear: { diameter: 0.26, x: 0.36, y: 0.44, tiltDegrees: 22, depth: 0.5 },
  eye: { diameter: 0.075, spacing: 0.32, latitude: 0.59 },
  mouth: { kind: 'open', width: 0.085, height: 0.056, latitude: 0.617 },
  blush: { width: 0.15, x: 0.29, latitude: 0.655 },
  tail: { diameter: 0.15 },
  shoe: { color: OUTLINE, toeLength: 0.13 },
  bowtie: { width: 0.24, color: OUTLINE },
  colors: { fur: '#fff8f0', ear: OUTLINE, blush: '#f7b2c1' },
  scale: 1,
  seed: 11,
};

export const DUDU_SPEC: ChibiSpec = {
  headHeight: 1 / 1.25,
  headDepth: 0.91,
  cheekBulge: 0.055,
  headOverlap: 0.22,
  body: { width: 0.75, height: 0.82, depth: 0.67, widestLatitude: 0.68, bulge: 0.05 },
  arm: { length: 0.29, radius: 0.1 },
  leg: { length: 0.23, radius: 0.076 },
  ear: { diameter: 0.29, x: 0.36, y: 0.43, tiltDegrees: 18, depth: 0.62, innerDisc: 0.55 },
  eye: { diameter: 0.07, spacing: 0.34, latitude: 0.58 },
  mouth: { kind: 'cat', arcRadius: 0.025, latitude: 0.6 },
  blush: { width: 0.17, x: 0.33, latitude: 0.63 },
  muzzle: { width: 0.26, heightFrac: 0.15, latitude: 0.61 },
  tail: { diameter: 0.16 },
  colors: { fur: '#c89878', ear: '#c89878', innerEar: '#e0b893', blush: '#f2b77e', muzzle: '#dfb28a' },
  scale: 1.09,
  seed: 23,
};

/**
 * Sticker-accurate chibi built from the reference study: squashed plushie
 * head (wider than tall, widest below the midline, flat chin), pear beanbag
 * body sunk under the chin, mitten stubs, tiny features clustered low on a
 * huge empty forehead, espresso outline hulls that follow the lumpy
 * silhouette. Everything procedural; no external assets.
 */
export class ChibiRig implements CharacterRig {
  readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly gradientMap: THREE.DataTexture;
  private readonly head = new THREE.Group();
  private readonly headBaseY: number;
  private readonly ears: { pivot: THREE.Group; baseY: number }[] = [];
  /** Both eyes, so the blink can squash them. See `blink.ts`. */
  private readonly eyes: THREE.Mesh[] = [];
  /** Integrated on `delta`, so reduced motion freezes the lid mid-blink. */
  private blinkClock = 0;
  private readonly blinkPhase: number;
  /** Torso + rump props, scaled as one so the breath swell stays coherent. */
  private readonly bodyGroup = new THREE.Group();
  private readonly bodyTop: number;
  /** Shoulder / hip pivots — the walk swings whole limbs, not meshes. */
  private readonly arms: { pivot: THREE.Group; side: number; axis: THREE.Vector3 }[] = [];
  private readonly legs: { pivot: THREE.Group; side: number; baseY: number }[] = [];
  private gaitPhase: number;
  /** Sign of the last gait `step` sample while moving; 0 means "not walking". */
  private lastStepSign = 0;
  /** Set on a gait zero-crossing, cleared by `consumeFootstep`. */
  private stepPending = false;
  /** The right (side === +1) arm — the one that throws punches. */
  private punchArm!: { pivot: THREE.Group; side: number; axis: THREE.Vector3 };
  /** Hand-tip anchor inside the punch arm's pivot; held items parent here. */
  private readonly handAnchor = new THREE.Group();
  private heldItem: THREE.Object3D | null = null;
  /** Costume anchors, keyed by socket. Empty groups — see `wear`. */
  private readonly socketAnchors = new Map<CostumeSocket, CostumeAnchor[]>();
  private readonly worn = new Map<CostumeSocket, THREE.Object3D[]>();
  /** The permanent bowtie meshes, kept so a neck costume can hide (never remove) them. */
  private readonly bowtieParts: THREE.Object3D[] = [];
  private action: RigAction | null = null;
  private actionElapsed = 0;
  private actionDuration = 0;

  constructor(spec: ChibiSpec) {
    // Quantized 3-step toon ramp: flat sticker bands instead of a continuous
    // gradient, which both looks right and hides normal-precision banding on
    // the displaced plushie geometry.
    this.gradientMap = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
    this.gradientMap.minFilter = THREE.NearestFilter;
    this.gradientMap.magFilter = THREE.NearestFilter;
    this.gradientMap.needsUpdate = true;

    const hh = spec.headHeight;
    const fur = this.toon(spec.colors.fur);

    // --- Body: pear beanbag, flat-bottomed, hips wider than shoulders ---
    // Height budget: semiY * (1 + hemisphereScale) = target height.
    const bodyHeight = spec.body.height * hh;
    const bodySemiY = bodyHeight / 1.8;
    const bodyRadius = spec.body.width / 2;
    const bodyParams = {
      radius: bodyRadius,
      scale: { x: 1, y: bodySemiY / bodyRadius, z: spec.body.depth / spec.body.width },
      lumps: BODY_LUMPS,
      amplitude: BODY_LUMP_AMPLITUDE,
      seed: spec.seed,
      bulge: { latitude: spec.body.widestLatitude, amplitude: spec.body.bulge, sigma: 0.22 },
      bottomHemisphereYScale: 0.8,
      flattenBottom: 0.12,
      // Denser than default so toon shading doesn't band on the hero shapes.
      widthSegments: 56,
      heightSegments: 42,
    };
    const bodyCenterY = bodySemiY * 0.8;
    const bodyTop = bodyCenterY + bodySemiY;

    this.bodyTop = bodyTop;
    // Seeded phase offset: the two of them breathe and step out of lockstep
    // without touching Math.random.
    this.gaitPhase = spec.seed * 0.37;
    // Same idea for the blink, on its own stride so a rig cannot end up with
    // its gait and its blink on the same offset.
    this.blinkPhase = blinkPhase(spec.seed);

    this.group.add(this.bodyGroup);
    const body = new THREE.Mesh(this.track(createPlushieGeometry(bodyParams)), fur);
    body.position.y = bodyCenterY;
    this.bodyGroup.add(this.shadowed(body));
    this.hull(body, { ...bodyParams, radius: bodyRadius + LINE });

    // --- Limb stubs: rounded mittens, no hands, no feet ---
    const armGeometry = this.track(
      new THREE.CapsuleGeometry(spec.arm.radius, spec.arm.length - spec.arm.radius * 2, 6, 12),
    );
    const armHull = this.track(
      new THREE.CapsuleGeometry(spec.arm.radius + LINE, spec.arm.length - spec.arm.radius * 2, 6, 12),
    );
    const legGeometry = this.track(
      new THREE.CapsuleGeometry(spec.leg.radius, spec.leg.length * hh, 6, 12),
    );
    const legHull = this.track(
      new THREE.CapsuleGeometry(spec.leg.radius + LINE, spec.leg.length * hh, 6, 12),
    );
    // Hip height: the joint the feet swing from, just inside the lower belly.
    const legHalf = spec.leg.length * hh * 0.5 + spec.leg.radius;
    const hipY = legHalf * 1.92;
    for (const side of [-1, 1]) {
      // Plush nub arms: fat, short, sunk into the shoulder at the head–body
      // junction, pointing slightly outward-down and barely past the body line.
      const armAngle = -side * THREE.MathUtils.degToRad(90 + 42);
      // The capsule runs along its local +Y and that rolled axis ends at the
      // "hand", so the pivot backs half a length up it to land on the shoulder.
      const armAxis = new THREE.Vector3(-Math.sin(armAngle), Math.cos(armAngle), 0);
      const shoulder = new THREE.Group();
      shoulder.position
        .set(side * (bodyRadius - spec.arm.radius * 0.15), bodyTop - 0.28 * bodyHeight, 0)
        .addScaledVector(armAxis, -spec.arm.length / 2);
      this.group.add(shoulder);
      // Swing axis. Rotating a shoulder about world X barely moves an arm that
      // hangs 42° out to the side — almost no moment arm. The axis perpendicular
      // to the arm WITHIN the xy plane gives the full arc, and sweeps the hand
      // cleanly fore/aft (+angle = forward) on both sides.
      const armEntry = {
        pivot: shoulder,
        side,
        axis: new THREE.Vector3(-armAxis.y, armAxis.x, 0),
      };
      this.arms.push(armEntry);
      if (side === 1) {
        this.punchArm = armEntry;
        // Anchor at the mitten tip: the full arm length out along the arm axis.
        this.handAnchor.position.copy(armAxis).multiplyScalar(spec.arm.length);
        shoulder.add(this.handAnchor);
        // A hand costume shares the anchor gameplay pickups use, and loses to
        // them: see `holdItem`.
        this.socketAnchors.set('hand', [{ node: this.handAnchor, side: 1 }]);
      }

      const arm = new THREE.Mesh(armGeometry, fur);
      arm.position.copy(armAxis).multiplyScalar(spec.arm.length / 2);
      arm.rotation.z = armAngle;
      shoulder.add(this.shadowed(arm));
      this.hullMesh(arm, armHull);

      // The hip sits on the centreline: rotation.x swings in the yz plane, so
      // the foot keeps its own x offset regardless of where the pivot is.
      const hip = new THREE.Group();
      hip.position.set(0, hipY, 0);
      this.group.add(hip);
      this.legs.push({ pivot: hip, side, baseY: hipY });

      // Foot anchor, one per hip, so a boot swings and plants with the leg
      // instead of sliding along the floor. It sits where the foot already is:
      // on the shoe for the panda, on the bare leg nub for the bear — which is
      // why the same Jelly Boots fit both without a per-character table.
      this.socket(
        'feet',
        hip,
        side * (spec.shoe ? 0.19 : 0.2),
        (spec.shoe ? spec.leg.radius * 0.78 : legHalf * 0.92) - hipY,
        spec.shoe ? -spec.leg.radius * 0.9 : 0,
        side as -1 | 1,
      );

      if (spec.shoe) {
        // Tiny black shoe: a low oval sole running forward out from under the
        // belly, capped by the pointed toe. Espresso IS the outline colour, so
        // these need no hull.
        const shoeMaterial = this.toon(spec.shoe.color);
        const soleY = spec.leg.radius * 0.78;
        const soleZ = -spec.leg.radius * 0.9;
        const soleTip = soleZ - spec.leg.radius * 1.9;

        const shoe = new THREE.Mesh(
          this.track(new THREE.SphereGeometry(spec.leg.radius, 20, 14)),
          shoeMaterial,
        );
        shoe.position.set(side * 0.19, soleY - hipY, soleZ);
        shoe.scale.set(1, 0.78, 1.9);
        shoe.rotation.y = side * THREE.MathUtils.degToRad(7);
        hip.add(this.shadowed(shoe));

        // The "piquito": the toe tapers to a point past the belly line.
        const toe = new THREE.Mesh(
          this.track(new THREE.ConeGeometry(spec.leg.radius * 0.86, spec.shoe.toeLength, 18)),
          shoeMaterial,
        );
        toe.position.set(side * 0.19, soleY - hipY, soleTip + spec.shoe.toeLength * 0.28);
        // Lay the cone down so its apex points forward (-z, the face side).
        toe.rotation.x = -Math.PI / 2;
        // Local z is world-up after that rotation: squash it into a flat sole.
        toe.scale.set(1, 1, 0.7);
        hip.add(this.shadowed(toe));
        continue;
      }

      // Legs are barely-there nubs, flush with the floor.
      const leg = new THREE.Mesh(legGeometry, fur);
      leg.position.set(side * 0.2, legHalf * 0.92 - hipY, 0);
      leg.rotation.z = side * THREE.MathUtils.degToRad(10);
      hip.add(this.shadowed(leg));
      this.hullMesh(leg, legHull);
    }

    // --- Ball tail: one fur pompom on the rump, the view the camera lives in ---
    const tailRadius = spec.tail.diameter / 2;
    const bodyDepthScale = spec.body.depth / spec.body.width;
    const tail = new THREE.Mesh(this.track(new THREE.SphereGeometry(tailRadius, 20, 16)), fur);
    // Sits proud of the rump: the hip bulge plus the outline hull push the body
    // surface out past the ellipsoid, so anything under ~1.1× radius vanishes.
    tail.position.set(0, bodyCenterY + bodySemiY * 0.15, bodyRadius * bodyDepthScale * 1.16);
    tail.scale.set(1, 1, 0.82);
    this.bodyGroup.add(this.shadowed(tail));
    this.hullMesh(tail, this.track(new THREE.SphereGeometry(tailRadius + LINE, 20, 16)));

    // --- Bowtie: worn at the neck, in front of the chin overhang ---
    if (spec.bowtie) {
      const tieMaterial = this.toon(spec.bowtie.color);
      const halfWidth = spec.bowtie.width / 2;
      // As high as the chin overhang allows: the head is the widest thing at
      // neck height, so the tie has to clear it in z as well as sit under it.
      const tieY = bodyTop - 0.17 * bodyHeight;
      const tieZ = -bodyRadius * bodyDepthScale * 0.95;

      const knot = new THREE.Mesh(
        this.track(new THREE.SphereGeometry(halfWidth * 0.3, 16, 12)),
        tieMaterial,
      );
      knot.position.set(0, tieY, tieZ);
      knot.scale.set(1, 1.05, 0.7);
      this.bodyGroup.add(this.shadowed(knot));
      this.bowtieParts.push(knot);

      const wingGeometry = this.track(new THREE.ConeGeometry(halfWidth * 0.62, halfWidth, 16));
      for (const side of [-1, 1]) {
        const wing = new THREE.Mesh(wingGeometry, tieMaterial);
        wing.position.set(side * halfWidth * 0.52, tieY, tieZ * 0.97);
        // Apex inward, so the two cones meet behind the knot.
        wing.rotation.z = side * (Math.PI / 2);
        wing.scale.set(1, 1, 0.7);
        this.bodyGroup.add(this.shadowed(wing));
        this.bowtieParts.push(wing);
      }
    }

    // --- Head: the character IS the head. Sunk into the body, no neck. ---
    this.headBaseY = bodyTop - spec.headOverlap * hh + hh / 2;
    this.head.position.set(0, this.headBaseY, -0.03);
    this.group.add(this.head);

    // --- Costume anchors. Empty groups; nothing here draws anything. ---
    //
    // Head and face ride `this.head`, so a hat bobs, tilts and nods with the
    // skull instead of hovering where the skull used to be. Neck, front and
    // back ride `bodyGroup`, so a scarf breathes with the chest the way the
    // tail and the bowtie already do. (`hand` rides the punch arm and `feet`
    // the hips — both registered in the limb loop above.)
    //
    // Every position is in the same head-width = 1.0 units the ChibiSpec is
    // written in, which is why ONE costume catalogue fits both characters
    // without a per-character table: `group.scale` does the rest.
    this.socket('head', this.head, 0, hh / 2, 0);
    // Face sits on the eye plane, just proud of the muzzle, so specs and a
    // snorkel mask land on the eyes rather than inside them.
    this.socket('face', this.head, 0, hh * (0.5 - spec.eye.latitude), -0.44);
    // Neck sits where the bowtie sits — the one flat spot between the chin
    // overhang and the chest, on the front (-z) face.
    this.socket('neck', this.bodyGroup, 0, bodyTop - 0.17 * bodyHeight, -bodyRadius * bodyDepthScale * 0.95);
    // Front is the belly, low enough that an apron or bib hangs clear of a
    // scarf worn at the same time.
    this.socket('front', this.bodyGroup, 0, bodyCenterY + bodySemiY * 0.1, -bodyRadius * bodyDepthScale);
    // Back is high on the shoulders so a cape falls PAST the ball tail rather
    // than starting below it.
    this.socket('back', this.bodyGroup, 0, bodyCenterY + bodySemiY * 0.45, bodyRadius * bodyDepthScale);

    const headParams = {
      radius: 0.5,
      scale: { x: 1, y: hh, z: spec.headDepth },
      lumps: HEAD_LUMPS,
      amplitude: HEAD_LUMP_AMPLITUDE,
      seed: spec.seed + 1,
      bulge: { latitude: 0.62, amplitude: spec.cheekBulge, sigma: 0.18 },
      capFlatten: CHIN_FLATTEN,
      widthSegments: 56,
      heightSegments: 42,
    };
    const skull = new THREE.Mesh(this.track(createPlushieGeometry(headParams)), fur);
    this.head.add(this.shadowed(skull));
    this.hull(skull, { ...headParams, radius: 0.5 + LINE });

    // Latitude → head-local y (latitude measured crown→chin, 0→1).
    const headY = (latitude: number) => hh * (0.5 - latitude);

    // --- Ears at 10-and-2, sunk ~30% into the skull, tilted outward ---
    const earRadius = spec.ear.diameter / 2;
    const earGeometry = this.track(new THREE.SphereGeometry(earRadius, 24, 18));
    const earHullGeometry = this.track(new THREE.SphereGeometry(earRadius + LINE, 24, 18));
    const solidEars = spec.colors.ear === OUTLINE;
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * spec.ear.x, spec.ear.y * hh, 0);
      pivot.rotation.z = -side * THREE.MathUtils.degToRad(spec.ear.tiltDegrees);
      this.head.add(pivot);
      this.ears.push({ pivot, baseY: spec.ear.y * hh });

      const ear = new THREE.Mesh(earGeometry, this.toon(spec.colors.ear));
      ear.scale.set(1, 1, spec.ear.depth);
      pivot.add(this.shadowed(ear));
      // Bubu's ears are already outline-espresso — a hull would be invisible.
      if (!solidEars) {
        const hull = new THREE.Mesh(earHullGeometry, this.outlineMaterial());
        hull.scale.set(1, 1, spec.ear.depth);
        pivot.add(hull);
      }

      if (spec.ear.innerDisc && spec.colors.innerEar) {
        const inner = new THREE.Mesh(
          this.track(new THREE.SphereGeometry(earRadius * spec.ear.innerDisc, 14, 10)),
          this.toon(spec.colors.innerEar),
        );
        inner.position.set(-side * 0.015, -0.005, -earRadius * 0.5);
        inner.scale.set(1, 1, 0.35);
        pivot.add(inner);
      }
    }

    // --- Face: everything tiny, everything in the lower band ---
    const faceMaterial = this.basic(FACE);

    // Dudu's subtle cream muzzle sits behind the mouth.
    if (spec.muzzle && spec.colors.muzzle) {
      const muzzle = new THREE.Mesh(
        this.track(new THREE.SphereGeometry(spec.muzzle.width / 2, 20, 14)),
        this.toon(spec.colors.muzzle),
      );
      // Flat decal, not a snout: one soft ellipse CENTERED on the ω mouth and
      // only a shade lighter than the fur — anything brighter or lower reads
      // as an open white grin (round-2 judge critical, 2026-08-12).
      muzzle.position.set(0, headY(spec.muzzle.latitude), -0.418);
      muzzle.scale.set(1, (spec.muzzle.heightFrac * hh) / spec.muzzle.width, 0.06);
      this.head.add(muzzle);
    }

    // Dense enough that the silhouette reads as a true circle — at 10×8 the
    // rim was a visible polygon once the eyes grew.
    const eyeGeometry = this.track(new THREE.SphereGeometry(spec.eye.diameter / 2, 32, 24));
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(eyeGeometry, faceMaterial);
      eye.position.set(side * (spec.eye.spacing / 2), headY(spec.eye.latitude), -0.45);
      eye.scale.set(1, 1, EYE_FLATTEN);
      // Kept so `animate` can squash them for the blink. The sphere is already
      // flattened in Z, so a blink is purely `scale.y` — no lid geometry, no
      // second material, and it works from any camera angle.
      this.eyes.push(eye);
      this.head.add(eye);
    }

    if (spec.mouth.kind === 'open') {
      // Tiny open lens: espresso rim, pink-red fill, wider than tall.
      // z tracks the eyes, not the old chin position: this high on the skull the
      // face is at its fattest, and -0.44 buries the decal inside the fur.
      const rim = new THREE.Mesh(this.track(new THREE.SphereGeometry(spec.mouth.width / 2, 24, 18)), faceMaterial);
      rim.position.set(0, headY(spec.mouth.latitude), -0.455);
      rim.scale.set(1, spec.mouth.height / spec.mouth.width, 0.3);
      this.head.add(rim);
      // The rose fill must DOMINATE with only a thin espresso ring left of the
      // rim — a fat dark ring scans as a closed nose-dot, not an open mouth
      // (round-2 judge critical, 2026-08-12).
      const fill = new THREE.Mesh(this.track(new THREE.SphereGeometry(spec.mouth.width / 2, 24, 18)), this.basic(MOUTH_FILL));
      fill.position.set(0, headY(spec.mouth.latitude), -0.462);
      fill.scale.set(0.82, (spec.mouth.height / spec.mouth.width) * 0.74, 0.3);
      this.head.add(fill);
    } else {
      // ω cat mouth: two smile arcs joined at a raised center cusp.
      const arc = THREE.MathUtils.degToRad(170);
      const arcGeometry = this.track(new THREE.TorusGeometry(spec.mouth.arcRadius, 0.011, 8, 20, arc));
      for (const side of [-1, 1]) {
        const half = new THREE.Mesh(arcGeometry, faceMaterial);
        half.position.set(side * spec.mouth.arcRadius, headY(spec.mouth.latitude), -0.472);
        // Rotate so the covered arc is centred on the bottom of the circle.
        half.rotation.z = THREE.MathUtils.degToRad(270) - arc / 2;
        this.head.add(half);
      }
    }

    // Blush hugs the face FRONT as a flat decal — a fat disc out at the cheek
    // line breaks the head silhouette in 3/4 view (round-2 judges, 3/3).
    const blushGeometry = this.track(new THREE.SphereGeometry(spec.blush.width / 2, 12, 10));
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(blushGeometry, this.basic(spec.colors.blush));
      cheek.position.set(side * spec.blush.x, headY(spec.blush.latitude), -0.365);
      cheek.scale.set(1, 1 / 1.3, 0.2);
      this.head.add(cheek);
    }

    this.group.scale.setScalar(spec.scale);
  }

  playAction(action: RigAction): number {
    if (this.actionDuration > 0) return 0;
    const duration = ACTION_DURATION[action];
    if (!duration) return 0;
    this.action = action;
    this.actionDuration = duration;
    this.actionElapsed = 0;
    return duration;
  }

  get actionActive(): boolean {
    return this.actionDuration > 0;
  }

  holdItem(item: THREE.Object3D | null): void {
    if (this.heldItem) this.handAnchor.remove(this.heldItem);
    this.heldItem = item;
    if (item) this.handAnchor.add(item);
    // Gameplay always wins the hand: a picked-up item hides the hand costume
    // rather than fighting it for the same anchor. Dropping the item brings
    // the costume back.
    for (const node of this.worn.get('hand') ?? []) node.visible = !item;
  }

  anchors(socket: CostumeSocket): readonly CostumeAnchor[] {
    return this.socketAnchors.get(socket) ?? [];
  }

  wear(
    socket: CostumeSocket,
    build: ((anchor: CostumeAnchor) => THREE.Object3D) | null,
  ): readonly THREE.Object3D[] {
    const anchors = this.socketAnchors.get(socket);
    if (!anchors) return [];

    const removed = this.worn.get(socket) ?? [];
    for (const node of removed) node.parent?.remove(node);
    this.worn.delete(socket);

    if (build) {
      const added = anchors.map((anchor) => {
        const node = build(anchor);
        anchor.node.add(node);
        return node;
      });
      this.worn.set(socket, added);
      if (socket === 'hand' && this.heldItem) for (const node of added) node.visible = false;
    }

    // The bowtie is character identity, so a scarf HIDES it rather than
    // replacing it — the panda is still the panda underneath.
    if (socket === 'neck') {
      for (const part of this.bowtieParts) part.visible = !build;
    }
    return removed;
  }

  animate(delta: number, elapsed: number, speed: number): void {
    // One-shot action clock (punch). Runs on real delta so reduced motion
    // (delta 0) freezes it mid-pose for stable captures.
    if (this.actionDuration > 0) {
      this.actionElapsed += delta;
      if (this.actionElapsed >= this.actionDuration) {
        this.actionDuration = 0;
        this.actionElapsed = 0;
        this.action = null;
      }
    }
    // Blink. Integrated on delta for the same reason the action clock is: a
    // capture with `--freeze` must hold whatever lid position it caught, and an
    // `elapsed`-driven blink would keep going and flake every baseline.
    this.blinkClock += delta;
    const lid = blinkLid(this.blinkClock, this.blinkPhase);
    for (const eye of this.eyes) {
      // A shut eye is a short dark bar, not a missing eye — LID_FLOOR keeps the
      // espresso visible — and it spreads slightly as it closes, which is the
      // squash-and-stretch that makes the blink read at chase-camera distance.
      eye.scale.set(1 + LID_SPREAD * (1 - lid), LID_FLOOR + (1 - LID_FLOOR) * lid, EYE_FLATTEN);
    }

    // Gait runs off an INTEGRATED phase rather than `elapsed * frequency`, so
    // speeding up or stopping changes cadence without snapping the cycle to a
    // new phase — that snap is what makes procedural walks look mechanical.
    // Cadence is DISTANCE-locked, not a fixed frequency: one step per
    // STEP_LENGTH of ground covered. A fixed cadence is what makes a character
    // look like it is skating — the body travels metres while the feet make one
    // slow stride. Little characters take little steps, so going faster means
    // more steps, not a longer reach. Floored so the idle keeps a slow pulse,
    // ceilinged so a dash scurries instead of strobing.
    const STEP_LENGTH = 2.0;
    this.gaitPhase += delta * THREE.MathUtils.clamp((speed / STEP_LENGTH) * Math.PI, 3, 30);
    const step = Math.sin(this.gaitPhase);

    // A footfall is a zero-crossing of the swing — the moment a leg passes under the
    // body, alternating feet every half-cycle. Gated on real ground speed because the
    // gait keeps a slow idle pulse (see STEP_LENGTH's clamp floor above) that must
    // never itself sound like walking.
    if (speed > FOOTSTEP_SPEED_THRESHOLD) {
      const sign = step >= 0 ? 1 : -1;
      if (this.lastStepSign !== 0 && sign !== this.lastStepSign) this.stepPending = true;
      this.lastStepSign = sign;
    } else {
      this.lastStepSign = 0;
    }

    // `stride` is normalised on the WALK speed (12) and deliberately left free
    // to run past 1 — the dash multiplier is 2.1×, so a sprint reaches ~2.1 and
    // gets genuinely bigger arcs instead of saturating at the walk's clamp.
    // `gait` is the clamped version, for the parts that shouldn't double.
    const stride = THREE.MathUtils.clamp(speed / 12, 0, 2.1);
    const gait = Math.min(stride, 1);

    // Breathing: one slow swell on its own clock, always on. Scaling the torso
    // group from the floor up means the belly rises instead of the feet sinking.
    const breath = Math.sin(elapsed * 2.3);
    const swell = 1 + breath * 0.016;
    this.bodyGroup.scale.set(swell, 1 + breath * 0.01, swell);

    // Arms and legs counter-swing (opposite arm to leg, the way people walk).
    // Both keep a sliver of motion at rest so the idle pose never freezes.
    const armSwing = THREE.MathUtils.degToRad(1.6 + stride * 24);
    const legSwing = THREE.MathUtils.degToRad(0.8 + stride * 26);
    const armOverlay = this.armOverlayAngle();
    for (const arm of this.arms) {
      const overlay = arm === this.punchArm ? armOverlay : 0;
      arm.pivot.quaternion.setFromAxisAngle(
        arm.axis,
        -step * arm.side * armSwing + breath * 0.05 + overlay,
      );
    }
    for (const leg of this.legs) {
      const swing = step * leg.side * legSwing;
      leg.pivot.rotation.x = swing;
      // Swinging about a hip lifts the foot at BOTH ends of the arc, so the
      // planted foot would skate above the floor. Drop the pivot by exactly
      // that arc height; the deliberate lift then only touches the forward foot.
      const arcRise = leg.baseY * (1 - Math.cos(swing));
      leg.pivot.position.y =
        leg.baseY - arcRise + Math.max(0, step * leg.side) * stride * 0.05;
    }

    // Head bob: two bobs per gait cycle = one per footfall, riding the breath
    // so the head never sinks into a swelling chest. Kept small — the head is
    // most of the silhouette, so what reads as a bob on a body reads as a
    // wobble here. The tilt follows the waddle rather than its own clock: two
    // unsynced sine waves on one head scan as jitter, not as walking.
    // One bob per gait CYCLE, not per footfall: the cadence is now high enough
    // that per-footfall would strobe, and the head is most of the silhouette.
    const wobble = Math.min(speed / 60, 0.02);
    const nod = this.talkNodAngle();
    this.head.position.y =
      this.headBaseY + this.bodyTop * breath * 0.01 + Math.sin(this.gaitPhase) * wobble;
    this.head.rotation.z = step * gait * THREE.MathUtils.degToRad(1.1);
    // Written every frame, not only while talking: an overlay that is merely
    // stopped rather than zeroed leaves the head frozen at its last nod angle.
    this.head.rotation.x = nod;
    // Ears trail the bob slightly for a springy plush feel — and a nod flings
    // them, which is most of what sells the babble at chase-camera distance.
    const flop = Math.sin(this.gaitPhase + 0.6) * wobble * 0.45 - nod * 0.05;
    for (const [index, ear] of this.ears.entries()) {
      ear.pivot.position.y = ear.baseY + flop * (index === 0 ? 1 : 0.85);
    }
    // A waddle roll sells the walk. It leans a little further at a sprint, but
    // nowhere near proportionally — past a couple of degrees it reads drunk.
    this.group.rotation.z = step * Math.min(stride, 1.6) * THREE.MathUtils.degToRad(1.2);
  }

  consumeFootstep(): boolean {
    if (!this.stepPending) return false;
    this.stepPending = false;
    return true;
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.gradientMap.dispose();
  }

  /**
   * The current action's pose as an additive angle on the punch arm's swing
   * axis (+ = hand forward). One arm carries both gestures, so they can never
   * play at once and never need blending.
   */
  private armOverlayAngle(): number {
    if (this.actionDuration <= 0) return 0;
    const t = this.actionElapsed / this.actionDuration;
    // Punch: cartoon anticipation — pull back, whip well past the walk's maximum
    // arc, then ease home.
    if (this.action === 'punch') {
      if (t < 0.3) return -0.7 * (t / 0.3);
      if (t < 0.55) return -0.7 + 2.6 * ((t - 0.3) / 0.25);
      return 1.9 * (1 - (t - 0.55) / 0.45);
    }
    // Wave: raise the mitten high, flap it three times, put it down. The sine
    // envelope does the raise AND the lower, so the arm never snaps back to the
    // gait pose — and it scales the flap too, so the wiggle grows and fades with
    // the raise instead of jittering an arm that is still on its way up.
    if (this.action === 'wave') {
      const envelope = Math.sin(Math.PI * t) ** 0.6;
      return envelope * (2.05 + 0.42 * Math.sin(t * Math.PI * 6));
    }
    return 0;
  }

  /**
   * Talk pose: a run of small nods on the head's pitch axis, enveloped so the
   * first and last are gentler than the middle ones. Small on purpose — the head
   * is most of the silhouette, so what reads as a nod on a body reads as a
   * whole-character lurch here.
   */
  private talkNodAngle(): number {
    if (this.actionDuration <= 0 || this.action !== 'talk') return 0;
    const t = this.actionElapsed / this.actionDuration;
    return Math.sin(Math.PI * t) * 0.17 * Math.sin(t * Math.PI * 5);
  }

  private socket(
    name: CostumeSocket,
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    side: -1 | 1 = 1,
  ): void {
    const node = new THREE.Group();
    node.position.set(x, y, z);
    parent.add(node);
    const list = this.socketAnchors.get(name);
    if (list) list.push({ node, side });
    else this.socketAnchors.set(name, [{ node, side }]);
  }

  private track<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.push(geometry);
    return geometry;
  }

  /**
   * Toon material plus a fresnel rim.
   *
   * The rim is what makes a plushie read as soft rather than as painted
   * plastic: real fur catches light around the silhouette where you are looking
   * along the surface instead of into it. It costs ZERO extra draw calls
   * because it is a term added inside the material that is already being drawn,
   * which is the whole reason it is worth doing before anything geometric.
   *
   * `vViewPosition` is `-mvPosition.xyz` (meshtoon.glsl.js:42) so it points
   * from the fragment toward the camera, and `normal` is the view-space normal
   * that `<normal_fragment_begin>` has already computed by the time
   * `<opaque_fragment>` runs. Both are therefore in the same space and the dot
   * product is meaningful without any extra matrices.
   */
  private toon(color: string): THREE.MeshToonMaterial {
    const material = new THREE.MeshToonMaterial({ color, gradientMap: this.gradientMap });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uRimColor = { value: new THREE.Color(RIM_COLOR) };
      shader.uniforms.uRimPower = { value: RIM_POWER };
      shader.uniforms.uRimStrength = { value: RIM_STRENGTH };
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uRimColor;
           uniform float uRimPower;
           uniform float uRimStrength;`,
        )
        // AFTER <opaque_fragment>, not before: that chunk is what assigns
        // gl_FragColor in the first place, so injecting ahead of it would write
        // into a value that is about to be overwritten — a rim that compiles,
        // costs a shader recompile, and renders nothing.
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
           float rimFacing = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
           gl_FragColor.rgb += uRimColor * pow(1.0 - rimFacing, uRimPower) * uRimStrength;`,
        );
    };
    // Three caches compiled programs by a key that does NOT include
    // onBeforeCompile's edits. Without this, a patched and an unpatched
    // MeshToonMaterial with the same parameters would collide in that cache and
    // whichever compiled first would be handed to both — the classic symptom
    // being the rim appearing or vanishing depending on draw order.
    material.customProgramCacheKey = () => 'toon-rim';
    this.materials.push(material);
    return material;
  }

  private basic(color: string): THREE.MeshBasicMaterial {
    const material = new THREE.MeshBasicMaterial({ color });
    this.materials.push(material);
    return material;
  }

  private outlineMaterial(): THREE.MeshBasicMaterial {
    const material = new THREE.MeshBasicMaterial({ color: OUTLINE, side: THREE.BackSide });
    this.materials.push(material);
    return material;
  }

  /** Outline hull from a re-generated plushie geometry (same seed, +LINE radius). */
  private hull(mesh: THREE.Mesh, params: Parameters<typeof createPlushieGeometry>[0]): void {
    const shell = new THREE.Mesh(this.track(createPlushieGeometry(params)), this.outlineMaterial());
    shell.position.copy(mesh.position);
    mesh.parent?.add(shell);
  }

  /** Outline hull for simple primitives that already have an inflated twin. */
  private hullMesh(mesh: THREE.Mesh, hullGeometry: THREE.BufferGeometry): void {
    const shell = new THREE.Mesh(hullGeometry, this.outlineMaterial());
    shell.position.copy(mesh.position);
    shell.rotation.copy(mesh.rotation);
    shell.scale.copy(mesh.scale);
    mesh.parent?.add(shell);
  }

  private shadowed(mesh: THREE.Mesh): THREE.Mesh {
    // Cast onto the floor but never self-receive: projected shadows crawl
    // across the lumpy plushie surface as ring artifacts, and the stickers
    // have no shadows on the fur anyway.
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    return mesh;
  }
}

// Modeled after the real Bubu & Dudu sticker characters — Alan's explicit
// go-ahead, 2026-08-12 ("try to model them as they are"). The repo remains
// PRIVATE; see CLAUDE.md's IP note before publishing anything.

/** Bubu — the white panda. Panda-ness is all in the dark ears: no eye patches. */
export function createHeroRig(): CharacterRig {
  return new ChibiRig(BUBU_SPEC);
}

/** Dudu — the tan-brown bear: cream inner ears + muzzle, peach blush, chunkier. */
export function createCompanionRig(): CharacterRig {
  return new ChibiRig(DUDU_SPEC);
}
