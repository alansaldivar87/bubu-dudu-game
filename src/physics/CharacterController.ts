/**
 * CharacterController — the bespoke kinematic capsule motor (WORLD_STANDARDS §4.1-4.2).
 *
 * No physics engine, by decision: the screenshot harness needs synchronous, seeded,
 * cross-machine-identical behaviour, and the world is a heightfield plus yaw-only boxes
 * and cylinders. Every constant below is either quoted from §4.2 or DERIVED from one that
 * is — gravity and launch velocity are computed from `jumpHeight` and `jumpApexTime`,
 * never typed in, so retuning the arc cannot desynchronise them.
 *
 * It replaces two shipped bugs (§4.2):
 *  - `Player.ts` assigned `position.y = ground(x, z) + 0.06`, which teleports up any slope
 *    and never writes `velocity.y`. There was no gravity and no jump.
 *  - `Player.ts` clamped to the arena BEFORE `World.resolveCollisions` could push it back
 *    out, with no re-clamp. Order here is: resolve, then clamp.
 *
 * Feel target is a kids' world, not a simulator: generous coyote time, a forgiving step-up
 * that swallows the 0.15 kerb whole, and a jump arc that reaches 1.6 body-heights in
 * 0.42 s up / 0.33 s down.
 */
import * as THREE from 'three';
import { ColliderFlag, type ColliderView, type ColliderWorld, type GroundInfo } from './ColliderWorld';

export interface CharacterMotorConfig {
  /** §1.5: half the HEAD HULL, not the shoulders. The head is the widest part. */
  capsuleRadius: number;
  capsuleHeight: number;
  skin: number;
  walkSpeed: number;
  runSpeed: number;
  groundAccel: number;
  groundDecel: number;
  airAccel: number;
  airControl: number;
  jumpHeight: number;
  /** Gravity and launch velocity are derived from this + jumpHeight. */
  jumpApexTime: number;
  fallMultiplier: number;
  lowJumpMultiplier: number;
  terminalVelocity: number;
  coyoteTime: number;
  jumpBuffer: number;
  groundSnapDistance: number;
  slopeLimitDeg: number;
  slideAccel: number;
  stepHeight: number;
  maxDepenetration: number;
  depenetrationIterations: number;
  canJump: boolean;
  canStepUp: boolean;
  /**
   * Extra jumps allowed while airborne (0 = none). An air jump fires the instant the
   * press arrives — it never waits in the jump buffer — because a double jump is a
   * reflex move and 0.14 s of lag reads as a miss.
   */
  airJumps: number;
}

/** §4.2: 120 Hz accumulator, max 5 substeps per frame. */
export const FIXED_DT = 1 / 120;
export const MAX_SUBSTEPS = 5;

/** §1.5 Bubu: head hull 1.090 / 2 = 0.545 -> 0.55. Height = measured 1.3692 -> 1.37. */
export const PLAYER_MOTOR: Readonly<CharacterMotorConfig> = Object.freeze({
  capsuleRadius: 0.55,
  capsuleHeight: 1.37,
  skin: 0.02,
  // Retuned 2026-08-13 (owner: "they're sluggy"). Was 4.20/7.00 (§4.2's
  // human-realistic 3.07/5.11 body-heights/s); cartoon pacing wants 3.8/6.6.
  // Accel keeps the reach-walk-speed-in-0.10s rule: 5.2 / 0.10 = 52.
  walkSpeed: 5.2,
  runSpeed: 9.0,
  groundAccel: 52,
  groundDecel: 42,
  airAccel: 14,
  airControl: 0.55,
  jumpHeight: 2.24,
  jumpApexTime: 0.42,
  fallMultiplier: 1.6,
  lowJumpMultiplier: 2.4,
  terminalVelocity: 32,
  coyoteTime: 0.12,
  jumpBuffer: 0.14,
  groundSnapDistance: 0.35,
  slopeLimitDeg: 46,
  slideAccel: 0.85,
  stepHeight: 0.35,
  maxDepenetration: 0.5,
  depenetrationIterations: 4,
  canJump: true,
  canStepUp: true,
  // 2026-08-13 (owner: "double jump with backflip"): one mid-air jump. The rig's
  // backflip is keyed off the motor's airJumpCount, so physics stays visual-free.
  airJumps: 1,
});

/** §1.5 Dudu: head hull 1.204 / 2 = 0.602 -> 0.61. Height = measured 1.4910 -> 1.49. */
export const COMPANION_MOTOR: Readonly<CharacterMotorConfig> = Object.freeze({
  ...PLAYER_MOTOR,
  capsuleRadius: 0.61,
  capsuleHeight: 1.49,
  // Dudu has to be able to catch up when Bubu sprints, or the pair breaks apart.
  walkSpeed: 5.5,
  runSpeed: 9.6,
});

/** §4.2: "NPC motor: same, minus jump and step-up; radius per §1.5". */
export const NPC_MOTOR: Readonly<CharacterMotorConfig> = Object.freeze({
  ...PLAYER_MOTOR,
  capsuleHeight: 1.4,
  walkSpeed: 1.8,
  runSpeed: 2.6,
  canJump: false,
  canStepUp: false,
  airJumps: 0,
});

export interface MotorIntent {
  /** World-space, length <= 1. */
  move: { x: number; z: number };
  jumpPressed: boolean;
  jumpHeld: boolean;
  run: boolean;
}

export interface MotorDiagnostics {
  stepIndex: number;
  grounded: boolean;
  verticalVelocity: number;
  stepUps: number;
  depenetrations: number;
  airborneTime: number;
  surface: GroundInfo['surface'];
  /** Monotonic count of mid-air jumps — pollers diff it to trigger flip animations. */
  airJumpCount: number;
}

export interface KinematicController {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly ground: Readonly<GroundInfo>;
  readonly stepIndex: number;
  /** Live, mutable copy of the preset. Debug tuning writes speeds here. */
  readonly config: CharacterMotorConfig;
  /** Derived from jumpHeight / jumpApexTime; exposed so HUD and tests can assert them. */
  readonly risingGravity: number;
  readonly launchVelocity: number;
  /**
   * Monotonic total of mid-air jumps. Never reset (not even by teleport), so a renderer
   * can detect "an air jump happened since I last looked" with one integer compare.
   */
  readonly airJumpCount: number;
  /** Fixed 1/120 s. Accumulation and the <= 5 substep cap live in the caller. */
  step(fixedDt: number, intent: MotorIntent): void;
  /** Render pose: lerp(prev, cur, alpha). Never read `position` directly for rendering. */
  interpolated(alpha: number, out: THREE.Vector3): void;
  teleport(x: number, y: number, z: number): void;
  /** Adopt a position written by something outside the motor (legacy pushback, clamps). */
  adopt(x: number, y: number, z: number): void;
  setWorld(world: ColliderWorld): void;
  diagnostics(): MotorDiagnostics;
}

/** Scratch shared by every controller; the motor is single-threaded and synchronous. */
const view: ColliderView = {
  kind: 0,
  cx: 0,
  cy: 0,
  cz: 0,
  hx: 0,
  hy: 0,
  hz: 0,
  cosYaw: 1,
  sinYaw: 0,
  flags: 0,
};
const candidates = new Int32Array(96);

class CapsuleController implements KinematicController {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  readonly ground: GroundInfo = {
    grounded: false,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    height: 0,
    surface: 'terrain',
  };

  readonly risingGravity: number;
  readonly launchVelocity: number;

  stepIndex = 0;

  /** Owned copy: the exported motor presets are frozen, and tuning writes to this. */
  readonly config: CharacterMotorConfig;

  private world: ColliderWorld;
  private readonly previous = new THREE.Vector3();
  private readonly slopeCos: number;
  private coyote = 0;
  private buffered = 0;
  private jumping = false;
  private airJumpsUsed = 0;
  airJumpCount = 0;
  private airborneTime = 0;
  private stepUps = 0;
  private depenetrations = 0;

  constructor(world: ColliderWorld, config: Readonly<CharacterMotorConfig>) {
    this.world = world;
    this.config = { ...config };
    // §4.2: "Rising gravity 2h/t^2 — derived, never typed in". 2(2.24)/0.42^2 = 25.397.
    this.risingGravity = (2 * config.jumpHeight) / (config.jumpApexTime * config.jumpApexTime);
    this.launchVelocity = (2 * config.jumpHeight) / config.jumpApexTime;
    this.slopeCos = Math.cos((config.slopeLimitDeg * Math.PI) / 180);
  }

  setWorld(world: ColliderWorld): void {
    this.world = world;
  }

  teleport(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.previous.copy(this.position);
    this.velocity.set(0, 0, 0);
    this.jumping = false;
    this.coyote = 0;
    this.buffered = 0;
    this.airJumpsUsed = 0;
    this.airborneTime = 0;
    this.probeGround(true);
  }

  adopt(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.previous.copy(this.position);
  }

  interpolated(alpha: number, out: THREE.Vector3): void {
    out.copy(this.previous).lerp(this.position, alpha);
  }

  diagnostics(): MotorDiagnostics {
    return {
      stepIndex: this.stepIndex,
      grounded: this.ground.grounded,
      verticalVelocity: this.velocity.y,
      stepUps: this.stepUps,
      depenetrations: this.depenetrations,
      airborneTime: this.airborneTime,
      surface: this.ground.surface,
      airJumpCount: this.airJumpCount,
    };
  }

  /**
   * One 1/120 s substep. Order is mandated by §4.2:
   *   intent -> gravity -> XZ sweep with slide -> step-up -> vertical resolve
   *   -> depenetrate -> ground probe with snap -> slope test.
   */
  step(fixedDt: number, intent: MotorIntent): void {
    this.previous.copy(this.position);
    this.stepIndex += 1;
    const cfg = this.config;

    const wasGrounded = this.ground.grounded;
    this.coyote = wasGrounded ? cfg.coyoteTime : Math.max(0, this.coyote - fixedDt);
    this.buffered = intent.jumpPressed
      ? cfg.jumpBuffer
      : Math.max(0, this.buffered - fixedDt);

    // --- intent -------------------------------------------------------------
    const speedCap = intent.run ? cfg.runSpeed : cfg.walkSpeed;
    let wishX = intent.move.x;
    let wishZ = intent.move.z;
    const wishLength = Math.hypot(wishX, wishZ);
    if (wishLength > 1) {
      wishX /= wishLength;
      wishZ /= wishLength;
    }
    const targetX = wishX * speedCap;
    const targetZ = wishZ * speedCap;

    const sliding = wasGrounded && this.ground.normalY < this.slopeCos;
    if (sliding) {
      // Above the slope limit you are not grounded: you slide down the tangent (§4.2).
      // The normal's horizontal component already points downhill.
      this.velocity.x += this.ground.normalX * cfg.slideAccel * fixedDt;
      this.velocity.z += this.ground.normalZ * cfg.slideAccel * fixedDt;
    } else if (wasGrounded) {
      const accel = wishLength > 1e-4 ? cfg.groundAccel : cfg.groundDecel;
      this.velocity.x = approach(this.velocity.x, targetX, accel * fixedDt);
      this.velocity.z = approach(this.velocity.z, targetZ, accel * fixedDt);
    } else {
      const accel = cfg.airAccel * cfg.airControl;
      this.velocity.x = approach(this.velocity.x, targetX, accel * fixedDt);
      this.velocity.z = approach(this.velocity.z, targetZ, accel * fixedDt);
    }

    // --- jump ---------------------------------------------------------------
    if (cfg.canJump && this.buffered > 0 && this.coyote > 0 && !sliding) {
      this.velocity.y = this.launchVelocity;
      this.jumping = true;
      this.buffered = 0;
      this.coyote = 0;
      this.ground.grounded = false;
    } else if (
      // Air jump: a FRESH press (jumpPressed is true for exactly one substep) while
      // properly airborne — past coyote, so walking off a kerb still spends the ground
      // jump first. Fires immediately rather than via the buffer (see `airJumps` doc).
      cfg.canJump &&
      intent.jumpPressed &&
      !wasGrounded &&
      this.coyote <= 0 &&
      this.airJumpsUsed < cfg.airJumps
    ) {
      this.velocity.y = this.launchVelocity;
      this.jumping = true;
      this.airJumpsUsed += 1;
      this.airJumpCount += 1;
      this.buffered = 0;
    }

    // --- gravity ------------------------------------------------------------
    let gravity = this.risingGravity;
    if (this.velocity.y < 0) gravity *= cfg.fallMultiplier;
    else if (this.jumping && !intent.jumpHeld) gravity *= cfg.lowJumpMultiplier;
    this.velocity.y -= gravity * fixedDt;
    if (this.velocity.y < -cfg.terminalVelocity) this.velocity.y = -cfg.terminalVelocity;

    // --- horizontal sweep ---------------------------------------------------
    const beforeY = this.position.y;
    this.sweepXZ(this.velocity.x * fixedDt, this.velocity.z * fixedDt, wasGrounded);

    // --- vertical -----------------------------------------------------------
    this.position.y += this.velocity.y * fixedDt;
    if (this.velocity.y > 0) this.resolveCeiling();

    // --- depenetrate --------------------------------------------------------
    this.depenetrate(wasGrounded);

    // --- ground probe + snap ------------------------------------------------
    this.probeGround(wasGrounded);

    if (this.ground.grounded) {
      this.airborneTime = 0;
      this.jumping = false;
      this.airJumpsUsed = 0;
      if (this.position.y - beforeY > 0.02 && Math.abs(this.velocity.y) < 1e-3) {
        this.stepUps += 1;
      }
    } else {
      this.airborneTime += fixedDt;
    }
  }

  /**
   * Discrete XZ move followed by depenetration. At 7.00 m/s a 1/120 s substep advances
   * 0.058 — an order of magnitude under the 0.55 capsule radius — so nothing can tunnel;
   * long deltas are split defensively anyway. Sliding falls out of pushing along the
   * contact normal instead of cancelling the whole move.
   */
  private sweepXZ(dx: number, dz: number, grounded: boolean): void {
    const cfg = this.config;
    const length = Math.hypot(dx, dz);
    if (length < 1e-9) return;

    const maxStep = cfg.capsuleRadius * 0.5;
    const slices = length > maxStep ? Math.ceil(length / maxStep) : 1;
    const sx = dx / slices;
    const sz = dz / slices;

    for (let s = 0; s < slices; s += 1) {
      this.position.x += sx;
      this.position.z += sz;
      this.depenetrate(grounded);
    }
  }

  /** Pushes the capsule out of every solid it overlaps, up to `maxDepenetration`. */
  private depenetrate(grounded: boolean): void {
    const cfg = this.config;
    const radius = cfg.capsuleRadius + cfg.skin;
    // §4.2 step offset: while grounded, anything whose top is within `stepHeight` of the
    // feet is not a wall, it is a step. That single rule is what makes the 0.15 kerb and
    // the 0.15 sidewalk slab walk-on-able instead of a shin-high invisible fence.
    const ignoreBelow =
      this.position.y + (grounded && cfg.canStepUp ? cfg.stepHeight : 0.06);
    const headY = this.position.y + cfg.capsuleHeight;
    let budget = cfg.maxDepenetration;

    for (let iteration = 0; iteration < cfg.depenetrationIterations; iteration += 1) {
      const count = this.world.query(
        this.position.x - radius,
        this.position.z - radius,
        this.position.x + radius,
        this.position.z + radius,
        candidates,
      );
      let deepest = -1;
      let deepestDepth = 0;
      let nx = 0;
      let nz = 0;

      for (let k = 0; k < count; k += 1) {
        const index = candidates[k];
        this.world.read(index, view);
        if ((view.flags & ColliderFlag.Solid) === 0) continue;
        if ((view.flags & ColliderFlag.OneWay) !== 0) continue;
        const top = view.cy + view.hy;
        const bottom = view.cy - view.hy;
        if (top <= ignoreBelow) continue;
        if (bottom >= headY) continue;

        const hit = penetration(view, this.position.x, this.position.z, radius);
        if (hit.depth > deepestDepth) {
          deepestDepth = hit.depth;
          deepest = index;
          nx = hit.nx;
          nz = hit.nz;
        }
      }

      if (deepest < 0) return;
      const push = Math.min(deepestDepth, budget);
      if (push <= 1e-6) return;
      budget -= push;
      this.position.x += nx * push;
      this.position.z += nz * push;
      this.depenetrations += 1;
      // Kill the into-the-wall component so we slide along it instead of pressing.
      const into = this.velocity.x * nx + this.velocity.z * nz;
      if (into < 0) {
        this.velocity.x -= nx * into;
        this.velocity.z -= nz * into;
      }
      if (budget <= 1e-6) return;
    }
  }

  /** `Ceiling`-flagged and solid boxes block upward motion only. */
  private resolveCeiling(): void {
    const cfg = this.config;
    const radius = cfg.capsuleRadius + cfg.skin;
    const headY = this.position.y + cfg.capsuleHeight;
    const count = this.world.query(
      this.position.x - radius,
      this.position.z - radius,
      this.position.x + radius,
      this.position.z + radius,
      candidates,
    );

    for (let k = 0; k < count; k += 1) {
      const index = candidates[k];
      this.world.read(index, view);
      if ((view.flags & (ColliderFlag.Solid | ColliderFlag.Ceiling)) === 0) continue;
      const bottom = view.cy - view.hy;
      if (bottom >= headY || view.cy + view.hy <= this.position.y) continue;
      if (bottom <= this.position.y + cfg.stepHeight) continue;
      if (penetration(view, this.position.x, this.position.z, radius).depth <= 0) continue;
      this.position.y = bottom - cfg.capsuleHeight;
      this.velocity.y = Math.min(this.velocity.y, 0);
      return;
    }
  }

  /**
   * Ground probe with snap. Searching from `feet + stepHeight` is what completes the
   * step-up: the sweep already let us walk into the kerb's footprint, and this lifts us
   * onto its top face in the same substep.
   */
  private probeGround(wasGrounded: boolean): void {
    const cfg = this.config;
    const searchFrom =
      this.position.y + (wasGrounded && cfg.canStepUp ? cfg.stepHeight : 0.02);
    const info = this.world.floorHeight(this.position.x, this.position.z, searchFrom);

    this.ground.height = info.height;
    this.ground.normalX = info.normalX;
    this.ground.normalY = info.normalY;
    this.ground.normalZ = info.normalZ;
    this.ground.surface = info.surface;

    const gap = this.position.y - info.height;
    const rising = this.velocity.y > 0.01;

    if (!rising && gap <= 0.001) {
      this.position.y = info.height;
      this.velocity.y = 0;
      this.ground.grounded = info.normalY >= this.slopeCos;
      return;
    }

    // Coming down a slope or off a kerb: snap rather than launching into a hop.
    if (!rising && wasGrounded && gap <= cfg.groundSnapDistance) {
      this.position.y = info.height;
      this.velocity.y = 0;
      this.ground.grounded = info.normalY >= this.slopeCos;
      return;
    }

    this.ground.grounded = false;
  }
}

/** Moves `current` toward `target` by at most `maxDelta`. Fixed-step, so it is stable. */
function approach(current: number, target: number, maxDelta: number): number {
  const delta = target - current;
  if (delta > maxDelta) return current + maxDelta;
  if (delta < -maxDelta) return current - maxDelta;
  return target;
}

const hitResult = { depth: 0, nx: 0, nz: 0 };

/**
 * Circle-vs-(yawed box | circle) in XZ. Returns the minimum translation that separates
 * them and the outward normal. Boxes are yaw-only by §4.3, so this stays a 2-D problem.
 */
function penetration(c: ColliderView, px: number, pz: number, radius: number) {
  hitResult.depth = 0;
  hitResult.nx = 0;
  hitResult.nz = 0;

  const dx = px - c.cx;
  const dz = pz - c.cz;

  if (c.kind === 1) {
    const minimum = c.hx + radius;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq >= minimum * minimum) return hitResult;
    const distance = Math.sqrt(distanceSq);
    if (distance < 1e-5) {
      hitResult.depth = minimum;
      hitResult.nx = 1;
      return hitResult;
    }
    hitResult.depth = minimum - distance;
    hitResult.nx = dx / distance;
    hitResult.nz = dz / distance;
    return hitResult;
  }

  const cos = c.cosYaw;
  const sin = c.sinYaw;
  const lx = dx * cos + dz * sin;
  const lz = -dx * sin + dz * cos;
  const qx = clamp(lx, -c.hx, c.hx);
  const qz = clamp(lz, -c.hz, c.hz);
  const ox = lx - qx;
  const oz = lz - qz;
  const outsideSq = ox * ox + oz * oz;

  let nlx: number;
  let nlz: number;
  if (outsideSq > 1e-10) {
    if (outsideSq >= radius * radius) return hitResult;
    const distance = Math.sqrt(outsideSq);
    hitResult.depth = radius - distance;
    nlx = ox / distance;
    nlz = oz / distance;
  } else {
    // Centre is inside the rectangle: leave by the nearest face.
    const gapX = c.hx - Math.abs(lx);
    const gapZ = c.hz - Math.abs(lz);
    if (gapX < gapZ) {
      nlx = lx >= 0 ? 1 : -1;
      nlz = 0;
      hitResult.depth = gapX + radius;
    } else {
      nlx = 0;
      nlz = lz >= 0 ? 1 : -1;
      hitResult.depth = gapZ + radius;
    }
  }

  hitResult.nx = nlx * cos - nlz * sin;
  hitResult.nz = nlx * sin + nlz * cos;
  return hitResult;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function createController(
  world: ColliderWorld,
  config: Readonly<CharacterMotorConfig>,
): KinematicController {
  return new CapsuleController(world, config);
}

/**
 * Fixed-timestep accumulator (§4.2: 1/120 s, max 5 substeps, then time dilates rather
 * than spiralling). Returns the interpolation alpha for the render pose.
 */
export class FixedStepper {
  private accumulator = 0;
  substepsLastFrame = 0;

  advance(delta: number, step: (dt: number) => void): number {
    this.accumulator += Math.min(delta, 0.25);
    this.substepsLastFrame = 0;
    while (this.accumulator >= FIXED_DT && this.substepsLastFrame < MAX_SUBSTEPS) {
      step(FIXED_DT);
      this.accumulator -= FIXED_DT;
      this.substepsLastFrame += 1;
    }
    if (this.substepsLastFrame >= MAX_SUBSTEPS) this.accumulator = 0;
    return this.accumulator / FIXED_DT;
  }

  reset(): void {
    this.accumulator = 0;
    this.substepsLastFrame = 0;
  }
}
