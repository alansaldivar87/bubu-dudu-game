import * as THREE from 'three';
import {
  createHeroRig,
  type CharacterRig,
  type CostumeAnchor,
  type CostumeSocket,
  type RigAction,
} from '../characters/CharacterRig';
import {
  FixedStepper,
  PLAYER_MOTOR,
  createController,
  type CharacterMotorConfig,
  type KinematicController,
  type MotorIntent,
} from '../physics/CharacterController';
import {
  createColliderWorld,
  type ColliderWorld,
  type GroundSampler,
} from '../physics/ColliderWorld';

export type PlayerTuning = {
  /**
   * Walk speed in m/s. §4.2 mandates 5.20 (retuned 2026-08-13 from 4.20; the
   * pre-standard value was 12, 8.8 body-heights/s). Anything above the §4.2 run
   * speed is treated as a pre-standard value and the motor's own constants are
   * used instead, so a stale caller cannot reintroduce the wrong scale.
   */
  speed: number;
  dashMultiplier: number;
  acceleration: number;
};

export type ArenaBounds = {
  halfWidth: number;
  halfDepth: number;
};

export type { GroundSampler };

/**
 * The slice of `InputController` the player actually consumes. Declared structurally so
 * `Game.ts` keeps compiling before the jump binding lands, and starts feeding real jumps
 * the moment it does — no coordinated edit required.
 */
export interface PlayerInput {
  readMovement(target: THREE.Vector2): THREE.Vector2;
  isDashHeld(): boolean;
  isJumpHeld?(): boolean;
  /** Edge-triggered: returns true once per press, then clears. */
  consumeJumpPressed?(): boolean;
}

/** §1.4: the rig's lowest point sits 0.02 below its origin, so lift it onto its feet. */
const FOOT_LIFT = 0.02;

/**
 * Backflip length in seconds. Shorter than the double-jump's guaranteed hang time
 * (0.42 s up + the fall), so the rotation always completes in the air; landing early
 * anyway (clipped a ledge) snaps it finished rather than standing mid-somersault.
 */
const FLIP_DURATION = 0.55;
/** Max run-stoop lean (rad) at full sprint — the classic cartoon head-down charge. */
const MAX_LEAN = 0.32;

export class Player {
  readonly group = new THREE.Group();

  /** Sampler the fallback collider world reads; swapped every frame by update(). */
  private groundSampler: GroundSampler = () => 0;
  /**
   * Terrain-only stand-in so the motor is fully functional before the integrator hands
   * over the real baked world. Gravity, slopes, jumping and snapping all work against it;
   * only props and buildings are missing.
   */
  private readonly fallbackWorld: ColliderWorld = createColliderWorld((x, z) =>
    this.groundSampler(x, z),
  );

  private readonly controller: KinematicController = createController(
    this.fallbackWorld,
    PLAYER_MOTOR,
  );

  /** Aliases the motor's own vector, so `player.velocity.set(0,0,0)` really stops it. */
  readonly velocity: THREE.Vector3 = this.controller.velocity;

  private readonly stepper = new FixedStepper();
  private readonly move = new THREE.Vector2();
  private readonly renderPose = new THREE.Vector3();
  private readonly lastWritten = new THREE.Vector3(NaN, NaN, NaN);
  private readonly intent: MotorIntent = {
    move: { x: 0, z: 0 },
    jumpPressed: false,
    jumpHeld: false,
    run: false,
  };

  // Visuals live behind the CharacterRig seam so final art swaps cleanly.
  private readonly rig: CharacterRig;
  /**
   * Whole-body pitch pivot at capsule mid-height, between `group` (yawed to the heading)
   * and the rig. rotation.x here is in heading space: negative pitches the nose down
   * (run-stoop), positive tips the head backward (backflip). Both effects compose on
   * this one axis, so they can never fight the yaw or the squash scale.
   */
  private readonly tiltPivot = new THREE.Group();
  private readonly pivotHeight: number;
  private queuedJump = false;
  /** Squash-stretch state: +1 pancake on landing, -1 stretched on launch. */
  private squash = 0;
  private squashVelocity = 0;
  /** Run-stoop lean, smoothed so it eases in and out with speed. */
  private lean = 0;
  /** Seconds left of backflip; 0 = not flipping. */
  private flipRemaining = 0;
  private lastAirJumpCount = 0;

  constructor(rig: CharacterRig = createHeroRig()) {
    this.rig = rig;
    // Rotating about mid-height keeps both the flip and the stoop centred on the body:
    // the rig is pushed DOWN inside the pivot by the same amount the pivot is raised,
    // so the rest pose is pixel-identical to the pre-pivot scene graph.
    this.pivotHeight = this.controller.config.capsuleHeight / 2;
    this.tiltPivot.position.y = this.pivotHeight;
    this.rig.group.position.y = FOOT_LIFT - this.pivotHeight;
    this.tiltPivot.add(this.rig.group);
    this.group.add(this.tiltPivot);
    this.fallbackWorld.bake();
  }

  get motor(): Readonly<CharacterMotorConfig> {
    return this.controller.config;
  }

  get grounded(): boolean {
    return this.controller.ground.grounded;
  }

  /**
   * True once per footfall, but only while grounded — mid-air the legs keep
   * animating from residual speed, and a footstep sound then would land on
   * nothing. Always drains the rig's pending flag so an airborne cycle can't
   * queue up a sound for the moment she lands.
   */
  consumeFootstep(): boolean {
    const stepped = this.rig.consumeFootstep();
    return stepped && this.grounded;
  }

  /** Hand the motor the real baked world once `World` has populated and baked it. */
  attachPhysics(world: ColliderWorld): void {
    this.controller.setWorld(world);
  }

  /** Buffered jump for callers without an input binding (test hooks, scripted demos). */
  requestJump(): void {
    this.queuedJump = true;
  }

  /**
   * Start a punch swing. Returns its duration in seconds, or 0 if the rig is
   * already mid-action (the cooldown — callers treat 0 as "refused").
   */
  punch(): number {
    return this.perform('punch');
  }

  /**
   * Play a cosmetic one-shot on the rig (punch, wave, talk). Returns its
   * duration in seconds, or 0 if the rig is already mid-action — the rig IS the
   * cooldown, and callers treat 0 as "refused".
   */
  perform(action: RigAction): number {
    if (this.rig.actionActive) return 0;
    return this.rig.playAction(action);
  }

  /** Unit facing direction on the ground plane (rigs are modeled facing -Z). */
  heading(out: THREE.Vector3): THREE.Vector3 {
    const yaw = this.group.rotation.y;
    return out.set(-Math.sin(yaw), 0, -Math.cos(yaw));
  }

  /** Put an item (e.g. the mallet) in the character's hand; null clears. */
  holdItem(item: THREE.Object3D | null): void {
    this.rig.holdItem(item);
  }

  /**
   * The dressable seam. The wardrobe drives the rig through this and never
   * touches character identity — see [WARDROBE.md](../../docs/WARDROBE.md) §1.
   */
  get costumeRig(): CharacterRig {
    return this.rig;
  }

  /** Wear a costume piece on one socket; null takes it off. Returns removed nodes. */
  wear(
    socket: CostumeSocket,
    build: ((anchor: CostumeAnchor) => THREE.Object3D) | null,
  ): readonly THREE.Object3D[] {
    return this.rig.wear(socket, build);
  }

  teleport(x: number, y: number, z: number): void {
    this.controller.teleport(x, y, z);
    this.stepper.reset();
    this.squash = 0;
    this.squashVelocity = 0;
    this.lean = 0;
    this.flipRemaining = 0;
    this.lastAirJumpCount = this.controller.airJumpCount;
    this.tiltPivot.rotation.x = 0;
    this.writePose(1);
  }

  update(
    delta: number,
    elapsed: number,
    input: PlayerInput,
    tuning: PlayerTuning,
    bounds: ArenaBounds,
    ground: GroundSampler,
    cameraYaw = 0,
  ): void {
    this.groundSampler = ground;
    this.adoptExternalMoves();
    this.applyTuning(tuning);

    input.readMovement(this.move);
    // Input is camera-relative: rotating the stick vector by the camera heading
    // keeps "left" pointing screen-left however far the right stick has orbited.
    const sin = Math.sin(cameraYaw);
    const cos = Math.cos(cameraYaw);
    this.intent.move.x = this.move.x * cos + this.move.y * sin;
    this.intent.move.z = -this.move.x * sin + this.move.y * cos;
    this.intent.run = input.isDashHeld();
    this.intent.jumpHeld = input.isJumpHeld?.() ?? false;
    // A press survives frames that consumed no substep, so a jump is never eaten by a
    // fast frame; the motor's own 0.14 s buffer covers the rest.
    const pressed = (input.consumeJumpPressed?.() ?? false) || this.queuedJump;
    this.intent.jumpPressed = this.intent.jumpPressed || pressed;
    if (this.intent.jumpPressed) this.intent.jumpHeld = true;
    this.queuedJump = false;

    const wasAirborne = !this.controller.ground.grounded;
    const impact = this.controller.velocity.y;
    const launching = this.intent.jumpPressed && !wasAirborne;

    // Fixed 1/120 s substeps: same input + same seed => bit-identical state at step N,
    // which is what makes --freeze captures repeatable (§4.2).
    const alpha = this.stepper.advance(delta, (fixedDt) => {
      this.controller.step(fixedDt, this.intent);
      this.intent.jumpPressed = false;
    });

    // §4.2: resolve collisions FIRST, clamp to the arena AFTER. The shipped order was
    // inverted, which let the world push the player back outside with no re-clamp.
    this.clampToArena(bounds);

    if (wasAirborne && this.controller.ground.grounded) this.land(impact);
    if (launching) this.squash = -0.3;

    // The motor counted an air jump this frame: stretch like a launch and start the
    // backflip. Polling the monotonic counter keeps physics ignorant of visuals.
    if (this.controller.airJumpCount !== this.lastAirJumpCount) {
      this.lastAirJumpCount = this.controller.airJumpCount;
      this.squash = -0.3;
      this.flipRemaining = FLIP_DURATION;
    }

    this.writePose(alpha);
    this.faceHeading();
    this.animateSquash(delta);
    this.animateTilt(delta);
    this.rig.animate(delta, elapsed, Math.hypot(this.velocity.x, this.velocity.z));
  }

  diagnostics(): {
    stepIndex: number;
    substepsLastFrame: number;
    grounded: boolean;
    verticalVelocity: number;
    stepUps: number;
    surface: string;
    capsuleRadius: number;
    airJumps: number;
  } {
    const motor = this.controller.diagnostics();
    return {
      stepIndex: motor.stepIndex,
      substepsLastFrame: this.stepper.substepsLastFrame,
      grounded: motor.grounded,
      verticalVelocity: motor.verticalVelocity,
      stepUps: motor.stepUps,
      surface: motor.surface,
      capsuleRadius: this.controller.config.capsuleRadius,
      airJumps: motor.airJumpCount,
    };
  }

  dispose(): void {
    this.rig.dispose();
  }

  /**
   * `Game.moveTo()` and the legacy `World.resolveCollisions()` both write
   * `group.position` straight. Adopting it keeps the motor authoritative without
   * demanding those callers change on the same commit.
   */
  private adoptExternalMoves(): void {
    const written = this.lastWritten;
    const now = this.group.position;
    if (now.equals(written)) return;
    if (Number.isNaN(written.x)) {
      this.controller.teleport(now.x, now.y, now.z);
      return;
    }
    // A pure XZ nudge is the legacy prop pushback: keep the motor's own Y (and therefore
    // its fall/jump state). A Y change as well means somebody teleported us.
    const teleported = Math.abs(now.y - written.y) > 1e-4;
    this.controller.adopt(now.x, teleported ? now.y : this.controller.position.y, now.z);
    if (teleported) this.velocity.y = 0;
  }

  private applyTuning(tuning: PlayerTuning): void {
    const motor = this.controller.config;
    const inBand = tuning.speed > 0 && tuning.speed <= PLAYER_MOTOR.runSpeed;
    motor.walkSpeed = inBand ? tuning.speed : PLAYER_MOTOR.walkSpeed;
    motor.runSpeed = Math.min(
      motor.walkSpeed * Math.max(1, tuning.dashMultiplier),
      PLAYER_MOTOR.runSpeed,
    );
  }

  private clampToArena(bounds: ArenaBounds): void {
    const radius = this.controller.config.capsuleRadius;
    const limitX = bounds.halfWidth - radius;
    const limitZ = bounds.halfDepth - radius;
    const position = this.controller.position;
    if (position.x < -limitX) {
      position.x = -limitX;
      this.velocity.x = Math.max(0, this.velocity.x);
    } else if (position.x > limitX) {
      position.x = limitX;
      this.velocity.x = Math.min(0, this.velocity.x);
    }
    if (position.z < -limitZ) {
      position.z = -limitZ;
      this.velocity.z = Math.max(0, this.velocity.z);
    } else if (position.z > limitZ) {
      position.z = limitZ;
      this.velocity.z = Math.min(0, this.velocity.z);
    }
  }

  private land(impactSpeed: number): void {
    // Cute, not simulation-heavy: a landing pancakes, a big landing pancakes more.
    const strength = Math.min(Math.abs(impactSpeed) / 11, 1);
    this.squashVelocity += 6 + strength * 12;
  }

  private animateSquash(delta: number): void {
    // Critically damped spring back to neutral: overshoots once, then settles.
    const dt = Math.min(delta, 1 / 30);
    this.squashVelocity += (-this.squash * 190 - this.squashVelocity * 17) * dt;
    this.squash += this.squashVelocity * dt;
    this.squash = Math.max(-0.45, Math.min(0.45, this.squash));
    const wide = 1 + this.squash * 0.22;
    const tall = 1 - this.squash * 0.3;
    this.rig.group.scale.set(wide, tall, wide);
    // Scale is about the rig origin (the feet), so the foot lift scales with it.
    // The rig lives inside the mid-height tilt pivot, hence the constant re-offset.
    this.rig.group.position.y = FOOT_LIFT * tall - this.pivotHeight;
  }

  /**
   * Run-stoop + backflip, composed as a single pitch on the mid-height pivot.
   * Cartoon rule, not simulation: lean grows with ground speed (head-down charge),
   * and an air jump plays one full nose-up rotation over FLIP_DURATION.
   */
  private animateTilt(delta: number): void {
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const targetLean = this.grounded
      ? -MAX_LEAN * Math.min(1, speed / this.controller.config.runSpeed)
      : 0;
    this.lean += (targetLean - this.lean) * Math.min(1, delta * 9);

    let flip = 0;
    if (this.flipRemaining > 0) {
      // Landed mid-somersault (clipped a ledge): snap finished, never stand tilted.
      if (this.grounded) {
        this.flipRemaining = 0;
      } else {
        this.flipRemaining = Math.max(0, this.flipRemaining - delta);
        const t = 1 - this.flipRemaining / FLIP_DURATION;
        // Smoothstep: winds up, whips through the middle, settles — reads snappy
        // without an overshoot that would clip the ground on the way down.
        flip = t * t * (3 - 2 * t) * Math.PI * 2;
      }
    }

    this.tiltPivot.rotation.x = this.lean + flip;
  }

  private faceHeading(): void {
    if (this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z <= 0.001) return;
    // The rigs are modeled facing -Z, so the heading that maps (0,0,-1) onto
    // the velocity is atan2(-x, -z). Dropping the x sign mirrors the turn and
    // makes her moonwalk sideways when you press left or right.
    this.group.rotation.y = Math.atan2(-this.velocity.x, -this.velocity.z);
  }

  private writePose(alpha: number): void {
    this.controller.interpolated(alpha, this.renderPose);
    this.group.position.copy(this.renderPose);
    this.lastWritten.copy(this.renderPose);
  }
}
