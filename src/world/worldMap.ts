import * as THREE from 'three';
import { clamp01, createFbm, distanceToSegment, smoothstep } from './noise';

/**
 * The single source of truth for world layout.
 *
 * Terrain vertices, the ground splat mask, prop scattering and the city/farm
 * placers all read from the same analytic functions here, so the shader and the
 * CPU can never disagree about where a road or a field is. Everything is a pure
 * function of `WORLD.seed`.
 */
export const WORLD = {
  seed: 1337,
  /** World is `size` x `size` units centred on the origin. */
  size: 512,
  half: 256,
  /** Keep characters just inside the terrain edge. */
  playableHalf: 242,
  /** Terrain grid segments per axis (128 -> 32,768 triangles). */
  segments: 128,
  /** Splat mask resolution: 1 texel per world unit. */
  maskResolution: 512,
  /** Macro colour-variation map; low frequency, so low resolution is plenty. */
  variationResolution: 128,
} as const;

export const CITY = {
  centerX: -118,
  centerZ: -112,
  halfX: 96,
  halfZ: 80,
  /** Street spacing; also the city block size used by the building placer. */
  blockSize: 32,
  streetHalfWidth: 4.4,
  sidewalkWidth: 3.6,
} as const;

export type FieldPlot = {
  centerX: number;
  centerZ: number;
  halfX: number;
  halfZ: number;
  /** 0 = ploughed soil rows, 1 = standing crop, 2 = pasture (grass + fences). */
  kind: 0 | 1 | 2;
};

export const FIELDS: readonly FieldPlot[] = [
  { centerX: 116, centerZ: 74, halfX: 48, halfZ: 34, kind: 1 },
  { centerX: 168, centerZ: 6, halfX: 34, halfZ: 40, kind: 0 },
  { centerX: 74, centerZ: 148, halfX: 44, halfZ: 30, kind: 1 },
  { centerX: 158, centerZ: -92, halfX: 38, halfZ: 32, kind: 0 },
  { centerX: 34, centerZ: 84, halfX: 26, halfZ: 22, kind: 2 },
] as const;

/** Farmstead anchors: barn / silo / windmill clusters beside their fields. */
export const FARMSTEADS = [
  { x: 74, z: 52, rotation: 0.35 },
  { x: 176, z: 62, rotation: -0.8 },
  { x: 30, z: 132, rotation: 1.9 },
  { x: 156, z: -46, rotation: 2.6 },
] as const;

type Polyline = readonly (readonly [number, number])[];

/** Highways linking city -> spawn meadow -> farm belt. Spawn sits ~24 units off the main road. */
const HIGHWAYS: readonly Polyline[] = [
  [
    [-118, -112],
    [-72, -84],
    [-30, -44],
    [8, -10],
    [46, 22],
    [86, 52],
    [120, 76],
  ],
  [
    [8, -10],
    [22, 52],
    [40, 108],
    [30, 176],
  ],
  [
    [86, 52],
    [140, 20],
    [166, -40],
    [158, -96],
  ],
] as const;

const HIGHWAY_HALF_WIDTH = 5.4;

type Segment = readonly [number, number, number, number];

/** Street centre-lines of the city lattice, clipped to the district rectangle. */
function latticeLines(center: number, half: number): number[] {
  const lines: number[] = [];
  const count = Math.ceil(half / CITY.blockSize);
  for (let i = -count; i <= count; i += 1) {
    const value = center + i * CITY.blockSize;
    // A line exactly on the rect edge is kept; anything beyond it would paint
    // asphalt into the surrounding meadow.
    if (Math.abs(value - center) <= half + 1e-6) lines.push(value);
  }
  return lines;
}

/**
 * The city street grid, exported so the building placer works from the very
 * same lines the terrain paints asphalt along.
 */
export const CITY_STREETS = {
  x: latticeLines(CITY.centerX, CITY.halfX),
  z: latticeLines(CITY.centerZ, CITY.halfZ),
} as const;

function buildRoadSegments(): { highways: Segment[]; streets: Segment[] } {
  const highways: Segment[] = [];
  for (const line of HIGHWAYS) {
    for (let i = 1; i < line.length; i += 1) {
      highways.push([line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]]);
    }
  }

  const streets: Segment[] = [];
  for (const x of CITY_STREETS.x) {
    streets.push([x, CITY.centerZ - CITY.halfZ, x, CITY.centerZ + CITY.halfZ]);
  }
  for (const z of CITY_STREETS.z) {
    streets.push([CITY.centerX - CITY.halfX, z, CITY.centerX + CITY.halfX, z]);
  }
  return { highways, streets };
}

const ROADS = buildRoadSegments();

// --- Noise fields -----------------------------------------------------------

const macroNoise = createFbm(WORLD.seed, 4);
const mesoNoise = createFbm(WORLD.seed + 17, 4);
const microNoise = createFbm(WORLD.seed + 91, 3);
const moistureNoise = createFbm(WORLD.seed + 233, 3);
const patchNoise = createFbm(WORLD.seed + 617, 3);

/** Soft axis-aligned rectangle falloff: 1 inside, 0 outside the feather band. */
function rectMask(
  x: number,
  z: number,
  centerX: number,
  centerZ: number,
  halfX: number,
  halfZ: number,
  feather: number,
): number {
  const dx = Math.abs(x - centerX);
  const dz = Math.abs(z - centerZ);
  return (
    smoothstep(halfX + feather, halfX - feather, dx) *
    smoothstep(halfZ + feather, halfZ - feather, dz)
  );
}

function nearestDistance(x: number, z: number, segments: readonly Segment[]): number {
  let nearest = Infinity;
  for (const [ax, az, bx, bz] of segments) {
    const distance = distanceToSegment(x, z, ax, az, bx, bz);
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

export function cityMaskAt(x: number, z: number): number {
  return rectMask(x, z, CITY.centerX, CITY.centerZ, CITY.halfX, CITY.halfZ, 26);
}

export function fieldMaskAt(x: number, z: number): number {
  let strongest = 0;
  for (const plot of FIELDS) {
    const mask = rectMask(x, z, plot.centerX, plot.centerZ, plot.halfX, plot.halfZ, 12);
    if (mask > strongest) strongest = mask;
  }
  return strongest;
}

/** Which field plot (if any) owns this point — drives which crop gets scattered. */
export function fieldPlotAt(x: number, z: number): FieldPlot | null {
  let best: FieldPlot | null = null;
  let bestMask = 0.35;
  for (const plot of FIELDS) {
    const mask = rectMask(x, z, plot.centerX, plot.centerZ, plot.halfX, plot.halfZ, 12);
    if (mask > bestMask) {
      bestMask = mask;
      best = plot;
    }
  }
  return best;
}

/** Distance in world units to the nearest paved surface. */
export function roadDistanceAt(x: number, z: number): number {
  const highway = nearestDistance(x, z, ROADS.highways);
  // City streets only exist inside the district; ignore them elsewhere so the
  // lattice does not bleed paving into the surrounding meadow.
  if (cityMaskAt(x, z) < 0.02) return highway;
  return Math.min(highway, nearestDistance(x, z, ROADS.streets));
}

export function roadMaskAt(x: number, z: number): number {
  const highway = nearestDistance(x, z, ROADS.highways);
  let mask = smoothstep(HIGHWAY_HALF_WIDTH + 2.2, HIGHWAY_HALF_WIDTH - 1.2, highway);
  const city = cityMaskAt(x, z);
  if (city > 0.02) {
    const street = nearestDistance(x, z, ROADS.streets);
    const streetMask =
      smoothstep(CITY.streetHalfWidth + 1.8, CITY.streetHalfWidth - 1.0, street) * city;
    mask = Math.max(mask, streetMask);
  }
  return mask;
}

/** > 0 in the drier east/south prairie, < 0 in the lush meadow. */
export function drynessAt(x: number, z: number): number {
  return -moistureNoise(x * 0.0026, z * 0.0026) + (x + z) * 0.0011;
}

// --- Height -----------------------------------------------------------------

/**
 * Terrain height. Rolling hills everywhere, damped to near-flat under the city,
 * the fields and the roads so buildings sit level and crop rows stay readable.
 */
export function heightAt(x: number, z: number): number {
  const macro = macroNoise(x * 0.0034, z * 0.0034) * 12.5;
  const meso = mesoNoise(x * 0.0115, z * 0.0115) * 3.1;
  const micro = microNoise(x * 0.052, z * 0.052) * 0.55;

  const city = cityMaskAt(x, z);
  const field = fieldMaskAt(x, z);
  const roadDistance = roadDistanceAt(x, z);
  const roadFlat = smoothstep(16, 4, roadDistance);

  // Detail damping: paved and worked ground loses the small-scale bumps first.
  const flatten = clamp01(Math.max(city, field * 0.9, roadFlat * 0.85));
  const detail = (meso + micro) * (1 - flatten);
  // The city also sits on a shallower version of the macro relief.
  return macro * (1 - 0.5 * city - 0.25 * field) + detail;
}

/** Approximate surface normal, used to keep props upright-ish on slopes. */
export function slopeAt(x: number, z: number): number {
  const step = 1.5;
  const dx = heightAt(x + step, z) - heightAt(x - step, z);
  const dz = heightAt(x, z + step) - heightAt(x, z - step);
  return Math.hypot(dx, dz) / (2 * step);
}

// --- Ground splat mask ------------------------------------------------------

export type GroundWeights = {
  grass: number;
  soil: number;
  asphalt: number;
  concrete: number;
};

/**
 * Ground material weights, painted in layers so they always sum to 1:
 * grass base -> field soil -> city concrete -> asphalt on top.
 */
export function groundWeightsAt(x: number, z: number, out: GroundWeights): GroundWeights {
  const asphalt = roadMaskAt(x, z);
  const city = cityMaskAt(x, z);

  let concrete = 0;
  if (city > 0.02) {
    const street = nearestDistance(x, z, ROADS.streets);
    const highway = nearestDistance(x, z, ROADS.highways);
    const paved = Math.min(street, highway);
    // Sidewalk band hugging every street, plus paved lots on some blocks.
    const sidewalk = smoothstep(
      CITY.streetHalfWidth + CITY.sidewalkWidth + 1.4,
      CITY.streetHalfWidth + CITY.sidewalkWidth - 1.4,
      paved,
    );
    const lots = smoothstep(-0.05, 0.3, patchNoise(x * 0.02, z * 0.02));
    concrete = clamp01(Math.max(sidewalk, lots * 0.9) * city);
  }
  concrete = clamp01(concrete * (1 - asphalt));

  const field = fieldMaskAt(x, z);
  // Pasture plots stay grass; only tilled plots paint soil.
  const plot = fieldPlotAt(x, z);
  const tilled = plot && plot.kind !== 2 ? field : field * 0.12;
  const soil = clamp01(tilled * (1 - asphalt - concrete));

  out.asphalt = asphalt;
  out.concrete = concrete;
  out.soil = soil;
  out.grass = clamp01(1 - asphalt - concrete - soil);
  return out;
}

/**
 * RGBA splat mask consumed by the terrain shader.
 * R = grass, G = soil, B = asphalt, A = concrete.
 */
export function createGroundMaskTexture(): THREE.DataTexture {
  const resolution = WORLD.maskResolution;
  const data = new Uint8Array(resolution * resolution * 4);
  const weights: GroundWeights = { grass: 0, soil: 0, asphalt: 0, concrete: 0 };
  const step = WORLD.size / resolution;

  for (let row = 0; row < resolution; row += 1) {
    // +0.5 samples texel centres so the mask lines up with the terrain UVs.
    const z = -WORLD.half + (row + 0.5) * step;
    for (let column = 0; column < resolution; column += 1) {
      const x = -WORLD.half + (column + 0.5) * step;
      groundWeightsAt(x, z, weights);
      const offset = (row * resolution + column) * 4;
      data[offset] = Math.round(weights.grass * 255);
      data[offset + 1] = Math.round(weights.soil * 255);
      data[offset + 2] = Math.round(weights.asphalt * 255);
      data[offset + 3] = Math.round(weights.concrete * 255);
    }
  }

  const texture = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Low-frequency colour tint that breaks up the 1k ground textures over half a
 * kilometre: greener in the moist meadow, straw-yellow across the dry prairie.
 */
export function createGroundVariationTexture(): THREE.DataTexture {
  const resolution = WORLD.variationResolution;
  const data = new Uint8Array(resolution * resolution * 4);
  const step = WORLD.size / resolution;

  for (let row = 0; row < resolution; row += 1) {
    const z = -WORLD.half + (row + 0.5) * step;
    for (let column = 0; column < resolution; column += 1) {
      const x = -WORLD.half + (column + 0.5) * step;
      const dryness = clamp01(drynessAt(x, z) * 0.5 + 0.5);
      const patch = patchNoise(x * 0.008, z * 0.008) * 0.5 + 0.5;

      // Meadow green -> prairie straw, with a little per-patch luminance drift.
      const red = THREE.MathUtils.lerp(0.72, 1.06, dryness) + (patch - 0.5) * 0.16;
      const green = THREE.MathUtils.lerp(1.02, 0.94, dryness) + (patch - 0.5) * 0.1;
      const blue = THREE.MathUtils.lerp(0.78, 0.6, dryness) + (patch - 0.5) * 0.08;

      const offset = (row * resolution + column) * 4;
      data[offset] = Math.round(clamp01(red * 0.5) * 255);
      data[offset + 1] = Math.round(clamp01(green * 0.5) * 255);
      data[offset + 2] = Math.round(clamp01(blue * 0.5) * 255);
      data[offset + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** World XZ -> [0,1] UV, matching the terrain plane's own UVs. */
export function worldToUv(x: number, z: number): { u: number; v: number } {
  return {
    u: (x + WORLD.half) / WORLD.size,
    v: (z + WORLD.half) / WORLD.size,
  };
}
