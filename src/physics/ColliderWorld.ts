/**
 * ColliderWorld — the baked broadphase the kinematic character motor sweeps against.
 *
 * Implements WORLD_STANDARDS §4.3 (collider conventions) and §4.4 (layers + triggers).
 * It replaces `World.ts`'s ad-hoc `COLLIDER_CELL` hash of upright circles, which could
 * only ever express "a tree is here" — it cannot express a doorway, a kerb you step onto,
 * a floor slab you stand on, or a ceiling you bonk.
 *
 * Shapes are exactly two (§4.3): `box` (centre, half-extents, YAW ONLY) and `cylinder`
 * (centre, radius, height). Broadphase is a uniform 8.00 m grid in CSR form with a
 * per-query stamp array, so a capsule sweep touches ~4 cells / ~20 candidates and the
 * cost is independent of world population.
 *
 * Deliberate deviations from the §7.3 sketch, all additive:
 *  - `ColliderFlag` is a frozen const object rather than `const enum`; `tsconfig` sets
 *    `isolatedModules: true`, under which cross-module `const enum` is not reliably
 *    erasable by esbuild. Call sites (`ColliderFlag.Solid`) are identical.
 *  - `GroundInfo` also carries `normalX` / `normalZ`, because the §4.2 slide-above-the-
 *    slope-limit rule needs the downhill tangent, not just the cosine.
 *  - `read(index, view)` is exported so `CharacterController` can do its own narrow-phase
 *    without this module owning motor logic and without allocating per candidate.
 *  - `TriggerVolume.radius` makes a trigger cylindrical; the collectible seam needs a
 *    circle test to stay behaviour-identical with the old `CollisionSystem`.
 */

/** Ground height sampler; ALWAYS the same function the terrain mesh is built from. */
export type GroundSampler = (x: number, z: number) => number;
export type ActorId = number;
export type VenueId = string;

/** §4.4 layers. Bitmask; a collider may carry several. */
export const ColliderFlag = {
  /** Blocks the capsule sweep. */
  Solid: 1,
  /** Walkable top surface; participates in floorHeight(). */
  Floor: 2,
  /** Blocks upward motion only. */
  Ceiling: 4,
  /** While standing on this, ignore the heightfield. */
  NoTerrain: 8,
  /** Solid from above only. */
  OneWay: 16,
  /** Inside a venue: fade the roof, swap the ground sampler. */
  Interior: 32,
} as const;

export interface BoxCollider {
  kind: 'box';
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  /** Rotation about +Y only. Pitch and roll are not representable, by design. */
  yaw: number;
  flags: number;
}

export interface CylinderCollider {
  kind: 'cylinder';
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  height: number;
  flags: number;
}

export type Collider = BoxCollider | CylinderCollider;

/** The legacy `{x, z, radius}` shape every current world builder emits. */
export interface LegacyCircleCollider {
  x: number;
  z: number;
  radius: number;
}

export interface TriggerVolume {
  readonly id: string;
  readonly box: BoxCollider;
  readonly venue?: VenueId;
  /** When set, the XZ test is a circle of this radius about the box centre. */
  readonly radius?: number;
  onEnter?(actor: ActorId): void;
  onExit?(actor: ActorId): void;
}

export interface GroundInfo {
  grounded: boolean;
  normalY: number;
  normalX: number;
  normalZ: number;
  height: number;
  surface: 'terrain' | 'floor' | 'road' | 'sidewalk';
}

/**
 * Names what the ground sampler's height IS at (x, z) — 'road'/'sidewalk' when a
 * paved surface tops the terrain there, 'terrain' otherwise. Classification only;
 * the height always comes from the sampler so the two can never disagree.
 */
export type SurfaceClassifier = (x: number, z: number) => 'terrain' | 'road' | 'sidewalk';

/** Reusable, allocation-free window onto one baked collider. */
export interface ColliderView {
  /** 0 = box, 1 = cylinder. */
  kind: number;
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  cosYaw: number;
  sinYaw: number;
  flags: number;
}

export interface ColliderDiagnostics {
  colliders: number;
  triggers: number;
  queries: number;
  baked: boolean;
}

export interface ColliderWorld {
  addStatic(c: Collider): number;
  /** Post-bake colliders (interiors, doors). Never grid-indexed; keep the count small. */
  addDynamic(c: Collider): number;
  /** Legacy `{x,z,radius}` prop: a full-height cylinder, XZ-only in practice. */
  addCircle(x: number, z: number, radius: number, flags?: number): number;
  addTrigger(t: TriggerVolume): number;
  removeTrigger(handle: number): void;
  /**
   * Splits a wall run into gap-separated boxes; `doors` are `{t, width}` along the run.
   * A doorway is the ABSENCE of a box, never a hole in a circle (§4.3).
   */
  addWallWithDoors(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    height: number,
    thickness: number,
    doors: readonly { t: number; width: number }[],
    flags?: number,
  ): number[];
  remove(handle: number): void;
  /** Uniform grid, 8.00 cells, CSR buckets + stamp dedupe. Call once, after population. */
  bake(): void;
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array): number;
  read(index: number, out: ColliderView): void;
  floorHeight(x: number, z: number, fromY: number): GroundInfo;
  raycastDown(x: number, z: number, fromY: number, maxDist: number): number;
  updateTriggers(actor: ActorId, x: number, y: number, z: number): void;
  /** Drops an actor out of every trigger it currently occupies (despawn/teleport). */
  clearActor(actor: ActorId): void;
  readonly diagnostics: ColliderDiagnostics;
}

/** §4.3: uniform grid, 8.00 cells. */
const CELL_SIZE = 8;
/** Legacy circles have no vertical extent; give them one taller than any building. */
const CIRCLE_HEIGHT = 600;
/** Central-difference step for the terrain normal, in world units. */
const NORMAL_EPS = 0.5;

export function boxCollider(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  yaw = 0,
  flags: number = ColliderFlag.Solid,
): BoxCollider {
  return { kind: 'box', cx, cy, cz, hx, hy, hz, yaw, flags };
}

export function cylinderCollider(
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  height: number,
  flags: number = ColliderFlag.Solid,
): CylinderCollider {
  return { kind: 'cylinder', cx, cy, cz, radius, height, flags };
}

class BakedColliderWorld implements ColliderWorld {
  private readonly kindOf: number[] = [];
  private readonly cx: number[] = [];
  private readonly cy: number[] = [];
  private readonly cz: number[] = [];
  private readonly hx: number[] = [];
  private readonly hy: number[] = [];
  private readonly hz: number[] = [];
  private readonly cosYaw: number[] = [];
  private readonly sinYaw: number[] = [];
  private readonly flags: number[] = [];
  private readonly alive: boolean[] = [];
  /** World-space XZ bounds per collider, used for grid insertion and rejection. */
  private readonly minX: number[] = [];
  private readonly minZ: number[] = [];
  private readonly maxX: number[] = [];
  private readonly maxZ: number[] = [];

  private readonly dynamic: number[] = [];
  private readonly isDynamic: boolean[] = [];
  /**
   * Dead DYNAMIC slots, ready to be refilled.
   *
   * Streaming interiors build and evict for as long as the session runs, so
   * "append and mark dead" is not an option here the way it is for the static
   * set: `query` walks `dynamic` linearly on every single sweep, and a leaked
   * handle would sit in that walk forever. Statics are never freed (the grid is
   * baked around them), so only dynamics need the list.
   */
  private readonly freeDynamic: number[] = [];
  private readonly triggers: (TriggerVolume | null)[] = [];
  private readonly residents: Set<ActorId>[] = [];

  private baked = false;
  private gridMinX = 0;
  private gridMinZ = 0;
  private cols = 0;
  private rows = 0;
  private cellStart = new Int32Array(1);
  private cellItems = new Int32Array(0);
  private stamp = new Int32Array(0);
  private tick = 0;
  private queries = 0;

  constructor(
    private readonly ground: GroundSampler,
    private readonly classify?: SurfaceClassifier,
  ) {}

  get diagnostics(): ColliderDiagnostics {
    let live = 0;
    for (let i = 0; i < this.alive.length; i += 1) if (this.alive[i]) live += 1;
    let triggerCount = 0;
    for (const t of this.triggers) if (t) triggerCount += 1;
    return { colliders: live, triggers: triggerCount, queries: this.queries, baked: this.baked };
  }

  addStatic(c: Collider): number {
    if (this.baked) {
      throw new Error(
        'ColliderWorld.addStatic after bake(): register the collider as dynamic instead (§4.3).',
      );
    }
    return this.push(c);
  }

  addDynamic(c: Collider): number {
    const recycled = this.freeDynamic.pop();
    if (recycled !== undefined) {
      this.write(recycled, c);
      this.alive[recycled] = true;
      this.dynamic.push(recycled);
      return recycled;
    }
    const handle = this.push(c);
    this.dynamic.push(handle);
    this.isDynamic[handle] = true;
    return handle;
  }

  addCircle(x: number, z: number, radius: number, flags: number = ColliderFlag.Solid): number {
    // A legacy prop circle has no authored vertical extent, so it spans everything a
    // character can reach. Behaviour is then identical to World.resolveCollisions.
    return this.addStatic(cylinderCollider(x, 0, z, radius, CIRCLE_HEIGHT, flags));
  }

  addWallWithDoors(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    height: number,
    thickness: number,
    doors: readonly { t: number; width: number }[],
    flags: number = ColliderFlag.Solid,
  ): number[] {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const runLength = Math.hypot(dx, dz);
    const handles: number[] = [];
    if (runLength < 1e-4 || height <= 0) return handles;

    const yaw = Math.atan2(dz, dx);
    const ux = dx / runLength;
    const uz = dz / runLength;

    // Doors are gaps in arc-length space. Sort, clamp and merge overlaps so a
    // malformed opening list can never produce a negative-length wall segment.
    const gaps = doors
      .map((door) => {
        const centre = door.t * runLength;
        return {
          from: Math.max(0, centre - door.width / 2),
          to: Math.min(runLength, centre + door.width / 2),
        };
      })
      .filter((gap) => gap.to > gap.from)
      .sort((a, b) => a.from - b.from);

    const merged: { from: number; to: number }[] = [];
    for (const gap of gaps) {
      const last = merged[merged.length - 1];
      if (last && gap.from <= last.to) last.to = Math.max(last.to, gap.to);
      else merged.push({ ...gap });
    }

    let cursor = 0;
    const emit = (from: number, to: number) => {
      const segment = to - from;
      if (segment < 0.02) return;
      const mid = (from + to) / 2;
      const mx = x0 + ux * mid;
      const mz = z0 + uz * mid;
      const baseY = this.ground(mx, mz);
      handles.push(
        this.addStatic(
          boxCollider(mx, baseY + height / 2, mz, segment / 2, height / 2, thickness / 2, yaw, flags),
        ),
      );
    };

    for (const gap of merged) {
      emit(cursor, gap.from);
      cursor = gap.to;
    }
    emit(cursor, runLength);
    return handles;
  }

  addTrigger(t: TriggerVolume): number {
    this.triggers.push(t);
    this.residents.push(new Set());
    return this.triggers.length - 1;
  }

  removeTrigger(handle: number): void {
    if (handle < 0 || handle >= this.triggers.length) return;
    this.triggers[handle] = null;
    this.residents[handle].clear();
  }

  remove(handle: number): void {
    if (handle < 0 || handle >= this.alive.length) return;
    if (!this.alive[handle]) return;
    this.alive[handle] = false;
    if (!this.isDynamic[handle]) return;
    const slot = this.dynamic.indexOf(handle);
    if (slot >= 0) this.dynamic.splice(slot, 1);
    this.freeDynamic.push(handle);
  }

  bake(): void {
    const count = this.kindOf.length;
    this.stamp = new Int32Array(Math.max(count, 1));
    this.tick = 0;

    let lo = Infinity;
    let loZ = Infinity;
    let hi = -Infinity;
    let hiZ = -Infinity;
    let indexed = 0;
    for (let i = 0; i < count; i += 1) {
      if (!this.alive[i] || this.isDynamic[i]) continue;
      lo = Math.min(lo, this.minX[i]);
      loZ = Math.min(loZ, this.minZ[i]);
      hi = Math.max(hi, this.maxX[i]);
      hiZ = Math.max(hiZ, this.maxZ[i]);
      indexed += 1;
    }

    if (indexed === 0) {
      this.gridMinX = 0;
      this.gridMinZ = 0;
      this.cols = 1;
      this.rows = 1;
      this.cellStart = new Int32Array(2);
      this.cellItems = new Int32Array(0);
      this.baked = true;
      return;
    }

    this.gridMinX = Math.floor(lo / CELL_SIZE) * CELL_SIZE;
    this.gridMinZ = Math.floor(loZ / CELL_SIZE) * CELL_SIZE;
    this.cols = Math.max(1, Math.ceil((hi - this.gridMinX) / CELL_SIZE) + 1);
    this.rows = Math.max(1, Math.ceil((hiZ - this.gridMinZ) / CELL_SIZE) + 1);

    const cells = this.cols * this.rows;
    const counts = new Int32Array(cells + 1);
    const spanOf = (i: number) => ({
      c0: this.clampCol(this.minX[i]),
      c1: this.clampCol(this.maxX[i]),
      r0: this.clampRow(this.minZ[i]),
      r1: this.clampRow(this.maxZ[i]),
    });

    let total = 0;
    for (let i = 0; i < count; i += 1) {
      if (!this.alive[i] || this.isDynamic[i]) continue;
      const s = spanOf(i);
      for (let r = s.r0; r <= s.r1; r += 1) {
        for (let c = s.c0; c <= s.c1; c += 1) {
          counts[r * this.cols + c + 1] += 1;
          total += 1;
        }
      }
    }
    for (let i = 0; i < cells; i += 1) counts[i + 1] += counts[i];

    const cursor = counts.slice();
    const items = new Int32Array(total);
    for (let i = 0; i < count; i += 1) {
      if (!this.alive[i] || this.isDynamic[i]) continue;
      const s = spanOf(i);
      for (let r = s.r0; r <= s.r1; r += 1) {
        for (let c = s.c0; c <= s.c1; c += 1) {
          items[cursor[r * this.cols + c]++] = i;
        }
      }
    }

    this.cellStart = counts;
    this.cellItems = items;
    this.baked = true;
  }

  query(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array): number {
    this.queries += 1;
    this.tick += 1;
    const tick = this.tick;
    const limit = out.length;
    let found = 0;

    if (this.stamp.length < this.kindOf.length) {
      this.stamp = new Int32Array(this.kindOf.length + 64);
    }

    for (const i of this.dynamic) {
      if (found >= limit) return found;
      if (!this.alive[i] || this.stamp[i] === tick) continue;
      this.stamp[i] = tick;
      if (this.maxX[i] < minX || this.minX[i] > maxX) continue;
      if (this.maxZ[i] < minZ || this.minZ[i] > maxZ) continue;
      out[found++] = i;
    }

    if (!this.baked) {
      // Pre-bake fallback: linear scan, so a half-populated world still collides.
      for (let i = 0; i < this.kindOf.length; i += 1) {
        if (found >= limit) return found;
        if (!this.alive[i] || this.stamp[i] === tick) continue;
        this.stamp[i] = tick;
        if (this.maxX[i] < minX || this.minX[i] > maxX) continue;
        if (this.maxZ[i] < minZ || this.minZ[i] > maxZ) continue;
        out[found++] = i;
      }
      return found;
    }

    const c0 = this.clampCol(minX);
    const c1 = this.clampCol(maxX);
    const r0 = this.clampRow(minZ);
    const r1 = this.clampRow(maxZ);
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const cell = r * this.cols + c;
        const end = this.cellStart[cell + 1];
        for (let k = this.cellStart[cell]; k < end; k += 1) {
          if (found >= limit) return found;
          const i = this.cellItems[k];
          if (this.stamp[i] === tick || !this.alive[i]) continue;
          this.stamp[i] = tick;
          if (this.maxX[i] < minX || this.minX[i] > maxX) continue;
          if (this.maxZ[i] < minZ || this.minZ[i] > maxZ) continue;
          out[found++] = i;
        }
      }
    }
    return found;
  }

  read(index: number, out: ColliderView): void {
    out.kind = this.kindOf[index];
    out.cx = this.cx[index];
    out.cy = this.cy[index];
    out.cz = this.cz[index];
    out.hx = this.hx[index];
    out.hy = this.hy[index];
    out.hz = this.hz[index];
    out.cosYaw = this.cosYaw[index];
    out.sinYaw = this.sinYaw[index];
    out.flags = this.flags[index];
  }

  floorHeight(x: number, z: number, fromY: number): GroundInfo {
    const terrain = this.ground(x, z);
    // Terrain normal by central difference on the SAME sampler the mesh is built from,
    // so the slope test can never disagree with the surface you can see.
    const dhx = (this.ground(x + NORMAL_EPS, z) - this.ground(x - NORMAL_EPS, z)) / (2 * NORMAL_EPS);
    const dhz = (this.ground(x, z + NORMAL_EPS) - this.ground(x, z - NORMAL_EPS)) / (2 * NORMAL_EPS);
    const inv = 1 / Math.sqrt(dhx * dhx + dhz * dhz + 1);

    const info: GroundInfo = {
      grounded: false,
      normalX: -dhx * inv,
      normalY: inv,
      normalZ: -dhz * inv,
      height: terrain,
      // The classifier names what the sampler's height already is here (kerb top,
      // asphalt, bare terrain); colliders below may still override with 'floor'.
      surface: this.classify ? this.classify(x, z) : 'terrain',
    };

    const count = this.query(x - 0.05, z - 0.05, x + 0.05, z + 0.05, this.scratch);
    for (let k = 0; k < count; k += 1) {
      const i = this.scratch[k];
      const flag = this.flags[i];
      // Any solid or floor collider has a standable top face. That is what turns a
      // 0.15 kerb box into a kerb you can be on top of rather than a wall you skid along.
      if ((flag & (ColliderFlag.Solid | ColliderFlag.Floor)) === 0) continue;
      if (!this.containsXZ(i, x, z, 0)) continue;
      const top = this.cy[i] + this.hy[i];
      if (top > fromY + 1e-3) continue;
      if (top <= info.height) continue;
      info.height = top;
      info.normalX = 0;
      info.normalY = 1;
      info.normalZ = 0;
      info.surface = 'floor';
    }
    return info;
  }

  raycastDown(x: number, z: number, fromY: number, maxDist: number): number {
    const info = this.floorHeight(x, z, fromY);
    const distance = fromY - info.height;
    return distance >= 0 && distance <= maxDist ? distance : Infinity;
  }

  updateTriggers(actor: ActorId, x: number, y: number, z: number): void {
    for (let i = 0; i < this.triggers.length; i += 1) {
      const trigger = this.triggers[i];
      if (!trigger) continue;
      const box = trigger.box;
      const inside =
        y >= box.cy - box.hy &&
        y <= box.cy + box.hy &&
        (trigger.radius !== undefined
          ? (x - box.cx) * (x - box.cx) + (z - box.cz) * (z - box.cz) <=
            trigger.radius * trigger.radius
          : Math.abs(x - box.cx) <= box.hx && Math.abs(z - box.cz) <= box.hz);

      const residents = this.residents[i];
      const was = residents.has(actor);
      if (inside && !was) {
        residents.add(actor);
        trigger.onEnter?.(actor);
      } else if (!inside && was) {
        residents.delete(actor);
        trigger.onExit?.(actor);
      }
    }
  }

  clearActor(actor: ActorId): void {
    for (let i = 0; i < this.triggers.length; i += 1) {
      const residents = this.residents[i];
      if (!residents.delete(actor)) continue;
      this.triggers[i]?.onExit?.(actor);
    }
  }

  private readonly scratch = new Int32Array(64);

  private clampCol(x: number): number {
    const c = Math.floor((x - this.gridMinX) / CELL_SIZE);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private clampRow(z: number): number {
    const r = Math.floor((z - this.gridMinZ) / CELL_SIZE);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  /** XZ point-in-shape with an optional inflation, used by the floor probe. */
  private containsXZ(i: number, x: number, z: number, pad: number): boolean {
    const dx = x - this.cx[i];
    const dz = z - this.cz[i];
    if (this.kindOf[i] === 1) {
      const r = this.hx[i] + pad;
      return dx * dx + dz * dz <= r * r;
    }
    const cos = this.cosYaw[i];
    const sin = this.sinYaw[i];
    const lx = dx * cos + dz * sin;
    const lz = -dx * sin + dz * cos;
    return Math.abs(lx) <= this.hx[i] + pad && Math.abs(lz) <= this.hz[i] + pad;
  }

  private push(c: Collider): number {
    const index = this.kindOf.length;
    this.kindOf.push(0);
    this.cx.push(0);
    this.cy.push(0);
    this.cz.push(0);
    this.hx.push(0);
    this.hy.push(0);
    this.hz.push(0);
    this.cosYaw.push(1);
    this.sinYaw.push(0);
    this.flags.push(0);
    this.minX.push(0);
    this.maxX.push(0);
    this.minZ.push(0);
    this.maxZ.push(0);
    this.alive.push(true);
    this.isDynamic.push(false);
    this.write(index, c);
    return index;
  }

  /** Overwrites one slot in place. Shared by first insert and slot recycling. */
  private write(index: number, c: Collider): void {
    if (c.kind === 'box') {
      const cos = Math.cos(c.yaw);
      const sin = Math.sin(c.yaw);
      this.kindOf[index] = 0;
      this.hx[index] = c.hx;
      this.hy[index] = c.hy;
      this.hz[index] = c.hz;
      this.cosYaw[index] = cos;
      this.sinYaw[index] = sin;
      const ax = Math.abs(c.hx * cos) + Math.abs(c.hz * sin);
      const az = Math.abs(c.hx * sin) + Math.abs(c.hz * cos);
      this.minX[index] = c.cx - ax;
      this.maxX[index] = c.cx + ax;
      this.minZ[index] = c.cz - az;
      this.maxZ[index] = c.cz + az;
    } else {
      this.kindOf[index] = 1;
      this.hx[index] = c.radius;
      this.hy[index] = c.height / 2;
      this.hz[index] = c.radius;
      this.cosYaw[index] = 1;
      this.sinYaw[index] = 0;
      this.minX[index] = c.cx - c.radius;
      this.maxX[index] = c.cx + c.radius;
      this.minZ[index] = c.cz - c.radius;
      this.maxZ[index] = c.cz + c.radius;
    }
    this.cx[index] = c.cx;
    this.cy[index] = c.cy;
    this.cz[index] = c.cz;
    this.flags[index] = c.flags;
  }
}

export function createColliderWorld(
  ground: GroundSampler,
  classify?: SurfaceClassifier,
): ColliderWorld {
  return new BakedColliderWorld(ground, classify);
}

/**
 * Adapter for the `{x, z, radius}` colliders every current world builder returns.
 * Lets `World` feed ScatterField / CityDistrict / FarmStructures straight in.
 */
export function addLegacyCircles(
  world: ColliderWorld,
  circles: readonly LegacyCircleCollider[],
  flags: number = ColliderFlag.Solid,
): void {
  for (const circle of circles) world.addCircle(circle.x, circle.z, circle.radius, flags);
}
