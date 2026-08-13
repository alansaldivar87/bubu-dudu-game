import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/** Hard cap on simultaneous particles; the pool is one draw call regardless. */
const CAPACITY = 256;
/** Where dead particles park — far below the world, outside every frustum. */
const PARKED_Y = -9999;

export type BurstOptions = {
  x: number;
  y: number;
  z: number;
  count: number;
  /** sRGB hexes; each particle picks one and jitters its brightness a little. */
  colors: readonly number[];
  /** Base launch speed, world units/s. Individual particles vary 0.45–1.2×. */
  speed: number;
  /** 0 = isotropic sphere, 1 = strongly upward fountain. Default 0.55. */
  upBias?: number;
  /** Mean lifetime seconds (individuals vary 0.6–1.15×). Default 0.9. */
  life?: number;
  /** Vertical acceleration. Default -12 — floaty cartoon confetti, not rain. */
  gravity?: number;
};

/**
 * One pooled `THREE.Points` cloud for every cartoon burst in the game — leaf
 * puffs off a punched tree, wood chips off a breaking stump, impact dust.
 *
 * CPU-integrated on purpose: at 256 particles the per-frame attribute write is
 * trivial, and it keeps the effect fully deterministic (seeded directions,
 * fixed pool, no allocation) so same-seed captures stay reproducible. Bursts
 * allocate oldest-first through a ring cursor, so a storm of punches recycles
 * particles quietly instead of growing anything.
 */
export class ParticleFx {
  readonly points: THREE.Points;

  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.PointsMaterial;
  private readonly positions = new Float32Array(CAPACITY * 3);
  private readonly colors = new Float32Array(CAPACITY * 3);
  private readonly velocities = new Float32Array(CAPACITY * 3);
  private readonly life = new Float32Array(CAPACITY);
  private readonly gravity = new Float32Array(CAPACITY);
  private readonly random: () => number;
  private readonly color = new THREE.Color();
  private cursor = 0;
  private aliveCount = 0;

  constructor(seed: number) {
    this.random = createSeededRandom(seed);
    for (let i = 0; i < CAPACITY; i += 1) this.positions[i * 3 + 1] = PARKED_Y;
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.material = new THREE.PointsMaterial({
      size: 0.16,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = 'particle-fx';
    // Particles fly; a stale bounding sphere would cull live bursts mid-flight.
    this.points.frustumCulled = false;
  }

  burst(options: BurstOptions): void {
    const upBias = options.upBias ?? 0.55;
    const meanLife = options.life ?? 0.9;
    const gravity = options.gravity ?? -12;

    for (let n = 0; n < options.count; n += 1) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % CAPACITY;

      // Jittered sphere direction pulled upward by upBias, then normalized.
      const dx = this.random() * 2 - 1;
      const dy = this.random() * 2 - 1 + upBias * 2;
      const dz = this.random() * 2 - 1;
      const length = Math.hypot(dx, dy, dz) || 1;
      const speed = (options.speed * (0.45 + this.random() * 0.75)) / length;
      this.velocities[i * 3] = dx * speed;
      this.velocities[i * 3 + 1] = dy * speed;
      this.velocities[i * 3 + 2] = dz * speed;

      this.positions[i * 3] = options.x + (this.random() - 0.5) * 0.3;
      this.positions[i * 3 + 1] = options.y + (this.random() - 0.5) * 0.3;
      this.positions[i * 3 + 2] = options.z + (this.random() - 0.5) * 0.3;

      this.life[i] = meanLife * (0.6 + this.random() * 0.55);
      this.gravity[i] = gravity;

      this.color.setHex(options.colors[Math.floor(this.random() * options.colors.length)]);
      const shade = 0.85 + this.random() * 0.3;
      this.colors[i * 3] = this.color.r * shade;
      this.colors[i * 3 + 1] = this.color.g * shade;
      this.colors[i * 3 + 2] = this.color.b * shade;
    }

    this.geometry.getAttribute('position').needsUpdate = true;
    this.geometry.getAttribute('color').needsUpdate = true;
  }

  update(delta: number): void {
    if (delta <= 0 || (this.aliveCount === 0 && !this.anyAlive())) return;

    let alive = 0;
    for (let i = 0; i < CAPACITY; i += 1) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= delta;
      if (this.life[i] <= 0) {
        this.positions[i * 3 + 1] = PARKED_Y;
        continue;
      }
      this.velocities[i * 3 + 1] += this.gravity[i] * delta;
      this.positions[i * 3] += this.velocities[i * 3] * delta;
      this.positions[i * 3 + 1] += this.velocities[i * 3 + 1] * delta;
      this.positions[i * 3 + 2] += this.velocities[i * 3 + 2] * delta;
      alive += 1;
    }
    this.aliveCount = alive;
    this.geometry.getAttribute('position').needsUpdate = true;
  }

  diagnostics(): { active: number; capacity: number } {
    return { active: this.aliveCount, capacity: CAPACITY };
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }

  /** A burst may land between updates; cheap scan keeps the early-out honest. */
  private anyAlive(): boolean {
    for (let i = 0; i < CAPACITY; i += 1) {
      if (this.life[i] > 0) return true;
    }
    return false;
  }
}
