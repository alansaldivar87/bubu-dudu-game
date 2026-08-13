import * as THREE from 'three';
import { createHeroRig, type CharacterRig } from '../characters/CharacterRig';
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
   * Walk speed in m/s. §1.7 mandates 4.20; `Game.ts` still ships the pre-standard 12
   * (8.8 body-heights/s), which is half of why the world reads at the wrong scale.
   * Anything above the §4.2 run speed is treated as a pre-standard value and the motor's
   * own constants are used instead, so the fix lands without waiting on `Game.ts`.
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
  private queuedJump = false;
  /** Squash-stretch state: +1 pancake on landing, -1 stretched on launch. */
  private squash = 0;
  private squashVelocity = 0;

  constructor(rig: CharacterRig = createHeroRig()) {
    this.rig = rig;
    this.rig.group.position.y = FOOT_LIFT;
    this.group.add(this.rig.group);
    this.fallbackWorld.bake();
  }

  get motor(): Readonly<CharacterMotorConfig> {
    return this.controller.config;
  }

  get grounded(): boolean {
    return this.controller.ground.grounded;
  }

  /** Hand the motor the real baked world once `World` has populated and baked it. */
  attachPhysics(world: ColliderWorld): void {
    this.controller.setWorld(world);
  }

  /** Buffered jump for callers without an input binding (test hooks, scripted demos). */
  requestJump(): void {
    this.queuedJump = true;
  }

  teleport(x: number, y: number, z: number): void {
    this.controller.teleport(x, y, z);
    this.stepper.reset();
    this.squash = 0;
    this.squashVelocity = 0;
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

    this.writePose(alpha);
    this.faceHeading();
    this.animateSquash(delta);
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
    this.rig.group.position.y = FOOT_LIFT * tall;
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
