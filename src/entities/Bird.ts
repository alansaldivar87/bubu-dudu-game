/**
 * Birds: the agent, the perch registry, and the flock paths they fly.
 *
 * ART_BIBLE §9 row 11 ("birds circling, birds perched") and §8.2 (motion is what
 * separates a diorama from a world). WORLD_STANDARDS §7.4.
 *
 * No `THREE.Object3D` here, for the same reason `Npc` has none: birds render as
 * rows in an `InstancedMesh` owned by `CritterSystem`.
 *
 * ------------------------------------------------------------------------
 * Why most flocks are splines
 * ------------------------------------------------------------------------
 * Boids are O(n^2), and worse, they are *chaotic*: two runs that differ by one
 * float in the tenth decimal diverge into visibly different frames within a few
 * seconds. That breaks `--freeze` reproducibility, which CLAUDE.md treats as the
 * whole basis of verification. So flocks fly seeded closed Catmull-Rom loops —
 * exactly reproducible at any elapsed time, evaluable in O(1), and honestly quite
 * convincing because real birds circling a thermal do fly closed loops.
 *
 * ONE flock runs real boids, near the player, where the emergent jitter is worth
 * the cost. It is capped at 24 birds inside 30 gu and integrated in a fixed index
 * order so it is at least *deterministic*, even though it is not analytic.
 */

export type Rng = () => number;

export type BirdState = 'cruise' | 'descend' | 'perched' | 'ascend';

export interface PerchHandle {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  claimed: boolean;
}

/**
 * Where a bird is allowed to land.
 *
 * The registry is deliberately open: `CritterSystem` seeds it with ground points
 * (a sparrow on a lawn is a perch), and whoever owns props/trees/lamps can add
 * their own rims later without this file changing.
 */
export class PerchRegistry {
  private readonly perches: PerchHandle[] = [];
  private nextId = 0;

  add(x: number, y: number, z: number): PerchHandle {
    const handle: PerchHandle = { id: this.nextId, x, y, z, claimed: false };
    this.nextId += 1;
    this.perches.push(handle);
    return handle;
  }

  clear(): void {
    this.perches.length = 0;
    this.nextId = 0;
  }

  get count(): number {
    return this.perches.length;
  }

  /** Unclaimed perches within `radius`, appended to `out`. Returns the count. */
  query(x: number, z: number, radius: number, out: PerchHandle[]): number {
    const radiusSq = radius * radius;
    let written = 0;
    for (const perch of this.perches) {
      if (perch.claimed) continue;
      const dx = perch.x - x;
      const dz = perch.z - z;
      if (dx * dx + dz * dz > radiusSq) continue;
      out.push(perch);
      written += 1;
    }
    return written;
  }

  claim(handle: PerchHandle): boolean {
    if (handle.claimed) return false;
    handle.claimed = true;
    return true;
  }

  release(handle: PerchHandle): void {
    handle.claimed = false;
  }
}

// ---------------------------------------------------------------------------
// Flock paths
// ---------------------------------------------------------------------------

export type FlockKind = 'spline' | 'boids';

export interface Flock {
  readonly id: number;
  readonly kind: FlockKind;
  /** Closed Catmull-Rom control points, flat xyz. Empty for a boids flock. */
  readonly controls: Float32Array;
  /** Loop period in seconds. A slower loop reads as a larger bird. */
  readonly period: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly anchorZ: number;
  readonly radius: number;
}

/**
 * A closed circuit above `(anchorX, anchorZ)`: an ellipse pushed out of round by
 * seeded per-control jitter, so no two flocks trace the same ring, and given a
 * gentle altitude wobble so the loop is not a flat disc on screen.
 */
export function createSplineFlock(
  id: number,
  rng: Rng,
  anchorX: number,
  anchorY: number,
  anchorZ: number,
  radius: number,
): Flock {
  const count = 6;
  const controls = new Float32Array(count * 3);
  const tilt = rng() * Math.PI * 2;
  const squash = 0.55 + rng() * 0.4;
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    const r = radius * (0.78 + rng() * 0.44);
    const localX = Math.cos(angle) * r;
    const localZ = Math.sin(angle) * r * squash;
    controls[i * 3] = anchorX + localX * Math.cos(tilt) - localZ * Math.sin(tilt);
    controls[i * 3 + 1] = anchorY + (rng() * 2 - 1) * 2.4;
    controls[i * 3 + 2] = anchorZ + localX * Math.sin(tilt) + localZ * Math.cos(tilt);
  }
  return {
    id,
    kind: 'spline',
    controls,
    period: 16 + rng() * 14,
    anchorX,
    anchorY,
    anchorZ,
    radius,
  };
}

export function createBoidsFlock(
  id: number,
  anchorX: number,
  anchorY: number,
  anchorZ: number,
  radius: number,
): Flock {
  return {
    id,
    kind: 'boids',
    controls: new Float32Array(0),
    period: 1,
    anchorX,
    anchorY,
    anchorZ,
    radius,
  };
}

/**
 * Uniform (non-arc-length) closed Catmull-Rom, evaluated in place.
 *
 * `THREE.CatmullRomCurve3.getPointAt` builds an arc-length LUT and allocates a
 * `Vector3` per call; at 60 birds x 60 fps that is 3,600 allocations a second for
 * a curve whose speed variation nobody can see on a circling bird.
 */
export function sampleFlockPath(flock: Flock, t: number, out: [number, number, number]): void {
  const count = flock.controls.length / 3;
  if (count === 0) {
    out[0] = flock.anchorX;
    out[1] = flock.anchorY;
    out[2] = flock.anchorZ;
    return;
  }
  const scaled = ((t % 1) + 1) % 1 * count;
  const i1 = Math.floor(scaled) % count;
  const f = scaled - Math.floor(scaled);
  const i0 = (i1 - 1 + count) % count;
  const i2 = (i1 + 1) % count;
  const i3 = (i1 + 2) % count;
  const f2 = f * f;
  const f3 = f2 * f;
  for (let axis = 0; axis < 3; axis += 1) {
    const p0 = flock.controls[i0 * 3 + axis];
    const p1 = flock.controls[i1 * 3 + axis];
    const p2 = flock.controls[i2 * 3 + axis];
    const p3 = flock.controls[i3 * 3 + axis];
    out[axis] =
      0.5 *
      (2 * p1 +
        (-p0 + p2) * f +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * f3);
  }
}

// ---------------------------------------------------------------------------
// The agent
// ---------------------------------------------------------------------------

export class Bird {
  x = 0;
  y = 0;
  z = 0;
  /** Radians; the bird model is built facing -Z like everything else. */
  heading = 0;
  /** Banking roll, driven by turn rate. Birds that do not bank read as paper. */
  roll = 0;
  velocityX = 0;
  velocityY = 0;
  velocityZ = 0;

  wingPhase = 0;
  /** 0 = glide (wings held), 1 = full flap. */
  flap = 1;

  state: BirdState = 'cruise';
  /** Seconds left in the current state, for `perched` and the landing glides. */
  timer = 0;
  /** Position along the flock loop, 0..1. */
  splineT = 0;
  /** Lateral offset from the loop centre line, so a flock is a flock not a queue. */
  offsetX = 0;
  offsetY = 0;
  offsetZ = 0;

  flockId = 0;
  perch: PerchHandle | null = null;
  /** Seconds until this bird next considers landing. */
  perchCooldown = 0;
  scale = 1;
  colorPrimary = '#e8eef5';
  colorSecondary = '#4a5a6a';
  distanceToCamera = Infinity;
  alive = false;
}

/** §7.4 caps. Halved on mobile by the system. */
export const MAX_BIRDS = 48;
export const MAX_BOIDS = 24;
export const BOIDS_RADIUS = 30;
export const BIRD_CRUISE_SPEED = 6.5;
