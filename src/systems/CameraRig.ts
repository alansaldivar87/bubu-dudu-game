import * as THREE from 'three';
import { fitArmToRoom, type RoomVolume } from './InteriorCamera';

/** Keeps the orbit off the ground and out of the player's scalp. */
const MIN_PITCH = THREE.MathUtils.degToRad(6);
const MAX_PITCH = THREE.MathUtils.degToRad(72);

/**
 * Pinch/scroll zoom clamps for the street arm's radius.
 *
 * 7 keeps the lens outside the player model at the shallowest pitch (6°: at
 * radius 7 that is ~6.96 m horizontal, 0.73 m up — still a third-person shot,
 * not a nose-cam) and away from wall clipping in the tightest streets. 32 sits
 * just past the widest curated vantage in Game.ts (the 26/11 helicopter shot,
 * radius ~28.2) so zooming out from any cinematic vantage still has headroom
 * without drifting past the world's render distance (camera far plane 900).
 */
const MIN_RADIUS = 7;
const MAX_RADIUS = 32;
/** How far past the player the camera aims, so the road ahead stays framed. */
const LOOK_AHEAD = 1.2;
/** Impact-shake length. Short and quadratic-decayed — a thump, not an earthquake. */
const SHAKE_DURATION = 0.28;

/**
 * The indoor arm: 3.40 back, 1.55 up (radius 3.74, pitch 24.5°).
 *
 * The street arm is 17.00 back and 8.50 up, which inside a room with a 2.70
 * ceiling means a camera on the roof looking down through a missing lid — the
 * shop reads as a doll's house rather than a place you walked into. 3.40 is the
 * shortest arm that still frames the pair plus the counter they are standing at,
 * and 1.55 sits above a 1.37 character and below the 2.70 ceiling with room for
 * the shoulder lift to work.
 */
const INTERIOR_DISTANCE = 3.4;
const INTERIOR_HEIGHT = 1.55;

/**
 * Seconds to cross between the street arm and the indoor arm.
 *
 * Slow enough to read as the camera walking in with you, fast enough that the
 * 13.60 m of arm is gone before a 5-year-old has crossed a 9 m shop. Below ~0.2
 * it snaps and reads as a cut; above ~0.5 the camera is still outside when the
 * player reaches the counter.
 */
const INTERIOR_BLEND_SECONDS = 0.32;

/** Where the arm pivots — the pair's eyeline, not their feet. */
const PIVOT_HEIGHT = 1.05;

/** Radians per second the indoor camera swings itself back behind the player. */
const ALIGN_RATE = 2.6;

/**
 * Third-person orbit camera. The follow offset is stored in polar form
 * (radius / yaw / pitch) so the right stick can swing it around the player,
 * and `yaw` is published for gameplay to make movement camera-relative.
 */
export class CameraRig {
  private readonly desiredPosition = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();

  private radius = 1;
  /** Street-arm radius at construction — where a zoom reset snaps back to. */
  private readonly defaultRadius: number;
  private yawValue = 0;
  private pitch = 0;
  /** Horizontal length of `offset`, cached for the look-ahead direction. */
  private horizontal = 1;
  private shakeRemaining = 0;
  private shakeAmplitude = 0;

  /** The room the pair is standing in, or null on the street. */
  private room: RoomVolume | null = null;
  /** 0 street arm .. 1 indoor arm. Eased, so the doorway is a move and not a cut. */
  private interiorBlend = 0;
  /** Published for diagnostics: how much of the arm the room left standing. */
  private armScale = 1;
  private armThroughDoor = false;
  private readonly pivot = new THREE.Vector3();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    offset = new THREE.Vector3(0, 9.5, 9.5),
  ) {
    this.setOffset(offset.x, offset.y, offset.z);
    this.defaultRadius = this.radius;
  }

  /** Camera heading in radians. Movement is rotated by this so "left" is always screen-left. */
  get yaw(): number {
    return this.yawValue;
  }

  /** Test-hook seam: portrait/inspection captures need a lower camera pitch. */
  setOffset(x: number, y: number, z: number): void {
    const horizontal = Math.hypot(x, z);
    this.radius = Math.hypot(horizontal, y);
    this.pitch = THREE.MathUtils.clamp(Math.atan2(y, horizontal), MIN_PITCH, MAX_PITCH);
    this.yawValue = horizontal > 1e-4 ? Math.atan2(x, z) : 0;
    this.applyOffset();
  }

  /** Right stick / mouse look: orbit around the player. Radians. */
  orbit(deltaYaw: number, deltaPitch: number): void {
    if (deltaYaw === 0 && deltaPitch === 0) return;
    this.yawValue += deltaYaw;
    this.pitch = THREE.MathUtils.clamp(this.pitch + deltaPitch, MIN_PITCH, MAX_PITCH);
    this.applyOffset();
  }

  /** Current arm length, world units. Published for diagnostics/HUD zoom readouts. */
  get zoomRadius(): number {
    return this.radius;
  }

  /**
   * Pinch / wheel zoom: move the street arm in or out. `deltaRadius` is world
   * units, positive = zoom out (arm lengthens). Clamped to [MIN_RADIUS,
   * MAX_RADIUS] same as `orbit()` clamps pitch — a gesture cannot punch the
   * lens through the player or fling it past the world's render distance.
   *
   * Only moves the STREET arm: indoors the rig blends to a fixed short arm
   * (`INTERIOR_DISTANCE`/`INTERIOR_HEIGHT`) regardless of `radius`, so a pinch
   * indoors banks a radius change that becomes visible the moment the pair
   * steps back outside rather than fighting the room's own framing.
   */
  zoom(deltaRadius: number): void {
    if (deltaRadius === 0) return;
    this.radius = THREE.MathUtils.clamp(this.radius + deltaRadius, MIN_RADIUS, MAX_RADIUS);
    this.applyOffset();
  }

  /**
   * Recenter: snap the street arm back to its construction-time radius.
   *
   * The escape hatch for a player who has pinched/scrolled to a distance she
   * doesn't like and can't judge how to undo by feel (kids-ux-guardian) — one
   * double-tap always returns to a known-good shot, same as `zoom()`'s clamp
   * guarantees she can never gesture the camera somewhere broken.
   */
  resetZoom(): void {
    this.radius = this.defaultRadius;
    this.applyOffset();
  }

  /** Current arm elevation in radians. The other half of the polar arm. */
  get pitchAngle(): number {
    return this.pitch;
  }

  /**
   * Set the arm's polar terms directly — the cinematic seam.
   *
   * `IntroSequence` eases the opening shot from a high wide arm down to the
   * normal chase arm by calling this every frame. Deliberately NOT a separate
   * override that the rig blends against: the opening ENDS on the rig's own
   * live radius and pitch, so driving the real terms means the last cinematic
   * frame and the first played frame are the same arm and there is nothing to
   * hand back. Same clamps as `orbit()`/`zoom()`, so a cinematic cannot reach a
   * vantage a player could not.
   */
  setArm(radius: number, pitch: number): void {
    this.radius = THREE.MathUtils.clamp(radius, MIN_RADIUS, MAX_RADIUS);
    this.pitch = THREE.MathUtils.clamp(pitch, MIN_PITCH, MAX_PITCH);
    this.applyOffset();
  }

  /**
   * Impact screenshake: `strength` is the world-unit jitter amplitude. The
   * caller gates on reduced motion; the rig just plays what it's told.
   */
  impulse(strength: number): void {
    this.shakeRemaining = SHAKE_DURATION;
    this.shakeAmplitude = Math.max(this.shakeAmplitude, strength);
  }

  /**
   * Hand the rig the room the pair is standing in, or null for the street.
   *
   * The rig owns the *timing* and the caller owns the *fact*: `Game` answers
   * "which shop floor is under their feet" once per frame and the blend, the arm
   * and the wall test all live here. Setting the same room twice is free.
   */
  setInterior(room: RoomVolume | null): void {
    this.room = room;
  }

  /**
   * Finish the indoor blend immediately.
   *
   * Teleports and captures both need this: `setState('bakery-interior')` puts the
   * pair on the shop floor and the inspector photographs the very next frame, so
   * a blend still 0.3 s from home would bake a half-outdoor arm into the baseline.
   */
  snapInterior(): void {
    this.interiorBlend = this.room ? 1 : 0;
  }

  /** Blend weight of the indoor arm, 0..1. Published as a diagnostic. */
  get interiorWeight(): number {
    return this.interiorBlend;
  }

  /** Fraction of the arm the room left standing this frame (1 = unobstructed). */
  get armClearance(): number {
    return this.armScale;
  }

  /** True when the arm is trailing out through the open doorway. */
  get armInDoorway(): boolean {
    return this.armThroughDoor;
  }

  /**
   * Swing the indoor camera back behind a heading, at most `delta`-worth.
   *
   * Only ever called indoors and only while the player is walking under their own
   * steam: a room is too small to orbit in, and a five-year-old who never touches
   * the right stick would otherwise spend the whole shop staring at Bubu's face.
   * Manual orbit still wins — `Game` skips this on any frame the stick moved.
   */
  alignBehind(heading: number, delta: number): void {
    let error = heading - this.yawValue;
    // Shortest way round: without this the camera takes the long way when the
    // player turns through the -pi/pi seam, which reads as a spin, not a follow.
    error = Math.atan2(Math.sin(error), Math.cos(error));
    const step = Math.min(1, ALIGN_RATE * delta);
    this.yawValue += error * step;
    this.applyOffset();
  }

  snapTo(target: THREE.Vector3): void {
    // Snaps are for captures — a mid-shake camera would wobble the baseline.
    this.shakeRemaining = 0;
    this.shakeAmplitude = 0;
    this.snapInterior();
    this.resolveDesired(target);
    this.camera.position.copy(this.desiredPosition);
    this.lookTarget.copy(target).add(new THREE.Vector3(0, 0.4, 0));
    this.camera.lookAt(this.lookTarget);
  }

  update(delta: number, target: THREE.Vector3, lag: number): void {
    const goal = this.room ? 1 : 0;
    if (this.interiorBlend !== goal) {
      const step = delta / INTERIOR_BLEND_SECONDS;
      this.interiorBlend =
        goal > this.interiorBlend
          ? Math.min(goal, this.interiorBlend + step)
          : Math.max(goal, this.interiorBlend - step);
    }
    this.resolveDesired(target);
    const factor = 1 - Math.exp(-delta / Math.max(0.001, lag));
    this.camera.position.lerp(this.desiredPosition, factor);
    // Aim just past the player, along the camera's own heading — a fixed -Z
    // lead would swing off to the side as soon as the orbit turns.
    const lead = LOOK_AHEAD / Math.max(this.horizontal, 1e-4);
    this.lookTarget.set(
      target.x - this.offset.x * lead,
      target.y + 0.35,
      target.z - this.offset.z * lead,
    );
    this.camera.lookAt(this.lookTarget);

    // Impact shake, applied AFTER lookAt so it jitters the frame, not the aim.
    // Deterministic (time-based sines, no rng); quadratic decay dies cleanly.
    if (this.shakeRemaining > 0) {
      this.shakeRemaining = Math.max(0, this.shakeRemaining - delta);
      const decay = this.shakeRemaining / SHAKE_DURATION;
      const amp = this.shakeAmplitude * decay * decay;
      const t = (SHAKE_DURATION - this.shakeRemaining) * 43;
      this.camera.position.x += Math.sin(t) * amp;
      this.camera.position.y += Math.sin(t * 1.31 + 1.7) * amp * 0.6;
      if (this.shakeRemaining === 0) this.shakeAmplitude = 0;
    }
  }

  /**
   * Where the camera wants to be this frame, room and all.
   *
   * Three steps, in this order. Blend the street arm toward the indoor arm in
   * POLAR terms — lerping the two Cartesian offsets would swing the camera
   * through the floor on the way, because the two vectors differ in length by
   * 13.6 m. Then pull the arm in until it fits the room. Then lift what is left,
   * so a camera crushed against the back wall becomes an over-the-shoulder shot
   * rather than a close-up of the back of Bubu's head.
   *
   * The pull-in is weighted by the same blend, so nothing snaps at the threshold:
   * on the frame the player crosses it the room is already known but its walls
   * only get a vote worth `blend`.
   */
  private resolveDesired(target: THREE.Vector3): void {
    const room = this.room;
    const blend = this.interiorBlend;
    if (!room || blend <= 0) {
      this.armScale = 1;
      this.armThroughDoor = false;
      this.desiredPosition.copy(target).add(this.offset);
      return;
    }

    const interiorRadius = Math.hypot(INTERIOR_DISTANCE, INTERIOR_HEIGHT);
    const interiorPitch = Math.atan2(INTERIOR_HEIGHT, INTERIOR_DISTANCE);
    const radius = THREE.MathUtils.lerp(this.radius, interiorRadius, blend);
    const pitch = THREE.MathUtils.lerp(this.pitch, interiorPitch, blend);
    const horizontal = Math.cos(pitch) * radius;
    this.desiredPosition.set(
      target.x + Math.sin(this.yawValue) * horizontal,
      target.y + Math.sin(pitch) * radius,
      target.z + Math.cos(this.yawValue) * horizontal,
    );

    this.pivot.set(target.x, target.y + PIVOT_HEIGHT, target.z);
    const fit = fitArmToRoom(room, this.pivot, this.desiredPosition);
    this.armScale = fit.scale;
    this.armThroughDoor = fit.throughDoor;
    const scale = THREE.MathUtils.lerp(1, fit.scale, blend);
    this.desiredPosition.sub(this.pivot).multiplyScalar(scale).add(this.pivot);
    this.desiredPosition.y += fit.lift * blend;
  }

  private applyOffset(): void {
    this.horizontal = Math.cos(this.pitch) * this.radius;
    this.offset.set(
      Math.sin(this.yawValue) * this.horizontal,
      Math.sin(this.pitch) * this.radius,
      Math.cos(this.yawValue) * this.horizontal,
    );
  }
}
