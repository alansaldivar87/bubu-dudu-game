import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/**
 * Plushie-blob geometry: a sphere with baked aspect ratio, seeded
 * low-frequency lumps, a cheek/hip bulge at a chosen latitude, chin/bottom
 * flattening, and an optional beanbag floor clamp.
 *
 * The sticker characters are hand-drawn — heads and bodies are never true
 * circles: heads are wider than tall with the widest line at ~62% down from
 * the crown and a chin arc flatter than the dome; bodies are gravity-squashed
 * pears. Displacing along the vertex direction keeps the UV seam and poles
 * crack-free (duplicated vertices share a position, so they share a
 * displacement), and a fixed seed keeps every build identical for visual
 * baselines. Outline shells rebuild with `radius + thickness` and the same
 * seed so the inflated hull tracks the lumpy silhouette exactly.
 */
export type PlushieParams = {
  radius: number;
  /** Baked axis scale — aspect ratio lives in the geometry, not the mesh. */
  scale: { x: number; y: number; z: number };
  /** Rough number of fluff lumps around the circumference (stickers: ~4–5). */
  lumps: number;
  /** Lump amplitude as a fraction of radius (stickers read ~0.03). */
  amplitude: number;
  seed: number;
  /**
   * Widen the shape at a latitude band (cheek line / pear hips).
   * `latitude` is the fraction from crown (0) to bottom (1); `amplitude` is a
   * fraction of radius; `sigma` is the band's gaussian falloff in latitude.
   */
  bulge?: { latitude: number; amplitude: number; sigma: number };
  /** Flatten the cap below `fromLatitude` by scaling its height (chin ≈ 0.8). */
  capFlatten?: { fromLatitude: number; yScale: number };
  /** Squash the whole lower hemisphere (gravity beanbag ≈ 0.8). */
  bottomHemisphereYScale?: number;
  /**
   * Beanbag floor: fraction of the (scaled) radius below which the underside
   * is compressed toward flat. 0/undefined = fully round.
   */
  flattenBottom?: number;
  widthSegments?: number;
  heightSegments?: number;
};

const HARMONICS = 4;

export function createPlushieGeometry(params: PlushieParams): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(
    params.radius,
    params.widthSegments ?? 40,
    params.heightSegments ?? 30,
  );

  const random = createSeededRandom(params.seed);
  // Random unit directions + phases; sin(dir·n * freq + phase) summed over a
  // few harmonics gives smooth deterministic blob noise from direction alone.
  const fields = Array.from({ length: HARMONICS }, (_, index) => {
    const direction = new THREE.Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
    return {
      direction,
      frequency: params.lumps * (0.6 + 0.5 * index) * 0.5,
      phase: random() * Math.PI * 2,
      weight: 1 / (index + 1),
    };
  });
  const totalWeight = fields.reduce((sum, field) => sum + field.weight, 0);

  const positions = geometry.attributes.position as THREE.BufferAttribute;
  const vertex = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let i = 0; i < positions.count; i += 1) {
    vertex.fromBufferAttribute(positions, i);
    normal.copy(vertex).normalize();
    // Latitude fraction: 0 at the crown, 1 at the bottom pole.
    const latitude = (1 - normal.y) / 2;

    let noise = 0;
    for (const field of fields) {
      noise += field.weight * Math.sin(normal.dot(field.direction) * field.frequency + field.phase);
    }
    noise /= totalWeight;
    vertex.addScaledVector(normal, params.radius * params.amplitude * noise);

    if (params.bulge) {
      const offset = (latitude - params.bulge.latitude) / params.bulge.sigma;
      const widen = 1 + params.bulge.amplitude * Math.exp(-0.5 * offset * offset);
      vertex.x *= widen;
      vertex.z *= widen;
    }

    if (params.capFlatten && latitude > params.capFlatten.fromLatitude) {
      const capStartY = params.radius * (1 - 2 * params.capFlatten.fromLatitude);
      vertex.y = capStartY + (vertex.y - capStartY) * params.capFlatten.yScale;
    }

    if (params.bottomHemisphereYScale && vertex.y < 0) {
      vertex.y *= params.bottomHemisphereYScale;
    }

    vertex.x *= params.scale.x;
    vertex.y *= params.scale.y;
    vertex.z *= params.scale.z;

    if (params.flattenBottom) {
      const lowest = -params.radius * params.scale.y * (params.bottomHemisphereYScale ?? 1);
      const floor = lowest * (1 - params.flattenBottom);
      if (vertex.y < floor) {
        vertex.y = floor + (vertex.y - floor) * 0.25;
      }
    }

    positions.setXYZ(i, vertex.x, vertex.y, vertex.z);
  }

  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}
