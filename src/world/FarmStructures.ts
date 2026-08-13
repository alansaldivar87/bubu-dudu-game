import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';
import { AssetLibrary, GeometryBatch, ModelAsset, assetFromGeometry } from './AssetLibrary';
import { FARMSTEADS, WORLD, heightAt } from './worldMap';

/**
 * Barns, silos and windmills.
 *
 * No CC0 low-poly source for these exists across Kenney, Poly Haven or
 * Quaternius (see ASSETS.md -> "Sourced-then-rejected"), so they are authored
 * from primitives here. They bake to vertex colours and ride the nature kit's
 * material, which keeps the palette consistent and the draw-call cost at zero.
 */

/** Palette sampled to sit alongside Kenney's nature kit rather than fight it. */
const PAINT = {
  barnRed: 0xa8402f,
  barnTrim: 0xf1e7d6,
  roofSlate: 0x4c4a52,
  siloMetal: 0xd9d3c4,
  siloCap: 0x8a8f96,
  woodBeam: 0x8f6242,
  windmillBlade: 0xf1e7d6,
  stone: 0x9a958a,
} as const;

type Part = { geometry: THREE.BufferGeometry; color: number };

function box(width: number, height: number, depth: number, color: number): Part {
  return { geometry: new THREE.BoxGeometry(width, height, depth), color };
}

function cylinder(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  segments: number,
  color: number,
): Part {
  return {
    geometry: new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments),
    color,
  };
}

/** Positions a part in structure-local space and folds it into `parts`. */
function at(
  parts: Part[],
  part: Part,
  x: number,
  y: number,
  z: number,
  rotation?: THREE.Euler,
): void {
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  if (rotation) quaternion.setFromEuler(rotation);
  matrix.compose(new THREE.Vector3(x, y, z), quaternion, new THREE.Vector3(1, 1, 1));
  part.geometry.applyMatrix4(matrix);
  parts.push(part);
}

/**
 * Gambrel-roofed barn, 14 x 9 x 10 units — about six times a chibi rig's height,
 * so it reads as the biggest thing in the farm belt.
 */
function barnParts(): Part[] {
  const parts: Part[] = [];
  const width = 14;
  const depth = 10;
  const wallHeight = 6;

  at(parts, box(width, wallHeight, depth, PAINT.barnRed), 0, wallHeight / 2, 0);

  // Gambrel: a shallow upper pitch over a steep lower pitch, four slabs total.
  const lowerRise = 2.2;
  const upperRise = 2.0;
  const lowerRun = width / 2 - 2.2;
  const lowerLength = Math.hypot(lowerRun, lowerRise);
  const lowerAngle = Math.atan2(lowerRise, lowerRun);
  const upperRun = 2.2;
  const upperLength = Math.hypot(upperRun, upperRise);
  const upperAngle = Math.atan2(upperRise, upperRun);

  for (const side of [-1, 1]) {
    at(
      parts,
      box(lowerLength, 0.5, depth + 0.9, PAINT.roofSlate),
      (side * (width / 2 + 2.2)) / 2,
      wallHeight + lowerRise / 2,
      0,
      new THREE.Euler(0, 0, side * lowerAngle),
    );
    at(
      parts,
      box(upperLength, 0.5, depth + 0.9, PAINT.roofSlate),
      (side * upperRun) / 2,
      wallHeight + lowerRise + upperRise / 2,
      0,
      new THREE.Euler(0, 0, side * upperAngle),
    );
  }

  // Gable end trim: the white barn-door frame and the hayloft opening.
  at(parts, box(4.6, 5.2, 0.35, PAINT.barnTrim), 0, 2.6, depth / 2 + 0.02);
  at(parts, box(3.8, 4.4, 0.3, PAINT.woodBeam), 0, 2.3, depth / 2 + 0.16);
  at(parts, box(2.2, 2.0, 0.3, PAINT.woodBeam), 0, wallHeight + 1.4, depth / 2 + 0.05);
  at(parts, box(width + 0.3, 0.5, 0.5, PAINT.barnTrim), 0, wallHeight - 0.1, depth / 2 + 0.05);
  at(parts, box(0.5, wallHeight, 0.5, PAINT.barnTrim), -width / 2, wallHeight / 2, depth / 2);
  at(parts, box(0.5, wallHeight, 0.5, PAINT.barnTrim), width / 2, wallHeight / 2, depth / 2);

  return parts;
}

/** Corrugated grain silo with a conical cap. */
function siloParts(): Part[] {
  const parts: Part[] = [];
  const radius = 2.7;
  const height = 13;
  at(parts, cylinder(radius, radius, height, 14, PAINT.siloMetal), 0, height / 2, 0);
  at(parts, cylinder(0.05, radius + 0.25, 2.6, 14, PAINT.siloCap), 0, height + 1.3, 0);
  // Banding, so the flat cylinder catches a highlight break.
  for (const y of [3.2, 6.6, 10]) {
    at(parts, cylinder(radius + 0.09, radius + 0.09, 0.35, 14, PAINT.siloCap), 0, y, 0);
  }
  at(parts, cylinder(radius + 0.5, radius + 0.6, 0.6, 14, PAINT.stone), 0, 0.3, 0);
  return parts;
}

/** Four-blade windmill on a tapered tower. */
function windmillParts(): Part[] {
  const parts: Part[] = [];
  const height = 12;
  at(parts, cylinder(1.5, 2.9, height, 12, PAINT.siloMetal), 0, height / 2, 0);
  at(parts, cylinder(1.6, 1.6, 1.1, 12, PAINT.roofSlate), 0, height + 0.4, 0);
  at(parts, cylinder(0.45, 0.45, 1.4, 10, PAINT.woodBeam), 0, height + 0.6, 1.2, new THREE.Euler(Math.PI / 2, 0, 0));

  for (let i = 0; i < 4; i += 1) {
    const angle = (i / 4) * Math.PI * 2;
    const blade = box(1.5, 6.4, 0.22, PAINT.windmillBlade);
    // Blades sit in the XY plane and are pushed clear of the tower on +Z.
    at(
      parts,
      blade,
      Math.sin(angle) * 3.4,
      height + 0.6 + Math.cos(angle) * 3.4,
      1.9,
      new THREE.Euler(0, 0, -angle),
    );
  }

  at(parts, box(3.2, 0.4, 3.2, PAINT.stone), 0, 0.2, 0);
  return parts;
}

/** Open-sided hay shelter — the small structure that fills out a farmyard. */
function shelterParts(): Part[] {
  const parts: Part[] = [];
  const width = 7;
  const depth = 5.5;
  const postHeight = 3.4;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      at(
        parts,
        box(0.45, postHeight, 0.45, PAINT.woodBeam),
        (sx * (width - 0.8)) / 2,
        postHeight / 2,
        (sz * (depth - 0.8)) / 2,
      );
    }
  }
  at(parts, box(width, 0.4, depth, PAINT.roofSlate), 0, postHeight + 0.2, 0);
  at(parts, box(width * 0.7, 1.9, depth * 0.6, PAINT.woodBeam), 0, 0.95, -0.4);
  return parts;
}

function toAsset(id: string, parts: Part[], color: number): ModelAsset {
  // Every part is already positioned in structure-local space, so a plain merge
  // is enough; colours are baked per part below.
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;
  const tint = new THREE.Color();

  for (const part of parts) {
    const position = part.geometry.getAttribute('position');
    const normal = part.geometry.getAttribute('normal');
    const index = part.geometry.getIndex();
    tint.setHex(part.color);

    for (let i = 0; i < position.count; i += 1) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(tint.r, tint.g, tint.b);
    }
    if (index) {
      for (let i = 0; i < index.count; i += 1) indices.push(vertexCount + index.getX(i));
    } else {
      for (let i = 0; i < position.count; i += 1) indices.push(vertexCount + i);
    }
    vertexCount += position.count;
    part.geometry.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(normals), 3));
  geometry.setIndex(indices);

  const asset = assetFromGeometry(id, geometry, color);
  return { ...asset, color: Float32Array.from(colors) };
}

export type FarmOutput = {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  colliders: { x: number; z: number; radius: number }[];
  triangles: number;
  structures: number;
};

/**
 * Places a barn, silo, windmill and hay shelter at every farmstead anchor,
 * rotated as a yard rather than dropped independently.
 */
export function buildFarmsteads(library: AssetLibrary): FarmOutput {
  const random = createSeededRandom(WORLD.seed + 7717);
  const batch = new GeometryBatch('color');
  const colliders: { x: number; z: number; radius: number }[] = [];

  const assets = {
    barn: toAsset('farm-barn', barnParts(), PAINT.barnRed),
    silo: toAsset('farm-silo', siloParts(), PAINT.siloMetal),
    windmill: toAsset('farm-windmill', windmillParts(), PAINT.siloMetal),
    shelter: toAsset('farm-shelter', shelterParts(), PAINT.woodBeam),
  };

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  let structures = 0;

  // Yard layout in farmstead-local space: barn anchors it, the rest fan out.
  const layout: readonly { key: keyof typeof assets; x: number; z: number; radius: number }[] = [
    { key: 'barn', x: 0, z: 0, radius: 7 },
    { key: 'silo', x: 11.5, z: -3.5, radius: 3.4 },
    { key: 'windmill', x: -12, z: 6, radius: 3 },
    { key: 'shelter', x: 3, z: 12.5, radius: 3.6 },
  ];

  for (const stead of FARMSTEADS) {
    for (const item of layout) {
      // The windmill is the optional piece — not every farm gets one.
      if (item.key === 'windmill' && random() < 0.35) continue;

      const cos = Math.cos(stead.rotation);
      const sin = Math.sin(stead.rotation);
      const x = stead.x + item.x * cos - item.z * sin;
      const z = stead.z + item.x * sin + item.z * cos;
      const yaw = stead.rotation + (random() - 0.5) * 0.15;

      quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
      position.set(x, heightAt(x, z) - 0.15, z);
      matrix.compose(position, quaternion, one);
      batch.add(assets[item.key], matrix);
      colliders.push({ x, z, radius: item.radius });
      structures += 1;
    }
  }

  const group = new THREE.Group();
  group.name = 'farmsteads';
  const meshes: THREE.Mesh[] = [];
  const geometry = batch.build();

  if (geometry) {
    const mesh = new THREE.Mesh(geometry, library.material('nature'));
    mesh.name = 'farmstead-structures';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    meshes.push(mesh);
  }

  return { group, meshes, colliders, triangles: batch.triangles, structures };
}
