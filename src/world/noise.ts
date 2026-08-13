import { createSeededRandom } from '../utils/random';

export type Noise2D = (x: number, y: number) => number;

/**
 * Seeded gradient noise, roughly in [-0.7, 0.7].
 *
 * The permutation and gradient tables are built from `createSeededRandom`, so
 * the whole terrain is a pure function of the world seed — no `Math.random`
 * anywhere in the chain (CLAUDE.md -> "Determinism rules").
 */
export function createGradientNoise(seed: number): Noise2D {
  const random = createSeededRandom(seed);
  const MASK = 255;

  const permutation = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) permutation[i] = i;
  // Fisher-Yates with the seeded generator.
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swap = permutation[i];
    permutation[i] = permutation[j];
    permutation[j] = swap;
  }

  // Doubled so `perm[a + b]` never needs a wrap check for a, b <= 255.
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i += 1) perm[i] = permutation[i & MASK];

  const gradientX = new Float32Array(256);
  const gradientY = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const angle = random() * Math.PI * 2;
    gradientX[i] = Math.cos(angle);
    gradientY[i] = Math.sin(angle);
  }

  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

  return (x, y) => {
    const floorX = Math.floor(x);
    const floorY = Math.floor(y);
    const cellX = floorX & MASK;
    const cellY = floorY & MASK;
    const fracX = x - floorX;
    const fracY = y - floorY;
    const u = fade(fracX);
    const v = fade(fracY);

    const aa = perm[perm[cellX] + cellY] & MASK;
    const ba = perm[perm[cellX + 1] + cellY] & MASK;
    const ab = perm[perm[cellX] + cellY + 1] & MASK;
    const bb = perm[perm[cellX + 1] + cellY + 1] & MASK;

    const lower = mix(
      gradientX[aa] * fracX + gradientY[aa] * fracY,
      gradientX[ba] * (fracX - 1) + gradientY[ba] * fracY,
      u,
    );
    const upper = mix(
      gradientX[ab] * fracX + gradientY[ab] * (fracY - 1),
      gradientX[bb] * (fracX - 1) + gradientY[bb] * (fracY - 1),
      u,
    );
    return mix(lower, upper, v);
  };
}

/** Fractal Brownian motion over `createGradientNoise`, normalised to ~[-1, 1]. */
export function createFbm(seed: number, octaves = 4, lacunarity = 2, gain = 0.5): Noise2D {
  const noise = createGradientNoise(seed);
  let normalisation = 0;
  let amplitude = 1;
  for (let i = 0; i < octaves; i += 1) {
    normalisation += amplitude;
    amplitude *= gain;
  }
  const scale = 1 / (normalisation * 0.7);

  return (x, y) => {
    let sum = 0;
    let currentAmplitude = 1;
    let frequency = 1;
    for (let i = 0; i < octaves; i += 1) {
      sum += noise(x * frequency, y * frequency) * currentAmplitude;
      frequency *= lacunarity;
      currentAmplitude *= gain;
    }
    return sum * scale;
  };
}

export const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** Squared distance from a point to a segment — used for road masks. */
export function distanceToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq === 0 ? 0 : clamp01(((px - ax) * dx + (pz - az) * dz) / lengthSq);
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return Math.hypot(px - cx, pz - cz);
}
