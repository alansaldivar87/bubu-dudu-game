import * as THREE from 'three';
import type { AssetLibrary, ModelAsset } from './AssetLibrary';
import type { ParticleFx } from '../systems/ParticleFx';

/** Trees shake off leaves when hit; breakables lose hp and pop into chips. */
export type HittableKind = 'tree' | 'breakable';

/**
 * A scatter slot ScatterField diverted from the static chunk bake into the live
 * layer. Same jitter/scale/yaw rolls as the baked neighbour it replaced, so the
 * world layout is identical whether a prop ended up live or baked.
 */
export type HittablePlacement = {
  kind: HittableKind;
  /** Canonical model id (one InstancedMesh per model — see LEAF_PALETTES). */
  model: string;
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  tiltX: number;
  tiltZ: number;
  /** World-space height of the placed prop; bursts spawn in the canopy. */
  height: number;
};

/** Punch swing outcome, bubbled up to Game for audio/shake choices. */
export type PunchResult = {
  /** Props inside the radius+hemisphere that reacted at all. */
  hits: number;
  /** Subset that were trees (shake reaction). */
  trees: number;
  /** Breakables destroyed by this exact swing. */
  broken: number;
};

/** Cartoon leaf-puff colours per tree model (from the nature-kit palette). */
const LEAF_PALETTES: Record<string, readonly number[]> = {
  tree_default: [0x66ac3f, 0x8cc63f, 0x3f8a4a],
  tree_default_fall: [0xef8b2c, 0xf6c62d, 0xc03a33],
  tree_pineDefaultA: [0x3f8a4a, 0x66ac3f, 0x2e6b3a],
};
const WOOD_CHIPS: readonly number[] = [0x8b5a3c, 0xc08a4e, 0xdcb887];
const MUSHROOM_CHIPS: readonly number[] = [0xe8544b, 0xe9e2d2, 0xdcb887];

/** Damped-spring shake: θ(t) = amp·e^(−λt)·sin(ωt). Cartoony but physical. */
const SHAKE_DAMPING = 3.4;
const SHAKE_FREQUENCY = 10.5;
/** Below this envelope the wobble is sub-pixel; snap back to rest. */
const SHAKE_EPSILON = 0.004;

/** Breakable pop: squash-stretch to 1.18× over 0.12 s, then shrink to gone. */
const POP_SWELL_END = 0.12;
const POP_END = 0.3;

/** Two fist punches (strength 1) or one mallet swing (strength 2) breaks one. */
const BREAKABLE_HP = 2;

type Instance = {
  mesh: THREE.InstancedMesh;
  index: number;
  placement: HittablePlacement;
  /** Rest-pose matrix; every animation composes on top and restores to it. */
  base: THREE.Matrix4;
  hp: number;
  broken: boolean;
  shakeAmp: number;
  shakeTime: number;
  axisX: number;
  axisZ: number;
  popTime: number;
};

const scratchMatrix = new THREE.Matrix4();
const scratchRotation = new THREE.Matrix4();
const scratchAxis = new THREE.Vector3();
const scratchEuler = new THREE.Euler();
const scratchQuat = new THREE.Quaternion();
const scratchPos = new THREE.Vector3();
const scratchScale = new THREE.Vector3();

/**
 * The live (punchable) subset of the scatter layer: a handful of InstancedMeshes
 * — one per canonical model — whose per-instance matrices animate on hit.
 *
 * Instanced on purpose: hundreds of live trees cost the same six draw calls as
 * six, and InstancedMesh skips per-instance frustum culling anyway, so the
 * budget question is triangles, not calls (ScatterField throttles the live
 * fractions accordingly). All animation is matrix composition about the prop's
 * base point — no physics bodies, no scene-graph churn.
 */
export class HittableProps {
  readonly group = new THREE.Group();

  private readonly instances: Instance[] = [];
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly animating = new Set<Instance>();
  private brokenCount = 0;

  constructor(
    library: AssetLibrary,
    placements: readonly HittablePlacement[],
    private readonly fx: ParticleFx,
  ) {
    this.group.name = 'hittable-props';

    const byModel = new Map<string, HittablePlacement[]>();
    for (const placement of placements) {
      const list = byModel.get(placement.model);
      if (list) list.push(placement);
      else byModel.set(placement.model, [placement]);
    }

    for (const [model, slots] of byModel) {
      const asset = library.get('nature', model);
      // ScatterField only diverts slots whose canonical asset loaded, so a miss
      // here is a placement bug; skip rather than crash the whole world build.
      if (!asset) continue;
      const mesh = this.buildMesh(asset, slots, library);
      this.group.add(mesh);
    }
  }

  /**
   * Swing resolution: every live unbroken prop within `radius` of (x, z) AND in
   * the facing half-plane (dot of offset with the punch direction > 0) reacts.
   */
  punch(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    radius: number,
    strength: number,
  ): PunchResult {
    const result: PunchResult = { hits: 0, trees: 0, broken: 0 };
    const radiusSq = radius * radius;

    for (const instance of this.instances) {
      if (instance.broken) continue;
      const dx = instance.placement.x - x;
      const dz = instance.placement.z - z;
      if (dx * dx + dz * dz > radiusSq) continue;
      if (dx * dirX + dz * dirZ <= 0) continue;

      result.hits += 1;
      if (instance.placement.kind === 'tree') {
        result.trees += 1;
        this.shakeTree(instance, dirX, dirZ, strength);
      } else if (this.damageBreakable(instance, dirX, dirZ, strength)) {
        result.broken += 1;
      }
    }
    return result;
  }

  update(delta: number): void {
    if (delta <= 0 || this.animating.size === 0) return;

    const touched = new Set<THREE.InstancedMesh>();
    for (const instance of this.animating) {
      if (instance.popTime >= 0) this.updatePop(instance, delta);
      else this.updateShake(instance, delta);
      touched.add(instance.mesh);
    }
    for (const mesh of touched) mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Nearest live unbroken prop of `kind` to (x, z) — the test-hook seam that
   * lets probes walk straight to a punchable prop instead of grid-scanning
   * (live slots are scattered, so their positions aren't knowable a priori).
   */
  nearest(x: number, z: number, kind: HittableKind): { x: number; z: number } | null {
    let best: Instance | null = null;
    let bestDistSq = Infinity;
    for (const instance of this.instances) {
      if (instance.broken || instance.placement.kind !== kind) continue;
      const dx = instance.placement.x - x;
      const dz = instance.placement.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = instance;
      }
    }
    return best ? { x: best.placement.x, z: best.placement.z } : null;
  }

  diagnostics(): { trees: number; breakables: number; broken: number; shaking: number } {
    let trees = 0;
    for (const instance of this.instances) {
      if (instance.placement.kind === 'tree') trees += 1;
    }
    return {
      trees,
      breakables: this.instances.length - trees,
      broken: this.brokenCount,
      shaking: this.animating.size,
    };
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.instances.length = 0;
    this.meshes.length = 0;
    this.animating.clear();
  }

  private buildMesh(
    asset: ModelAsset,
    slots: readonly HittablePlacement[],
    library: AssetLibrary,
  ): THREE.InstancedMesh {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(asset.position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(asset.normal, 3));
    if (asset.color) geometry.setAttribute('color', new THREE.BufferAttribute(asset.color, 3));
    geometry.setIndex(new THREE.BufferAttribute(asset.index, 1));
    this.geometries.push(geometry);

    const mesh = new THREE.InstancedMesh(geometry, library.material('nature'), slots.length);
    mesh.name = `hittable-${asset.id}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Instances span whole chunks; a single bounding sphere would pop them all.
    mesh.frustumCulled = false;

    for (let i = 0; i < slots.length; i += 1) {
      const placement = slots[i];
      scratchEuler.set(placement.tiltX, placement.yaw, placement.tiltZ);
      scratchQuat.setFromEuler(scratchEuler);
      scratchPos.set(placement.x, placement.y, placement.z);
      scratchScale.setScalar(placement.scale);
      const base = new THREE.Matrix4().compose(scratchPos, scratchQuat, scratchScale);
      mesh.setMatrixAt(i, base);
      this.instances.push({
        mesh,
        index: i,
        placement,
        base,
        hp: placement.kind === 'breakable' ? BREAKABLE_HP : Infinity,
        broken: false,
        shakeAmp: 0,
        shakeTime: 0,
        axisX: 0,
        axisZ: 0,
        popTime: -1,
      });
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.meshes.push(mesh);
    return mesh;
  }

  private shakeTree(instance: Instance, dirX: number, dirZ: number, strength: number): void {
    // Rotation axis perpendicular to the punch so the canopy tips AWAY from
    // the puncher: axis = up × dir = (dirZ, 0, −dirX).
    instance.axisX = dirZ;
    instance.axisZ = -dirX;
    instance.shakeAmp = Math.max(
      instance.shakeAmp,
      Math.min(0.1 + 0.05 * strength, 0.22),
    );
    instance.shakeTime = 0;
    this.animating.add(instance);

    const { placement } = instance;
    this.fx.burst({
      x: placement.x,
      y: placement.y + placement.height * 0.72,
      z: placement.z,
      count: 16,
      colors: LEAF_PALETTES[placement.model] ?? LEAF_PALETTES.tree_default,
      speed: 2.6,
      upBias: 0.25,
      life: 1.1,
      gravity: -5,
    });
  }

  /** Returns true when this hit destroyed the breakable. */
  private damageBreakable(
    instance: Instance,
    dirX: number,
    dirZ: number,
    strength: number,
  ): boolean {
    instance.hp -= strength;
    const { placement } = instance;

    if (instance.hp <= 0) {
      // Counted broken immediately so a second swing can't double-pop it; the
      // pop animation is purely visual from here.
      instance.broken = true;
      this.brokenCount += 1;
      instance.popTime = 0;
      instance.shakeAmp = 0;
      this.animating.add(instance);
      this.fx.burst({
        x: placement.x,
        y: placement.y + placement.height * 0.5,
        z: placement.z,
        count: 22,
        colors: placement.model.startsWith('mushroom') ? MUSHROOM_CHIPS : WOOD_CHIPS,
        speed: 3.4,
        upBias: 0.7,
        life: 0.8,
      });
      return true;
    }

    // Survived: flinch shake plus a few chips so the hit still lands visually.
    instance.axisX = dirZ;
    instance.axisZ = -dirX;
    instance.shakeAmp = Math.max(instance.shakeAmp, 0.09);
    instance.shakeTime = 0;
    this.animating.add(instance);
    this.fx.burst({
      x: placement.x,
      y: placement.y + placement.height * 0.6,
      z: placement.z,
      count: 6,
      colors: placement.model.startsWith('mushroom') ? MUSHROOM_CHIPS : WOOD_CHIPS,
      speed: 2.2,
      life: 0.6,
    });
    return false;
  }

  private updateShake(instance: Instance, delta: number): void {
    instance.shakeTime += delta;
    const envelope = instance.shakeAmp * Math.exp(-SHAKE_DAMPING * instance.shakeTime);
    if (envelope < SHAKE_EPSILON) {
      instance.shakeAmp = 0;
      instance.mesh.setMatrixAt(instance.index, instance.base);
      this.animating.delete(instance);
      return;
    }
    const angle = envelope * Math.sin(SHAKE_FREQUENCY * instance.shakeTime);
    this.composeAbout(instance, angle, 1);
  }

  private updatePop(instance: Instance, delta: number): void {
    instance.popTime += delta;
    const t = instance.popTime;
    if (t >= POP_END) {
      // Scale 0 exactly would make the instance matrix singular; a hair above
      // zero keeps it invertible and equally invisible.
      this.composeAbout(instance, 0, 0.0001);
      instance.popTime = -1;
      this.animating.delete(instance);
      return;
    }
    const scale =
      t < POP_SWELL_END
        ? 1 + (t / POP_SWELL_END) * 0.18
        : Math.max(0.0001, 1.18 * (1 - (t - POP_SWELL_END) / (POP_END - POP_SWELL_END)));
    this.composeAbout(instance, 0, scale);
  }

  /**
   * M = T(p) · R(axis, θ) · S(s) · T(−p) · base — rotate/scale about the prop's
   * base point p so trees pivot at the roots and pops shrink in place.
   */
  private composeAbout(instance: Instance, angle: number, scale: number): void {
    const { placement } = instance;
    scratchAxis.set(instance.axisX, 0, instance.axisZ);
    if (scratchAxis.lengthSq() < 1e-8) scratchAxis.set(1, 0, 0);
    else scratchAxis.normalize();

    scratchMatrix.makeTranslation(-placement.x, -placement.y, -placement.z);
    scratchMatrix.premultiply(scratchRotation.makeScale(scale, scale, scale));
    scratchMatrix.premultiply(scratchRotation.makeRotationAxis(scratchAxis, angle));
    scratchMatrix.premultiply(
      scratchRotation.makeTranslation(placement.x, placement.y, placement.z),
    );
    scratchMatrix.multiply(instance.base);
    instance.mesh.setMatrixAt(instance.index, scratchMatrix);
  }
}
