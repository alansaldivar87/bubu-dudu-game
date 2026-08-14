import * as THREE from 'three';
import { createCompanionRig, type CharacterRig } from '../characters/CharacterRig';
import {
  COMPANION_MOTOR,
  FixedStepper,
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
import type { ArenaBounds } from './Player';

/**
 * Trail distance. The two capsules are 0.55 (Bubu) + 0.61 (Dudu) = 1.16 wide together
 * (§1.5), so the shipped 1.60 kept them permanently interpenetrating and jittering
 * against each other. 1.90 leaves 0.74 of daylight: they read as a pair, not as one
 * model clipping through the other.
 */
export const FOLLOW_DISTANCE = 1.9;
/** Below this the companion stops chasing, so it settles instead of buzzing. */
const SETTLE_RADIUS = 0.4;
/** Past this it breaks into a run to catch up. */
const RUN_RADIUS = 3.4;
/** How far above the companion the player has to be before Dudu hops after her. */
const HOP_THRESHOLD = 0.55;
/** §1.4: the rig's lowest point sits 0.05 below its origin. */
const FOOT_LIFT = 0.05;
/** Max run-stoop lean (rad) at full sprint — mirrors Player's cartoon charge. */
const MAX_LEAN = 0.32;

/**
 * Second character of the duo, now riding the same kinematic motor as the player
 * (WORLD_STANDARDS §4.2, `COMPANION_MOTOR`) instead of assigning `position.y` from the
 * heightfield. Dudu therefore falls, walks up kerbs, is blocked by walls and hops when
 * Bubu gets above him — the follow spring only produces *intent*, the motor decides
 * whether that intent is physically possible.
 */
export class Companion {
  readonly group = new THREE.Group();

  private groundSampler: GroundSampler = () => 0;
  /** Terrain-only stand-in until the integrator hands over the real baked world. */
  private readonly fallbackWorld: ColliderWorld = createColliderWorld((x, z) =>
    this.groundSampler(x, z),
  );

  private readonly controller: KinematicController = createController(
    this.fallbackWorld,
    COMPANION_MOTOR,
  );

  /** Aliases the motor's own vector so `companion.velocity.set(0,0,0)` really stops him. */
  readonly velocity: THREE.Vector3 = this.controller.velocity;

  private readonly rig: CharacterRig;
  private readonly stepper = new FixedStepper();
  private readonly targetPoint = new THREE.Vector3();
  private readonly toTarget = new THREE.Vector3();
  private readonly renderPose = new THREE.Vector3();
  private readonly lastWritten = new THREE.Vector3(NaN, NaN, NaN);
  private readonly intent: MotorIntent = {
    move: { x: 0, z: 0 },
    jumpPressed: false,
    jumpHeld: false,
    run: false,
  };

  private squash = 0;
  private squashVelocity = 0;
  /** Mid-height pitch pivot for the run-stoop; see the matching note in Player. */
  private readonly tiltPivot = new THREE.Group();
  private readonly pivotHeight: number;
  private lean = 0;

  constructor(rig: CharacterRig = createCompanionRig()) {
    this.rig = rig;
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

  /** See the matching note on `Player.consumeFootstep` — same edge-triggered gate. */
  consumeFootstep(): boolean {
    const stepped = this.rig.consumeFootstep();
    return stepped && this.grounded;
  }

  /** Hand the motor the real baked world once `World` has populated and baked it. */
  attachPhysics(world: ColliderWorld): void {
    this.controller.setWorld(world);
  }

  /**
   * `ground` is optional but the caller should pass it on the FIRST snap: the
   * sampler is only adopted in `update()`, so before frame one it is still the
   * `() => 0` default and Dudu would be seated at sea level inside a hillside.
   */
  snapBehind(
    playerPosition: THREE.Vector3,
    ground?: GroundSampler,
    slot: THREE.Vector3 | null = null,
  ): void {
    if (ground) this.groundSampler = ground;
    // `slot` is a direction, same contract as `update`'s. A frozen capture never
    // runs `update()`, so a teleport onto a shop floor has to seat him correctly
    // here or the screenshot keeps the old lens-filling placement.
    const reach = slot ? FOLLOW_DISTANCE / Math.max(1e-4, Math.hypot(slot.x, slot.z)) : 0;
    const x = slot ? playerPosition.x + slot.x * reach : playerPosition.x - FOLLOW_DISTANCE;
    const z = slot ? playerPosition.z + slot.z * reach : playerPosition.z + FOLLOW_DISTANCE * 0.4;
    this.controller.teleport(x, this.groundSampler(x, z), z);
    this.stepper.reset();
    this.squash = 0;
    this.squashVelocity = 0;
    this.lean = 0;
    this.tiltPivot.rotation.x = 0;
    this.writePose(1);
  }

  /**
   * `slot` overrides where Dudu wants to stand, as a direction from the player
   * (length ignored — always `FOLLOW_DISTANCE` out). It exists because the
   * indoor camera arm is 3.40 m directly behind the player, which is the same
   * place the trailing slot puts Dudu: left alone he fills a third of the frame
   * in every shop. `Game` hands him a flank direction while that arm is in.
   */
  update(
    delta: number,
    elapsed: number,
    playerPosition: THREE.Vector3,
    playerVelocity: THREE.Vector3,
    maxSpeed: number,
    bounds: ArenaBounds,
    ground: GroundSampler,
    slot: THREE.Vector3 | null = null,
  ): void {
    this.groundSampler = ground;
    this.adoptExternalMoves();
    this.applyTuning(maxSpeed);

    // Aim for a point trailing the player's motion (or just beside them at rest)
    // — unless the caller has claimed the trailing slot for something else.
    if (slot) {
      this.targetPoint
        .set(slot.x, 0, slot.z)
        .normalize()
        .multiplyScalar(FOLLOW_DISTANCE)
        .add(playerPosition);
    } else if (playerVelocity.x * playerVelocity.x + playerVelocity.z * playerVelocity.z > 0.01) {
      this.targetPoint
        .set(playerVelocity.x, 0, playerVelocity.z)
        .normalize()
        .multiplyScalar(-FOLLOW_DISTANCE)
        .add(playerPosition);
    } else {
      this.targetPoint.set(playerPosition.x - FOLLOW_DISTANCE, 0, playerPosition.z);
    }

    const position = this.controller.position;
    this.toTarget.set(this.targetPoint.x - position.x, 0, this.targetPoint.z - position.z);
    const distance = this.toTarget.length();

    // The spring now sets INTENT, not position: the motor still gets to say no.
    if (distance > SETTLE_RADIUS) {
      // Ramp in over one body-length so he leans into the walk rather than snapping to
      // full speed the instant the dead zone is crossed.
      const throttle = Math.min(1, (distance - SETTLE_RADIUS) / 1.4);
      this.intent.move.x = (this.toTarget.x / distance) * throttle;
      this.intent.move.z = (this.toTarget.z / distance) * throttle;
    } else {
      this.intent.move.x = 0;
      this.intent.move.z = 0;
    }
    this.intent.run = distance > RUN_RADIUS;

    // Bubu climbed something Dudu is standing under: hop after her. This is the
    // companion's whole jump AI, and it is what makes kerbs and steps read as physical
    // for the second character too.
    const climbing = playerPosition.y - position.y > HOP_THRESHOLD && distance < 8;
    const launching = climbing && this.controller.ground.grounded;
    if (launching) this.intent.jumpPressed = true;
    this.intent.jumpHeld = climbing;

    const wasAirborne = !this.controller.ground.grounded;
    const impact = this.controller.velocity.y;

    const alpha = this.stepper.advance(delta, (fixedDt) => {
      this.controller.step(fixedDt, this.intent);
      this.intent.jumpPressed = false;
    });

    // Actors are XZ circle-vs-circle (§4.4) and the companion is the one that yields,
    // so this can never shove the player and never needs a resolution order.
    this.separateFrom(playerPosition);
    // §4.2: resolve first, clamp to the arena after.
    this.clampToArena(bounds);

    if (wasAirborne && this.controller.ground.grounded) this.land(impact);
    if (launching) this.squash = -0.28;

    this.writePose(alpha);
    this.faceHeading();
    this.animateSquash(delta);
    this.animateLean(delta);
    this.rig.animate(delta, elapsed, Math.hypot(this.velocity.x, this.velocity.z));
  }

  diagnostics(): {
    grounded: boolean;
    verticalVelocity: number;
    stepUps: number;
    capsuleRadius: number;
  } {
    const motor = this.controller.diagnostics();
    return {
      grounded: motor.grounded,
      verticalVelocity: motor.verticalVelocity,
      stepUps: motor.stepUps,
      capsuleRadius: this.controller.config.capsuleRadius,
    };
  }

  dispose(): void {
    this.rig.dispose();
  }

  /** `Game.moveTo()` and the legacy `World.resolveCollisions()` write `group.position`. */
  private adoptExternalMoves(): void {
    const written = this.lastWritten;
    const now = this.group.position;
    if (now.equals(written)) return;
    if (Number.isNaN(written.x)) {
      this.controller.teleport(now.x, now.y, now.z);
      return;
    }
    const teleported = Math.abs(now.y - written.y) > 1e-4;
    this.controller.adopt(now.x, teleported ? now.y : this.controller.position.y, now.z);
    if (teleported) this.velocity.y = 0;
  }

  /**
   * `Game` still passes the pre-standard `tuning.speed` of 12 m/s. Anything above the
   * §4.2 run speed is treated as a pre-standard value and the motor's own constants win,
   * so the companion is never asked to sprint at 8.8 body-heights/s.
   */
  private applyTuning(maxSpeed: number): void {
    const motor = this.controller.config;
    const inBand = maxSpeed > 0 && maxSpeed <= COMPANION_MOTOR.runSpeed;
    motor.walkSpeed = inBand ? maxSpeed : COMPANION_MOTOR.walkSpeed;
    // 1.85 > the player's 1.731 dash multiplier, so at the shared tuning speed
    // the follower's run (min(5.2 × 1.85, 9.6) = 9.6) beats the leader's 9.0 and
    // the pair can always re-close a sprint gap.
    motor.runSpeed = inBand
      ? Math.min(maxSpeed * 1.85, COMPANION_MOTOR.runSpeed)
      : COMPANION_MOTOR.runSpeed;
  }

  private separateFrom(playerPosition: THREE.Vector3): void {
    const position = this.controller.position;
    const dx = position.x - playerPosition.x;
    const dz = position.z - playerPosition.z;
    const minimum = this.controller.config.capsuleRadius + 0.55;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq >= minimum * minimum || distanceSq < 1e-8) return;
    const distance = Math.sqrt(distanceSq);
    const push = (minimum - distance) / distance;
    position.x += dx * push;
    position.z += dz * push;
  }

  private clampToArena(bounds: ArenaBounds): void {
    const radius = this.controller.config.capsuleRadius;
    const limitX = bounds.halfWidth - radius;
    const limitZ = bounds.halfDepth - radius;
    const position = this.controller.position;
    if (position.x < -limitX) position.x = -limitX;
    else if (position.x > limitX) position.x = limitX;
    if (position.z < -limitZ) position.z = -limitZ;
    else if (position.z > limitZ) position.z = limitZ;
  }

  private land(impactSpeed: number): void {
    const strength = Math.min(Math.abs(impactSpeed) / 11, 1);
    this.squashVelocity += 5 + strength * 11;
  }

  private animateSquash(delta: number): void {
    const dt = Math.min(delta, 1 / 30);
    this.squashVelocity += (-this.squash * 170 - this.squashVelocity * 16) * dt;
    this.squash += this.squashVelocity * dt;
    this.squash = Math.max(-0.42, Math.min(0.42, this.squash));
    const wide = 1 + this.squash * 0.2;
    const tall = 1 - this.squash * 0.28;
    this.rig.group.scale.set(wide, tall, wide);
    // The rig lives inside the mid-height tilt pivot, hence the constant re-offset.
    this.rig.group.position.y = FOOT_LIFT * tall - this.pivotHeight;
  }

  /** Cartoon run-stoop: lean grows with ground speed, eased both ways. */
  private animateLean(delta: number): void {
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const targetLean = this.controller.ground.grounded
      ? -MAX_LEAN * Math.min(1, speed / this.controller.config.runSpeed)
      : 0;
    this.lean += (targetLean - this.lean) * Math.min(1, delta * 9);
    this.tiltPivot.rotation.x = this.lean;
  }

  private faceHeading(): void {
    if (this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z <= 0.001) return;
    // Rigs face -Z; see the matching note in Player.faceHeading.
    this.group.rotation.y = Math.atan2(-this.velocity.x, -this.velocity.z);
  }

  private writePose(alpha: number): void {
    this.controller.interpolated(alpha, this.renderPose);
    this.group.position.copy(this.renderPose);
    this.lastWritten.copy(this.renderPose);
  }
}
