import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createOutlineMaterial, pixelScaleFor, OUTLINE_COLOR } from './OutlineMaterial';
import {
  bakeOutlineNormals,
  OUTLINE_NORMAL_ATTRIBUTE,
  OUTLINE_SCALE_ATTRIBUTE,
} from './outlineNormals';

/**
 * Proof harness for the one thing that makes world outlines hard.
 *
 * Hard-edged kit models carry **split** vertex normals at every crease, so
 * naive normal extrusion pushes the three copies of a box corner in three
 * different directions and tears the hull open. This page renders the same
 * merged geometry twice — left with `normal`, right with the welded
 * `aOutlineNormal` — at an exaggerated line weight, and prints the measured
 * corner split for both.
 *
 * Served by the dev server at `/src/world/outline/cornerProof.html`.
 */

/** Same shader as the shipping outline, but deliberately extruding the raw normal. */
function createNaiveOutlineMaterial(widthPx: number, pixelScale: number): THREE.MeshBasicMaterial {
  const uniforms = {
    uWidthPx: { value: widthPx },
    uPixelScale: { value: pixelScale },
    uMinWorldWidth: { value: 0.0 },
    uMaxWorldWidth: { value: 10 },
  };
  const material = new THREE.MeshBasicMaterial({ color: OUTLINE_COLOR, side: THREE.BackSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      'uniform float uWidthPx;\nuniform float uPixelScale;\nuniform float uMinWorldWidth;\nuniform float uMaxWorldWidth;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 mvPosition = vec4( transformed, 1.0 );
        mvPosition = modelViewMatrix * mvPosition;
        vec3 n = normalize( normalMatrix * normal );
        float width = clamp( uWidthPx * uPixelScale * max( -mvPosition.z, 0.05 ), uMinWorldWidth, uMaxWorldWidth );
        mvPosition.xyz += n * width;
        gl_Position = projectionMatrix * mvPosition;
      `,
      );
  };
  material.customProgramCacheKey = () => 'world-outline-naive';
  return material;
}

/**
 * Largest distance any two coincident source vertices end up apart once the
 * hull is extruded by `width`. Zero means the hull is still watertight; anything
 * above zero is a hole at a crease.
 */
function measureHullSplit(geometry: THREE.BufferGeometry, attribute: string, width: number): number {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute(attribute);
  const scale =
    attribute === OUTLINE_NORMAL_ATTRIBUTE ? geometry.getAttribute(OUTLINE_SCALE_ATTRIBUTE) : null;
  const buckets = new Map<string, number[]>();

  for (let i = 0; i < position.count; i += 1) {
    const key = `${position.getX(i).toFixed(4)},${position.getY(i).toFixed(4)},${position
      .getZ(i)
      .toFixed(4)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(i);
    else buckets.set(key, [i]);
  }

  const extruded = new THREE.Vector3();
  const other = new THREE.Vector3();
  let worst = 0;

  // Exactly what the vertex shader does, on the CPU.
  const offset = (out: THREE.Vector3, i: number): void => {
    const w = width * (scale ? scale.getX(i) : 1);
    out.set(
      position.getX(i) + normal.getX(i) * w,
      position.getY(i) + normal.getY(i) * w,
      position.getZ(i) + normal.getZ(i) * w,
    );
  };

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    for (let a = 0; a < bucket.length; a += 1) {
      offset(extruded, bucket[a]);
      for (let b = a + 1; b < bucket.length; b += 1) {
        offset(other, bucket[b]);
        worst = Math.max(worst, extruded.distanceTo(other));
      }
    }
  }
  return worst;
}

/** A stand-in for a Kenney kit building: two hard-edged boxes, merged. */
function buildKitLikeGeometry(): THREE.BufferGeometry {
  const body = new THREE.BoxGeometry(1.6, 1.2, 1.2);
  const roof = new THREE.BoxGeometry(1.0, 0.7, 0.9);
  roof.translate(0.15, 0.95, 0);
  const merged = mergeGeometries([body, roof], false);
  body.dispose();
  roof.dispose();
  if (!merged) throw new Error('cornerProof: merge failed');
  merged.computeBoundingSphere();
  return merged;
}

export function runCornerProof(canvas: HTMLCanvasElement, readout: HTMLElement): void {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0xa8d8f0, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, canvas.clientWidth / canvas.clientHeight, 0.1, 60);
  camera.position.set(3.2, 2.6, 5.4);
  camera.lookAt(0, 0.2, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 1.1));
  const sun = new THREE.DirectionalLight(0xfff3d6, 2.0);
  sun.position.set(0.48, 0.68, 0.55).multiplyScalar(10);
  scene.add(sun);

  const geometry = buildKitLikeGeometry();
  const bake = bakeOutlineNormals(geometry);
  const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.8 });

  // Exaggerated on purpose: at the shipping 2.2 px the tear is a hairline.
  const widthPx = 14;
  const pixelScale = pixelScaleFor(38, canvas.clientHeight);
  const naive = createNaiveOutlineMaterial(widthPx, pixelScale);
  const welded = createOutlineMaterial({ widthPx, minWorldWidth: 0, maxWorldWidth: 10 });
  welded.setPixelScale(pixelScale);

  for (const [x, outlineMaterial] of [
    [-1.35, naive],
    [1.35, welded.material],
  ] as const) {
    const prop = new THREE.Mesh(geometry, bodyMaterial);
    prop.position.x = x;
    scene.add(prop);
    const hull = new THREE.Mesh(geometry, outlineMaterial);
    hull.position.x = x;
    scene.add(hull);
  }

  renderer.render(scene, camera);

  // The same measurement the shader performs, done on the CPU so the claim is a
  // number and not an impression.
  const width = 0.05;
  const naiveSplit = measureHullSplit(geometry, 'normal', width);
  const weldedSplit = measureHullSplit(geometry, OUTLINE_NORMAL_ATTRIBUTE, width);

  readout.textContent = [
    `vertices ${bake.vertices}  ->  welded positions ${bake.clusters}` +
      `  (split copies repaired: ${bake.weldedVertices}, ` +
      `${((bake.weldedVertices / bake.vertices) * 100).toFixed(0)}%)`,
    `weld time ${bake.millis} ms   degenerate clusters ${bake.degenerate}` +
      `   max crease widening x${bake.maxScale}`,
    `max corner split @ width ${width}:  naive normal ${naiveSplit.toFixed(
      6,
    )}   welded normal ${weldedSplit.toFixed(6)}`,
    weldedSplit === 0
      ? 'PASS - the welded hull is watertight; every crease copy lands on one point.'
      : 'FAIL - the welded hull still tears.',
  ].join('\n');
}
