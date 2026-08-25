/**
 * Wildlife: circling birds, perched birds, butterflies, and ground critters.
 *
 * ART_BIBLE §9 rows 11-12 and §8.2; WORLD_STANDARDS §7.4, §6.1/§6.2 (budget),
 * §6.3 rule 6 (instanced or not at all).
 *
 * Five draw calls for the whole living world:
 *
 *   1. birds        (toon, DoubleSide — the wings are quads)
 *   2. bird outline (BackSide inverted hull) — desktop only
 *   3. butterflies  (toon, DoubleSide, no outline: at 0.22 gu a 2 px line IS the
 *                    butterfly, and the colour is the whole point of it)
 *   4. ground critters
 *   5. ground critter outline — desktop only
 *
 * Everything is seeded. Flock paths are analytic closed splines rather than
 * simulation, so a `--freeze` capture at the same elapsed time is the same frame;
 * see the essay at the top of `Bird.ts` for why that mattered enough to give up
 * emergent flocking everywhere except one flock.
 *
 * WORLD_STANDARDS §7.3.1: **wildlife stays outdoors.** Nothing in this file may
 * spawn, wander or perch inside a building footprint — see `insideBuilding`, and
 * the `indoors` diagnostic that proves it.
 */

import * as THREE from 'three';

import type { Flock, PerchHandle } from '../entities/Bird';
import {
  BIRD_CRUISE_SPEED,
  Bird,
  BOIDS_RADIUS,
  MAX_BIRDS,
  MAX_BOIDS,
  PerchRegistry,
  createBoidsFlock,
  createSplineFlock,
  sampleFlockPath,
} from '../entities/Bird';
import type { CritterProfile } from '../entities/Critter';
import {
  CRITTER_PROFILES,
  Critter,
  DESPAWN_RADIUS,
  GROUND_KINDS,
  MAX_BUTTERFLIES,
  MAX_GROUND_CRITTERS,
  SPAWN_INNER,
  SPAWN_OUTER,
} from '../entities/Critter';
import type { NpcFrameContext, GameSystem, Rng } from './NpcDirector';
import { createPaletteBook, isReservedColor } from '../characters/NpcAppearance';
import type { PaletteBook } from '../characters/NpcAppearance';
import { insideBuilding } from '../world/BuildingFootprints';
import type { GroundWeights } from '../world/worldMap';
import { groundWeightsAt, heightAt, slopeAt } from '../world/worldMap';
import { createSeededRandom } from '../utils/random';

// §7.2 seed streams. TODO(H/L2): `streamRng('critters' | 'birds', cell)`.
const CRITTER_STREAM_OFFSET = 15715;
const BIRD_STREAM_OFFSET = 19919;

/** Fraction of the §7.4 critter cap kept in fully rural ground. See `ruralScale`. */
const RURAL_DENSITY_FLOOR = 0.4;
const RURAL_PROBE_COUNT = 12;

const ESPRESSO = '#332621';
/** Fallback if a hand-picked wildlife colour ever drifts into a hero palette. */
const SAFE_WILDLIFE = '#8fcbf0';

// ---------------------------------------------------------------------------
// Shader
// ---------------------------------------------------------------------------

const CRITTER_VERTEX_HEADER = /* glsl */ `
attribute vec4 aPart;      // motion, side, colourSlot, spare
attribute vec3 aPivot;
attribute vec4 aAnim;      // phase, flapAmount, verticalOffset, spare
attribute vec4 aColorPack;  // primary, secondary, 0, 0

uniform float uOutline;
uniform float uLinearize;
uniform float uOutlineWidthPx;
uniform float uPixelScale;

varying vec3 vCritterColor;
varying float vCritterUnlit;

vec3 critterUnpack( float packed ) {
  float b = mod( packed, 256.0 );
  float g = mod( floor( packed / 256.0 ), 256.0 );
  float r = floor( packed / 65536.0 );
  return vec3( r, g, b ) / 255.0;
}

vec3 critterToWorking( vec3 c ) {
  vec3 linear = mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( vec3( 0.04045 ), c ) );
  return mix( c, linear, uLinearize );
}

vec3 critterRotX( vec3 p, float a ) {
  float s = sin( a );
  float c = cos( a );
  return vec3( p.x, c * p.y - s * p.z, s * p.y + c * p.z );
}

vec3 critterRotZ( vec3 p, float a ) {
  float s = sin( a );
  float c = cos( a );
  return vec3( c * p.x - s * p.y, s * p.x + c * p.y, p.z );
}

void critterTransform( out vec3 outPos, out vec3 outNormal ) {
  float motion = aPart.x;
  float side = aPart.y;
  float slot = aPart.z;

  vec3 p = position - aPivot;
  vec3 n = normal;
  float phase = aAnim.x;
  float flap = aAnim.y;

  if ( motion > 0.5 && motion < 1.5 ) {
    // Wing. Amplitude comes from the instance, so the same geometry glides,
    // flaps hard on take-off, and folds when perched.
    float a = sin( phase ) * flap * side;
    p = critterRotZ( p, a );
    n = critterRotZ( n, a );
  } else if ( motion > 1.5 && motion < 2.5 ) {
    float a = sin( phase * 0.5 ) * 0.22 * max( flap, 0.15 );
    p = critterRotX( p, a );
    n = critterRotX( n, a );
  } else if ( motion > 2.5 ) {
    p.y += sin( phase * 0.5 ) * 0.018;
    p.z -= sin( phase * 0.5 ) * 0.010;
  }

  p += aPivot;
  p.y += aAnim.z;

  outPos = p;
  outNormal = n;

  vec3 c = critterUnpack( aColorPack.x );
  if ( slot > 0.5 && slot < 1.5 ) c = critterUnpack( aColorPack.y );
  else if ( slot > 1.5 ) c = vec3( 0.2, 0.14902, 0.12941 );

  vCritterColor = critterToWorking( c );
  vCritterUnlit = step( 1.5, slot );
}
`;

const CRITTER_FRAGMENT_HEADER = /* glsl */ `
varying vec3 vCritterColor;
varying float vCritterUnlit;
`;

const BODY_BEGINNORMAL = /* glsl */ `
vec3 critterPos_;
vec3 objectNormal;
critterTransform( critterPos_, objectNormal );
`;

const OUTLINE_BEGIN = /* glsl */ `
vec3 critterNormal_;
vec3 transformed;
critterTransform( transformed, critterNormal_ );
`;

const OUTLINE_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
  critterNormal_ = mat3( instanceMatrix ) * critterNormal_;
#endif
mvPosition = modelViewMatrix * mvPosition;
vec3 critterViewNormal = normalize( normalMatrix * critterNormal_ );
float critterDepth = max( -mvPosition.z, 0.05 );
mvPosition.xyz += critterViewNormal * clamp( uOutlineWidthPx * uPixelScale * critterDepth, 0.003, 0.03 );
gl_Position = projectionMatrix * mvPosition;
`;

interface CritterUniforms {
  uOutline: { value: number };
  uLinearize: { value: number };
  uOutlineWidthPx: { value: number };
  uPixelScale: { value: number };
}

function createUniforms(outline: boolean, widthPx: number): CritterUniforms {
  return {
    uOutline: { value: outline ? 1 : 0 },
    uLinearize: { value: THREE.ColorManagement.enabled ? 1 : 0 },
    uOutlineWidthPx: { value: widthPx },
    uPixelScale: {
      value: (2 * Math.tan(THREE.MathUtils.degToRad(52) * 0.5)) / 720,
    },
  };
}

function patchBody(material: THREE.MeshToonMaterial, uniforms: CritterUniforms): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      CRITTER_VERTEX_HEADER +
      shader.vertexShader
        .replace('#include <beginnormal_vertex>', BODY_BEGINNORMAL)
        .replace('#include <begin_vertex>', 'vec3 transformed = critterPos_;');
    shader.fragmentShader =
      CRITTER_FRAGMENT_HEADER +
      shader.fragmentShader
        .replace(
          'vec4 diffuseColor = vec4( diffuse, opacity );',
          'vec4 diffuseColor = vec4( vCritterColor, opacity );',
        )
        .replace(
          '#include <opaque_fragment>',
          '#include <opaque_fragment>\n\tgl_FragColor.rgb = mix( gl_FragColor.rgb, vCritterColor, vCritterUnlit );',
        );
  };
  material.customProgramCacheKey = () => 'critter-body-v1';
}

function patchOutline(material: THREE.MeshBasicMaterial, uniforms: CritterUniforms): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      CRITTER_VERTEX_HEADER +
      shader.vertexShader
        .replace('#include <begin_vertex>', OUTLINE_BEGIN)
        .replace('#include <project_vertex>', OUTLINE_PROJECT);
  };
  material.customProgramCacheKey = () => 'critter-outline-v1';
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

const MOTION_BODY = 0;
const MOTION_WING = 1;
const MOTION_TAIL = 2;
const MOTION_HEAD = 3;

const SLOT_PRIMARY = 0;
const SLOT_SECONDARY = 1;

interface Tag {
  motion: number;
  side: number;
  slot: number;
  pivot: readonly [number, number, number];
}

class Accumulator {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly part: number[] = [];
  private readonly pivot: number[] = [];
  private readonly index: number[] = [];
  private vertices = 0;
  triangles = 0;

  add(source: THREE.BufferGeometry, matrix: THREE.Matrix4, tag: Tag): void {
    const geometry = source.clone().applyMatrix4(matrix);
    const positions = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');
    const indices = geometry.getIndex();
    for (let i = 0; i < positions.count; i += 1) {
      this.position.push(positions.getX(i), positions.getY(i), positions.getZ(i));
      this.normal.push(normals.getX(i), normals.getY(i), normals.getZ(i));
      this.part.push(tag.motion, tag.side, tag.slot, 0);
      this.pivot.push(tag.pivot[0], tag.pivot[1], tag.pivot[2]);
    }
    if (indices) {
      for (let i = 0; i < indices.count; i += 1) this.index.push(this.vertices + indices.getX(i));
      this.triangles += indices.count / 3;
    } else {
      for (let i = 0; i < positions.count; i += 1) this.index.push(this.vertices + i);
      this.triangles += positions.count / 3;
    }
    this.vertices += positions.count;
    geometry.dispose();
  }

  build(name: string): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.name = name;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 4));
    geometry.setAttribute('aPivot', new THREE.Float32BufferAttribute(this.pivot, 3));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    return geometry;
  }
}

const scratchMatrix = new THREE.Matrix4();
const scratchQuaternion = new THREE.Quaternion();
const scratchPosition = new THREE.Vector3();
const scratchScale = new THREE.Vector3();
const scratchEuler = new THREE.Euler();

/**
 * `rz` is applied AFTER `rx` (Euler order 'ZYX'), which is what makes a wing quad
 * usable: `rx = -PI/2` lays the plane flat in XZ, then `rz` lifts its outboard tip
 * into a dihedral. With the default 'XYZ' order the roll would happen while the
 * quad was still upright and do nothing useful.
 */
function place(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rx = 0,
  rz = 0,
): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.setFromEuler(scratchEuler.set(rx, 0, rz, 'ZYX')),
    scratchScale.set(sx, sy, sz),
  );
}

interface Shape {
  readonly geometry: THREE.BufferGeometry;
  readonly triangles: number;
}

/** Sparrow-ish: 0.30 gu body, 0.62 gu span. 26 triangles. */
function buildBird(): Shape {
  const acc = new Accumulator();
  const body = new THREE.SphereGeometry(0.5, 5, 3);
  const quad = new THREE.PlaneGeometry(1, 1);

  acc.add(body, place(0, 0, 0, 0.15, 0.14, 0.32), {
    motion: MOTION_BODY,
    side: 0,
    slot: SLOT_PRIMARY,
    pivot: [0, 0, 0],
  });
  for (const side of [-1, 1] as const) {
    // Flat in the XZ plane, hinged at the shoulder so the flap is a pure rotation.
    acc.add(quad, place(side * 0.17, 0.02, 0.015, 0.3, 0.18, 1, -Math.PI / 2), {
      motion: MOTION_WING,
      side,
      slot: SLOT_SECONDARY,
      pivot: [side * 0.02, 0.02, 0.015],
    });
  }
  acc.add(quad, place(0, 0.012, 0.22, 0.13, 0.16, 1, -Math.PI / 2), {
    motion: MOTION_TAIL,
    side: 0,
    slot: SLOT_SECONDARY,
    pivot: [0, 0.012, 0.14],
  });

  body.dispose();
  quad.dispose();
  return { geometry: acc.build('critter-bird'), triangles: acc.triangles };
}

/**
 * Two wing pairs in a shallow V. 8 triangles, 0.22 gu across before the instance
 * scale.
 *
 * The V is not decoration. The first build laid all four quads flat in XZ with the
 * dihedral left entirely to the flap animation, so a butterfly caught near the
 * bottom of its wing beat was a horizontal plate seen from a camera pitched 17 deg
 * down — foreshortened to ~29% of its area and gone. `REST_DIHEDRAL` guarantees a
 * visible wing face at every point in the beat.
 */
const REST_DIHEDRAL = 0.55;

function buildButterfly(): Shape {
  const acc = new Accumulator();
  const quad = new THREE.PlaneGeometry(1, 1);
  for (const side of [-1, 1] as const) {
    acc.add(
      quad,
      place(side * 0.055, 0.012, -0.018, 0.1, 0.085, 1, -Math.PI / 2, side * REST_DIHEDRAL),
      { motion: MOTION_WING, side, slot: SLOT_PRIMARY, pivot: [0, 0, 0] },
    );
    acc.add(
      quad,
      place(side * 0.045, 0.008, 0.035, 0.08, 0.065, 1, -Math.PI / 2, side * REST_DIHEDRAL),
      { motion: MOTION_WING, side, slot: SLOT_SECONDARY, pivot: [0, 0, 0] },
    );
  }
  quad.dispose();
  return { geometry: acc.build('critter-butterfly'), triangles: acc.triangles };
}

/** Rabbit-shaped by default; ears and tail carry the species read. 48 triangles. */
function buildGroundCritter(): Shape {
  const acc = new Accumulator();
  const body = new THREE.SphereGeometry(0.5, 5, 3);
  const head = new THREE.SphereGeometry(0.5, 4, 3);
  const tail = new THREE.SphereGeometry(0.5, 4, 2);
  const quad = new THREE.PlaneGeometry(1, 1);

  acc.add(body, place(0, 0.2, 0.02, 0.3, 0.28, 0.42), {
    motion: MOTION_BODY,
    side: 0,
    slot: SLOT_PRIMARY,
    pivot: [0, 0.2, 0.02],
  });
  acc.add(head, place(0, 0.33, -0.22, 0.24, 0.23, 0.24), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_PRIMARY,
    pivot: [0, 0.33, -0.22],
  });
  for (const side of [-1, 1] as const) {
    acc.add(quad, place(side * 0.065, 0.5, -0.21, 0.08, 0.2, 1), {
      motion: MOTION_HEAD,
      side,
      slot: SLOT_SECONDARY,
      pivot: [side * 0.065, 0.33, -0.21],
    });
  }
  acc.add(tail, place(0, 0.22, 0.24, 0.14, 0.14, 0.12), {
    motion: MOTION_TAIL,
    side: 0,
    slot: SLOT_SECONDARY,
    pivot: [0, 0.22, 0.2],
  });

  for (const geometry of [body, head, tail, quad]) geometry.dispose();
  return { geometry: acc.build('critter-ground'), triangles: acc.triangles };
}

// ---------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------

interface Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh | null;
  readonly anim: THREE.InstancedBufferAttribute;
  readonly colors: THREE.InstancedBufferAttribute;
  readonly capacity: number;
  readonly trianglesPerInstance: number;
  count: number;
}

function createBatch(
  shape: Shape,
  capacity: number,
  material: THREE.MeshToonMaterial,
  outlineMaterial: THREE.MeshBasicMaterial | null,
  label: string,
): Batch {
  const geometry = shape.geometry;
  const anim = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  anim.setUsage(THREE.DynamicDrawUsage);
  colors.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAnim', anim);
  geometry.setAttribute('aColorPack', colors);

  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = label;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Wildlife is small, fast and everywhere; a shadow map slot per butterfly is
  // the worst trade in the budget.
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  let outline: THREE.InstancedMesh | null = null;
  if (outlineMaterial) {
    outline = new THREE.InstancedMesh(geometry, outlineMaterial, capacity);
    outline.name = `${label}-outline`;
    outline.count = 0;
    outline.frustumCulled = false;
    outline.matrixAutoUpdate = false;
    outline.updateMatrix();
    outline.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    outline.renderOrder = -1;
  }

  return {
    mesh,
    outline,
    anim,
    colors,
    capacity,
    trianglesPerInstance: shape.triangles,
    count: 0,
  };
}

function commit(batch: Batch, count: number): void {
  batch.count = count;
  batch.mesh.count = count;
  batch.mesh.visible = count > 0;
  batch.mesh.instanceMatrix.needsUpdate = true;
  batch.anim.needsUpdate = true;
  batch.colors.needsUpdate = true;
  if (batch.outline) {
    batch.outline.count = count;
    batch.outline.visible = count > 0;
    (batch.outline.instanceMatrix.array as Float32Array).set(
      (batch.mesh.instanceMatrix.array as Float32Array).subarray(0, count * 16),
    );
    batch.outline.instanceMatrix.needsUpdate = true;
  }
}

function packColor(hex: string): number {
  const value = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = Number.parseInt(value, 16);
  return ((n >> 16) & 255) * 65536 + ((n >> 8) & 255) * 256 + (n & 255);
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------

export interface CritterDiagnostics {
  readonly alive: number;
  readonly birds: number;
  readonly perched: number;
  readonly butterflies: number;
  readonly ground: number;
  readonly flocks: number;
  readonly drawCalls: number;
  readonly triangles: number;
  /**
   * Worst number of ground critters and butterflies ever caught standing inside a
   * building footprint, in the life of this system. **Must be 0.**
   *
   * A high-water mark, not a live count, and deliberately so: anything found
   * indoors is respawned in the same frame it is found, so a live count would
   * read 0 one frame after a leak and the regression test would only catch the
   * fault if it happened to sample the single bad frame.
   *
   * Birds are not counted. `insideBuilding` is a 2D query and a bird cruising at
   * 8 gu over a 6 gu shop is outdoors by every meaning that matters, so including
   * them would make the invariant unsatisfiable rather than strict. Perched birds
   * are covered instead at the source — perches come from `findGrassPoint`, which
   * is gated.
   */
  readonly indoors: number;
  /** Spawn candidates rejected for landing under a building, cumulative. */
  readonly spawnsBlocked: number;
  /** Wander targets and walk steps refused at a wall, cumulative. */
  readonly wanderBlocked: number;
}

export interface CritterSystem extends GameSystem<CritterDiagnostics> {
  readonly group: THREE.Group;
  readonly perches: PerchRegistry;
  /** Startle everything inside `radius`: birds take off, critters bolt. */
  scare(x: number, y: number, z: number, radius: number): void;
}

export interface CritterSystemOptions {
  readonly scene: THREE.Object3D;
  readonly rng?: Rng;
  readonly seed?: number;
  readonly ground?: (x: number, z: number) => number;
  readonly palette?: PaletteBook;
  readonly mobile?: boolean;
}

const scratchInstance = new THREE.Matrix4();
const scratchWeights: GroundWeights = { grass: 0, soil: 0, asphalt: 0, concrete: 0 };
const pathPoint: [number, number, number] = [0, 0, 0];
const pathAhead: [number, number, number] = [0, 0, 0];
const perchScratch: PerchHandle[] = [];
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export function createCritterSystem(options: CritterSystemOptions): CritterSystem {
  const mobile = options.mobile ?? false;
  const ground = options.ground ?? heightAt;
  const palette = options.palette ?? createPaletteBook();
  const seed = options.seed ?? 1337;

  const birdCap = mobile ? Math.floor(MAX_BIRDS / 2) : MAX_BIRDS;
  const butterflyCap = mobile ? Math.floor(MAX_BUTTERFLIES / 2) : MAX_BUTTERFLIES;
  const groundCap = mobile ? Math.floor(MAX_GROUND_CRITTERS / 2) : MAX_GROUND_CRITTERS;

  const spawnRng = options.rng ?? createSeededRandom((seed + CRITTER_STREAM_OFFSET) >>> 0);
  const flockRng = createSeededRandom((seed + BIRD_STREAM_OFFSET) >>> 0);

  const group = new THREE.Group();
  group.name = 'critters';
  group.matrixAutoUpdate = false;
  group.updateMatrix();

  const ramp = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
  ramp.minFilter = THREE.NearestFilter;
  ramp.magFilter = THREE.NearestFilter;
  ramp.generateMipmaps = false;
  ramp.needsUpdate = true;

  const makeBody = (): THREE.MeshToonMaterial => {
    const material = new THREE.MeshToonMaterial({
      color: 0xffffff,
      gradientMap: ramp,
      side: THREE.DoubleSide,
      fog: true,
    });
    patchBody(material, createUniforms(false, 1.8));
    return material;
  };
  const makeOutline = (widthPx: number): THREE.MeshBasicMaterial => {
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(ESPRESSO),
      side: THREE.BackSide,
      fog: true,
    });
    patchOutline(material, createUniforms(true, widthPx));
    return material;
  };

  const birdShape = buildBird();
  const butterflyShape = buildButterfly();
  const groundShape = buildGroundCritter();

  // Widths scaled down from their old 1.6 / 1.9 by the same factor as
  // DEFAULT_OUTLINE_WIDTH_PX (OutlineMaterial.ts), so critters keep the ratio
  // they had to the world line while both now match Bubu and Dudu's own ink.
  const birdBatch = createBatch(birdShape, birdCap, makeBody(), mobile ? null : makeOutline(0.6), 'birds');
  const butterflyBatch = createBatch(butterflyShape, butterflyCap, makeBody(), null, 'butterflies');
  const groundBatch = createBatch(
    groundShape,
    groundCap,
    makeBody(),
    mobile ? null : makeOutline(0.7),
    'ground-critters',
  );

  for (const batch of [birdBatch, butterflyBatch, groundBatch]) {
    group.add(batch.mesh);
    if (batch.outline) group.add(batch.outline);
  }
  options.scene.add(group);

  const perches = new PerchRegistry();
  const birds: Bird[] = [];
  const butterflies: Critter[] = [];
  const groundCritters: Critter[] = [];
  const flocks: Flock[] = [];

  for (let i = 0; i < birdCap; i += 1) birds.push(new Bird());
  for (let i = 0; i < butterflyCap; i += 1) butterflies.push(new Critter());
  for (let i = 0; i < groundCap; i += 1) groundCritters.push(new Critter());

  // ART_BIBLE §6: wildlife draws from the town swatches. Verified against the
  // reserved hero palettes on the way in rather than assumed safe.
  const BIRD_COLORS: readonly (readonly [string, string])[] = [
    ['#e8eef5', '#8fcbf0'],
    ['#8fcbf0', '#4a5a6a'],
    ['#c6b6f0', '#8b7fb8'],
    ['#ffd866', '#f2a03c'],
    ['#f1738c', '#b84d64'],
  ];

  const safeColor = (hex: string): string => (isReservedColor(hex, palette) ? SAFE_WILDLIFE : hex);

  // ART_BIBLE §10.3: "6-10 looping flocks". The first pass shipped 4 and measured
  // zero birds on screen at either vantage, so the count was not the problem —
  // see `spawnFlocks` for the framing arithmetic that was.
  const flockCount = mobile ? 3 : 6;
  let boidsCount = 0;
  let lastAnchorX = Number.NaN;
  let lastAnchorZ = Number.NaN;

  let spawnsBlocked = 0;
  let wanderBlocked = 0;
  let indoorsPeak = 0;

  let diagnostics: CritterDiagnostics = {
    alive: 0,
    birds: 0,
    perched: 0,
    butterflies: 0,
    ground: 0,
    flocks: 0,
    drawCalls: 0,
    triangles: 0,
    indoors: 0,
    spawnsBlocked: 0,
    wanderBlocked: 0,
  };

  // -------------------------------------------------------------------------
  // Spawning
  // -------------------------------------------------------------------------

  /**
   * Grass, gentle, outdoors, and not under a road. Rejection sampling, 12 tries
   * then give up.
   *
   * The splat mask does not stop at a wall — the ground under the town hall is
   * still painted grass, because the paint was laid before anything was built on
   * it. So "grass" alone put butterflies in the lobby and rabbits behind the
   * bakery counter, exactly the way it once grew blades through the floorboards.
   * `insideBuilding` is the same footprint registry the grass and scatter layers
   * were given for that bug, and it is the whole reason this gate can be one line:
   * a rabbit and a blade of grass now agree on where the walls are.
   *
   * It gates bird perches too, because they come through here as well — a sparrow
   * standing on a shop's floorboards is the same fault as a rabbit on them.
   */
  function findGrassPoint(
    centerX: number,
    centerZ: number,
    inner: number,
    outer: number,
    rng: Rng,
    out: [number, number],
  ): boolean {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = inner + rng() * (outer - inner);
      const x = centerX + Math.cos(angle) * radius;
      const z = centerZ + Math.sin(angle) * radius;
      groundWeightsAt(x, z, scratchWeights);
      if (scratchWeights.grass < 0.62) continue;
      if (slopeAt(x, z) > 0.42) continue;
      if (insideBuilding(x, z)) {
        spawnsBlocked += 1;
        continue;
      }
      out[0] = x;
      out[1] = z;
      return true;
    }
    return false;
  }

  /**
   * Where a critter is allowed to want to go.
   *
   * Gating the spawn point is not enough on its own: a rabbit ranges 12 m from
   * home and a butterfly 5.5, which is further than the pavement is wide. Both
   * would walk in through the wall from a perfectly legal spot on the verge.
   *
   * A refused target folds back to `home`, which was chosen outdoors and is
   * therefore always a legal retreat. The animal walks back, and next time it
   * picks a target its phase has advanced, so it tries a different angle rather
   * than grinding against the same wall.
   */
  function wanderTo(critter: Critter, x: number, z: number): void {
    if (insideBuilding(x, z)) {
      wanderBlocked += 1;
      critter.targetX = critter.homeX;
      critter.targetZ = critter.homeZ;
      return;
    }
    critter.targetX = x;
    critter.targetZ = z;
  }

  /**
   * Commit a step, or refuse it and turn the animal round.
   *
   * The straight line between two outdoor points can still clip a building's
   * corner, so the target gate is the polite half of the rule and this is the
   * hard half: the only place a critter's XZ is written during a walk, and it
   * cannot write a position inside a footprint.
   */
  function stepTo(critter: Critter, x: number, z: number): void {
    if (insideBuilding(x, z)) {
      wanderBlocked += 1;
      critter.targetX = critter.homeX;
      critter.targetZ = critter.homeZ;
      return;
    }
    critter.x = x;
    critter.z = z;
  }

  /**
   * Why the altitude band is low and the ring is wide.
   *
   * The gameplay camera is a 52 deg vertical FOV pitched ~17 deg down, so the sky
   * occupies only the top ~9.3 deg of the frame. A flock is on screen only while
   * `altitude / distance < tan(9.3 deg) = 0.164`. The first pass flew at 11-23 gu
   * over a 24-70 gu ring — ratios of 0.16 to 0.96, i.e. almost every flock sat
   * above the top edge of the frame. Measured result: 48 birds alive, 0 on screen,
   * at both the city and meadow vantages.
   *
   * 5-12 gu over a 34-86 gu ring gives 0.06-0.35, so most flocks land inside the
   * sky band, and the wider ring is what buys the low ratio without birds flying
   * at head height.
   */
  function spawnFlocks(centerX: number, centerZ: number): void {
    flocks.length = 0;
    for (let i = 0; i < flockCount; i += 1) {
      const angle = flockRng() * Math.PI * 2;
      const distance = 34 + flockRng() * 52;
      const anchorX = centerX + Math.cos(angle) * distance;
      const anchorZ = centerZ + Math.sin(angle) * distance;
      const altitude = ground(anchorX, anchorZ) + 5 + flockRng() * 7;
      flocks.push(
        createSplineFlock(i, flockRng, anchorX, altitude, anchorZ, 14 + flockRng() * 16),
      );
    }
    // The one live flock, kept near the player where the extra motion is visible.
    flocks.push(
      createBoidsFlock(flocks.length, centerX, ground(centerX, centerZ) + 15, centerZ, BOIDS_RADIUS),
    );

    // A handful of ground perches, so "birds perched" (§9 row 11) is satisfied
    // without waiting on a prop registry that has not landed.
    perches.clear();
    const point: [number, number] = [0, 0];
    for (let i = 0; i < 10; i += 1) {
      if (!findGrassPoint(centerX, centerZ, 10, 46, flockRng, point)) continue;
      perches.add(point[0], ground(point[0], point[1]) + 0.09, point[1]);
    }

    // Deal birds across the flocks: the boids flock takes its cap first, the rest
    // spread evenly.
    const boidsFlock = flocks[flocks.length - 1];
    boidsCount = Math.min(MAX_BOIDS, Math.floor(birds.length * 0.32));
    for (let i = 0; i < birds.length; i += 1) {
      const bird = birds[i];
      bird.alive = true;
      bird.perch = null;
      bird.state = 'cruise';
      bird.timer = 0;
      const colors = BIRD_COLORS[i % BIRD_COLORS.length];
      bird.colorPrimary = safeColor(colors[0]);
      bird.colorSecondary = safeColor(colors[1]);
      // A 0.30 gu sparrow at the 60 gu cruise radius is 3.6 px — below the
      // threshold where a silhouette is a silhouette at all. 1.7-2.7 lands the
      // body at 0.51-0.81 gu (a gull, not a sparrow), which is 7-11 px at cruise
      // and still correctly small next to a 1.37 gu hero when one perches.
      bird.scale = 1.7 + flockRng();
      bird.wingPhase = flockRng() * Math.PI * 2;
      bird.perchCooldown = 4 + flockRng() * 22;

      if (i < boidsCount) {
        bird.flockId = boidsFlock.id;
        const angle = flockRng() * Math.PI * 2;
        const radius = flockRng() * 12;
        bird.x = boidsFlock.anchorX + Math.cos(angle) * radius;
        bird.z = boidsFlock.anchorZ + Math.sin(angle) * radius;
        bird.y = boidsFlock.anchorY + (flockRng() * 2 - 1) * 3;
        bird.velocityX = (flockRng() * 2 - 1) * BIRD_CRUISE_SPEED;
        bird.velocityZ = (flockRng() * 2 - 1) * BIRD_CRUISE_SPEED;
        bird.velocityY = 0;
      } else {
        const flock = flocks[(i - boidsCount) % Math.max(1, flocks.length - 1)];
        bird.flockId = flock.id;
        bird.splineT = flockRng();
        bird.offsetX = (flockRng() * 2 - 1) * 3.2;
        bird.offsetY = (flockRng() * 2 - 1) * 1.8;
        bird.offsetZ = (flockRng() * 2 - 1) * 3.2;
        sampleFlockPath(flock, bird.splineT, pathPoint);
        bird.x = pathPoint[0] + bird.offsetX;
        bird.y = pathPoint[1] + bird.offsetY;
        bird.z = pathPoint[2] + bird.offsetZ;
      }
    }
  }

  /**
   * How much of the §7.4 critter cap this spot is allowed to fill.
   *
   * Ground critters and butterflies are grass-only placements, so the cap behaves
   * very differently either side of the city line. Out in the meadow every
   * placement attempt succeeds and the full cap lands inside 30 gu — eighteen
   * rabbits and forty butterflies, which reads as an infestation rather than
   * countryside. In town most attempts hit pavement, so a verge or a park ends up
   * with a handful, which is exactly right and was never the complaint.
   *
   * So the cap is scaled DOWN with grass coverage rather than cut globally: rural
   * thins out, the few animals in town keep their numbers. Birds are untouched —
   * they fly over both and are budgeted separately (`spawnFlocks`).
   *
   * Probes are fixed angles, not `spawnRng` draws, so this cannot drift a
   * `--freeze` capture.
   */
  function ruralScale(centerX: number, centerZ: number): number {
    let grassy = 0;
    for (let i = 0; i < RURAL_PROBE_COUNT; i += 1) {
      const angle = (i / RURAL_PROBE_COUNT) * Math.PI * 2;
      const radius = SPAWN_INNER + ((i % 3) / 2) * (SPAWN_OUTER - SPAWN_INNER);
      groundWeightsAt(centerX + Math.cos(angle) * radius, centerZ + Math.sin(angle) * radius, scratchWeights);
      if (scratchWeights.grass >= 0.62) grassy += 1;
    }
    return 1 - (grassy / RURAL_PROBE_COUNT) * (1 - RURAL_DENSITY_FLOOR);
  }

  function spawnCritter(critter: Critter, profile: CritterProfile, centerX: number, centerZ: number): void {
    const point: [number, number] = [0, 0];
    // Butterflies keep their own tighter band: they are the smallest thing in the
    // world and only read inside ~15 gu.
    const inner = profile.airborne ? 3 : SPAWN_INNER;
    const outer = profile.airborne ? 15 : SPAWN_OUTER;
    if (!findGrassPoint(centerX, centerZ, inner, outer, spawnRng, point)) {
      critter.alive = false;
      return;
    }
    critter.kind = profile.kind;
    critter.x = point[0];
    critter.z = point[1];
    critter.groundY = ground(critter.x, critter.z);
    critter.y = critter.groundY + (profile.airborne ? 0.8 + spawnRng() * 1.4 : 0);
    critter.homeX = critter.x;
    critter.homeZ = critter.z;
    critter.targetX = critter.x;
    critter.targetZ = critter.z;
    critter.heading = spawnRng() * Math.PI * 2;
    critter.phase = spawnRng() * Math.PI * 2;
    critter.bobPhase = spawnRng() * Math.PI * 2;
    critter.bobHeight = 0;
    critter.scale = profile.scale * (0.88 + spawnRng() * 0.24);
    critter.colorPrimary = safeColor(profile.bodyColor);
    critter.colorSecondary = safeColor(profile.accentColor);
    critter.state = profile.airborne ? 'flutter' : 'graze';
    critter.timer = 1 + spawnRng() * 4;
    critter.speed = 0;
    critter.alive = true;
  }

  function spawnAll(centerX: number, centerZ: number): void {
    spawnFlocks(centerX, centerZ);

    const rural = ruralScale(centerX, centerZ);
    // Floors keep the countryside inhabited rather than sterile: a meadow should
    // read as "a few animals live here", not "the animals left".
    const butterflyLimit = Math.max(6, Math.round(butterflies.length * rural));
    const groundLimit = Math.max(3, Math.round(groundCritters.length * rural));

    for (let i = 0; i < butterflies.length; i += 1) {
      if (i < butterflyLimit) spawnCritter(butterflies[i], CRITTER_PROFILES.butterfly, centerX, centerZ);
      else butterflies[i].alive = false;
    }
    for (let i = 0; i < groundCritters.length; i += 1) {
      if (i >= groundLimit) {
        groundCritters[i].alive = false;
        continue;
      }
      const kind = GROUND_KINDS[Math.floor(spawnRng() * GROUND_KINDS.length) % GROUND_KINDS.length];
      spawnCritter(groundCritters[i], CRITTER_PROFILES[kind], centerX, centerZ);
    }
    lastAnchorX = centerX;
    lastAnchorZ = centerZ;
  }

  // -------------------------------------------------------------------------
  // Simulation
  // -------------------------------------------------------------------------

  function updateSplineBird(bird: Bird, flock: Flock, delta: number): void {
    bird.splineT = (bird.splineT + delta / flock.period) % 1;
    sampleFlockPath(flock, bird.splineT, pathPoint);
    sampleFlockPath(flock, bird.splineT + 0.01, pathAhead);
    const targetX = pathPoint[0] + bird.offsetX;
    const targetY = pathPoint[1] + bird.offsetY;
    const targetZ = pathPoint[2] + bird.offsetZ;
    // Chase the loop rather than snapping to it, so take-off and landing blend in
    // and out of the circuit without a visible teleport.
    const blend = Math.min(1, delta * 2.6);
    bird.velocityX = (targetX - bird.x) / Math.max(delta, 1e-3);
    bird.velocityZ = (targetZ - bird.z) / Math.max(delta, 1e-3);
    bird.x += (targetX - bird.x) * blend;
    bird.y += (targetY - bird.y) * blend;
    bird.z += (targetZ - bird.z) * blend;

    const dx = pathAhead[0] - pathPoint[0];
    const dz = pathAhead[2] - pathPoint[2];
    const desired = Math.atan2(-dx, -dz);
    let difference = desired - bird.heading;
    while (difference > Math.PI) difference -= Math.PI * 2;
    while (difference < -Math.PI) difference += Math.PI * 2;
    bird.heading += difference * Math.min(1, delta * 4);
    // Bank into the turn. A circling bird that stays level reads as a paper plane.
    bird.roll += (THREE.MathUtils.clamp(difference * 5, -0.7, 0.7) - bird.roll) * Math.min(1, delta * 3);
    bird.flap += (0.55 - bird.flap) * Math.min(1, delta * 2);
  }

  function updateBoids(active: Bird[], flock: Flock, delta: number): void {
    // Fixed index order, fixed radii, no randomness: not analytic like the spline
    // flocks, but at least reproducible for a given start state.
    const neighbourRadius = 6;
    const separationRadius = 2.2;
    for (let i = 0; i < active.length; i += 1) {
      const bird = active[i];
      let alignX = 0;
      let alignZ = 0;
      let cohesionX = 0;
      let cohesionZ = 0;
      let separationX = 0;
      let separationZ = 0;
      let neighbours = 0;
      for (let j = 0; j < active.length; j += 1) {
        if (i === j) continue;
        const other = active[j];
        const dx = other.x - bird.x;
        const dz = other.z - bird.z;
        const distanceSq = dx * dx + dz * dz;
        if (distanceSq > neighbourRadius * neighbourRadius || distanceSq < 1e-6) continue;
        neighbours += 1;
        alignX += other.velocityX;
        alignZ += other.velocityZ;
        cohesionX += other.x;
        cohesionZ += other.z;
        if (distanceSq < separationRadius * separationRadius) {
          const distance = Math.sqrt(distanceSq);
          separationX -= (dx / distance) * (separationRadius - distance);
          separationZ -= (dz / distance) * (separationRadius - distance);
        }
      }
      let accelX = 0;
      let accelZ = 0;
      if (neighbours > 0) {
        accelX += (alignX / neighbours - bird.velocityX) * 0.55;
        accelZ += (alignZ / neighbours - bird.velocityZ) * 0.55;
        accelX += (cohesionX / neighbours - bird.x) * 0.22;
        accelZ += (cohesionZ / neighbours - bird.z) * 0.22;
      }
      accelX += separationX * 2.4;
      accelZ += separationZ * 2.4;
      // Tether: without it the flock drifts off the map inside a minute.
      const tetherX = flock.anchorX - bird.x;
      const tetherZ = flock.anchorZ - bird.z;
      const tetherDistance = Math.hypot(tetherX, tetherZ);
      if (tetherDistance > flock.radius) {
        accelX += (tetherX / tetherDistance) * (tetherDistance - flock.radius) * 0.6;
        accelZ += (tetherZ / tetherDistance) * (tetherDistance - flock.radius) * 0.6;
      }

      bird.velocityX += accelX * delta;
      bird.velocityZ += accelZ * delta;
      const speed = Math.hypot(bird.velocityX, bird.velocityZ);
      if (speed > 1e-4) {
        const clamped = THREE.MathUtils.clamp(speed, 3.5, BIRD_CRUISE_SPEED * 1.35);
        bird.velocityX = (bird.velocityX / speed) * clamped;
        bird.velocityZ = (bird.velocityZ / speed) * clamped;
      }
      bird.x += bird.velocityX * delta;
      bird.z += bird.velocityZ * delta;
      const targetY = flock.anchorY + Math.sin(bird.wingPhase * 0.11) * 1.6;
      bird.y += (targetY - bird.y) * Math.min(1, delta * 1.4);

      const desired = Math.atan2(-bird.velocityX, -bird.velocityZ);
      let difference = desired - bird.heading;
      while (difference > Math.PI) difference -= Math.PI * 2;
      while (difference < -Math.PI) difference += Math.PI * 2;
      bird.heading += difference * Math.min(1, delta * 5);
      bird.roll += (THREE.MathUtils.clamp(difference * 4, -0.6, 0.6) - bird.roll) * Math.min(1, delta * 4);
      bird.flap += (0.85 - bird.flap) * Math.min(1, delta * 2);
    }
  }

  const boidsActive: Bird[] = [];

  function updateBirds(delta: number): void {
    boidsActive.length = 0;
    const boidsFlock = flocks[flocks.length - 1];

    for (let i = 0; i < birds.length; i += 1) {
      const bird = birds[i];
      if (!bird.alive) continue;
      const flock = flocks[bird.flockId] ?? boidsFlock;

      switch (bird.state) {
        case 'perched': {
          bird.timer -= delta;
          bird.flap += (0.04 - bird.flap) * Math.min(1, delta * 4);
          // Perched birds hop and fidget; a statue on a lawn reads as a prop.
          bird.wingPhase += delta * 1.6;
          if (bird.timer <= 0) {
            bird.state = 'ascend';
            bird.timer = 2.2;
            if (bird.perch) perches.release(bird.perch);
            bird.perch = null;
            bird.perchCooldown = 12 + ((i * 7) % 17);
          }
          break;
        }
        case 'descend': {
          bird.timer -= delta;
          const perch = bird.perch;
          if (!perch) {
            bird.state = 'cruise';
            break;
          }
          const blend = Math.min(1, delta * 1.9);
          bird.x += (perch.x - bird.x) * blend;
          bird.y += (perch.y - bird.y) * blend;
          bird.z += (perch.z - bird.z) * blend;
          bird.flap += (0.95 - bird.flap) * Math.min(1, delta * 3);
          if (bird.timer <= 0 || Math.hypot(perch.x - bird.x, perch.z - bird.z) < 0.25) {
            bird.x = perch.x;
            bird.y = perch.y;
            bird.z = perch.z;
            bird.state = 'perched';
            bird.timer = 7 + ((i * 13) % 11);
            bird.roll = 0;
          }
          break;
        }
        case 'ascend': {
          bird.timer -= delta;
          bird.flap += (1.15 - bird.flap) * Math.min(1, delta * 5);
          bird.y += 5.5 * delta;
          if (bird.timer <= 0) bird.state = 'cruise';
          break;
        }
        default: {
          if (flock.kind === 'boids') boidsActive.push(bird);
          else updateSplineBird(bird, flock, delta);
          bird.perchCooldown -= delta;
          if (bird.perchCooldown <= 0 && perches.count > 0 && flock.kind !== 'boids') {
            perchScratch.length = 0;
            const found = perches.query(bird.x, bird.z, 45, perchScratch);
            if (found > 0) {
              const perch = perchScratch[i % found];
              if (perches.claim(perch)) {
                bird.perch = perch;
                bird.state = 'descend';
                bird.timer = 3.2;
              }
            }
            bird.perchCooldown = 9 + ((i * 5) % 13);
          }
          break;
        }
      }

      // Wing beat scales with effort. Integrated, never `elapsed * frequency`.
      bird.wingPhase += delta * (7.5 + bird.flap * 5.5);
      if (bird.y < ground(bird.x, bird.z) + 0.08) bird.y = ground(bird.x, bird.z) + 0.08;
    }

    if (boidsActive.length > 0) updateBoids(boidsActive, boidsFlock, delta);
  }

  function updateCritter(critter: Critter, profile: CritterProfile, delta: number, rngIndex: number): void {
    if (!critter.alive) return;
    critter.timer -= delta;

    if (profile.airborne) {
      // Butterflies: a slow drift toward a wander point plus a fast bob. No
      // pathing, no collision — a butterfly clipping a fence is not a bug worth
      // 40 raycasts a frame.
      if (critter.timer <= 0) {
        const angle = ((rngIndex * 2.399963) + critter.phase) % (Math.PI * 2);
        wanderTo(
          critter,
          critter.homeX + Math.cos(angle) * (1.5 + (rngIndex % 5)),
          critter.homeZ + Math.sin(angle) * (1.5 + (rngIndex % 7) * 0.6),
        );
        critter.timer = 2 + (rngIndex % 4);
        critter.phase += 1.1;
      }
      const dx = critter.targetX - critter.x;
      const dz = critter.targetZ - critter.z;
      const distance = Math.hypot(dx, dz);
      const speed = critter.state === 'flee' ? profile.fleeSpeed : profile.speed;
      if (distance > 0.05) {
        stepTo(
          critter,
          critter.x + (dx / distance) * speed * delta,
          critter.z + (dz / distance) * speed * delta,
        );
        critter.heading = Math.atan2(-dx, -dz);
      }
      critter.bobPhase += delta * 6.5;
      critter.groundY = ground(critter.x, critter.z);
      critter.y = critter.groundY + 0.85 + Math.sin(critter.bobPhase) * 0.32;
      critter.bobHeight = 0;
      critter.speed = speed;
      return;
    }

    if (critter.state === 'flee') {
      const dx = critter.targetX - critter.x;
      const dz = critter.targetZ - critter.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 0.4 || critter.timer <= 0) {
        critter.state = 'graze';
        critter.timer = 2 + (rngIndex % 5);
      } else {
        stepTo(
          critter,
          critter.x + (dx / distance) * profile.fleeSpeed * delta,
          critter.z + (dz / distance) * profile.fleeSpeed * delta,
        );
        critter.heading = Math.atan2(-dx, -dz);
        critter.speed = profile.fleeSpeed;
      }
    } else if (critter.state === 'hop') {
      const dx = critter.targetX - critter.x;
      const dz = critter.targetZ - critter.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 0.25 || critter.timer <= 0) {
        critter.state = 'graze';
        critter.timer = 1.5 + (rngIndex % 4);
        critter.speed = 0;
      } else {
        stepTo(
          critter,
          critter.x + (dx / distance) * profile.speed * delta,
          critter.z + (dz / distance) * profile.speed * delta,
        );
        critter.heading = Math.atan2(-dx, -dz);
        critter.speed = profile.speed;
      }
    } else {
      critter.speed = 0;
      if (critter.timer <= 0) {
        const angle = (rngIndex * 2.399963 + critter.phase * 1.7) % (Math.PI * 2);
        const reach = 1.5 + (rngIndex % 6) * 0.8;
        wanderTo(
          critter,
          THREE.MathUtils.clamp(
            critter.homeX + Math.cos(angle) * reach,
            critter.homeX - profile.range,
            critter.homeX + profile.range,
          ),
          THREE.MathUtils.clamp(
            critter.homeZ + Math.sin(angle) * reach,
            critter.homeZ - profile.range,
            critter.homeZ + profile.range,
          ),
        );
        critter.state = 'hop';
        critter.timer = 2.5 + (rngIndex % 3);
        critter.phase += 0.9;
      }
    }

    critter.groundY = ground(critter.x, critter.z);
    if (critter.speed > 0.01 && profile.hop > 0) {
      // Hop arc: `|sin|` so every bounce leaves the ground rather than sinking.
      critter.bobPhase += delta * (5.2 + profile.speed);
      critter.bobHeight = Math.abs(Math.sin(critter.bobPhase)) * profile.hop;
    } else {
      critter.bobPhase += delta * 1.4;
      critter.bobHeight = Math.max(0, Math.sin(critter.bobPhase)) * 0.02;
    }
    critter.y = critter.groundY;
  }

  function profileFor(kind: string): CritterProfile {
    return (CRITTER_PROFILES as Record<string, CritterProfile>)[kind] ?? CRITTER_PROFILES.rabbit;
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  function writeBird(slot: number, bird: Bird): void {
    scratchEuler.set(0, bird.heading, bird.roll, 'YZX');
    scratchInstance.compose(
      scratchPosition.set(bird.x, bird.y, bird.z),
      scratchQuaternion.setFromEuler(scratchEuler),
      scratchScale.setScalar(bird.scale),
    );
    birdBatch.mesh.setMatrixAt(slot, scratchInstance);
    if (birdBatch.outline) birdBatch.outline.setMatrixAt(slot, scratchInstance);
    const anim = birdBatch.anim.array as Float32Array;
    anim[slot * 4] = bird.wingPhase;
    anim[slot * 4 + 1] = bird.flap;
    anim[slot * 4 + 2] = 0;
    anim[slot * 4 + 3] = 0;
    const colors = birdBatch.colors.array as Float32Array;
    colors[slot * 4] = packColor(bird.colorPrimary);
    colors[slot * 4 + 1] = packColor(bird.colorSecondary);
    colors[slot * 4 + 2] = 0;
    colors[slot * 4 + 3] = 0;
  }

  function writeCritter(batch: Batch, slot: number, critter: Critter, flapAmount: number): void {
    scratchInstance.compose(
      scratchPosition.set(critter.x, critter.y, critter.z),
      scratchQuaternion.setFromAxisAngle(UP_AXIS, critter.heading),
      scratchScale.setScalar(critter.scale),
    );
    batch.mesh.setMatrixAt(slot, scratchInstance);
    if (batch.outline) batch.outline.setMatrixAt(slot, scratchInstance);
    const anim = batch.anim.array as Float32Array;
    anim[slot * 4] = critter.bobPhase;
    anim[slot * 4 + 1] = flapAmount;
    anim[slot * 4 + 2] = critter.bobHeight;
    anim[slot * 4 + 3] = 0;
    const colors = batch.colors.array as Float32Array;
    colors[slot * 4] = packColor(critter.colorPrimary);
    colors[slot * 4 + 1] = packColor(critter.colorSecondary);
    colors[slot * 4 + 2] = 0;
    colors[slot * 4 + 3] = 0;
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  function update(ctx: NpcFrameContext): void {
    const centerX = ctx.playerX;
    const centerZ = ctx.playerZ;
    const delta = ctx.paused || ctx.reducedMotion ? 0 : ctx.delta;

    if (Number.isNaN(lastAnchorX) || Math.hypot(centerX - lastAnchorX, centerZ - lastAnchorZ) > 60) {
      spawnAll(centerX, centerZ);
    }

    if (delta > 0) {
      updateBirds(delta);
      for (let i = 0; i < butterflies.length; i += 1) {
        updateCritter(butterflies[i], CRITTER_PROFILES.butterfly, delta, i);
      }
      for (let i = 0; i < groundCritters.length; i += 1) {
        updateCritter(groundCritters[i], profileFor(groundCritters[i].kind), delta, i + 31);
      }
    }

    // Recycle anything that has wandered out of the band around the player — and,
    // ahead of that, anything found standing indoors.
    //
    // The gates above are meant to make this branch dead code, and it is measured
    // rather than trusted precisely because there is no way to prove a wander rule
    // covers every path an animal can take. Nothing is drawn between this sweep
    // and the batch write below, so a critter that does slip through is never
    // photographed inside a shop; it is respawned on grass in the frame it was
    // caught, and the fact that it happened at all survives in `indoorsPeak`.
    let indoors = 0;
    for (const critter of butterflies) {
      if (!critter.alive) continue;
      if (insideBuilding(critter.x, critter.z)) {
        indoors += 1;
        spawnCritter(critter, CRITTER_PROFILES.butterfly, centerX, centerZ);
      } else if (Math.hypot(critter.x - centerX, critter.z - centerZ) > DESPAWN_RADIUS) {
        spawnCritter(critter, CRITTER_PROFILES.butterfly, centerX, centerZ);
      }
    }
    for (const critter of groundCritters) {
      if (!critter.alive) continue;
      if (insideBuilding(critter.x, critter.z)) {
        indoors += 1;
        spawnCritter(critter, profileFor(critter.kind), centerX, centerZ);
      } else if (Math.hypot(critter.x - centerX, critter.z - centerZ) > DESPAWN_RADIUS) {
        spawnCritter(critter, profileFor(critter.kind), centerX, centerZ);
      }
    }
    indoorsPeak = Math.max(indoorsPeak, indoors);

    let birdCount = 0;
    let perchedCount = 0;
    for (const bird of birds) {
      if (!bird.alive || birdCount >= birdBatch.capacity) continue;
      if (bird.state === 'perched') perchedCount += 1;
      writeBird(birdCount, bird);
      birdCount += 1;
    }
    commit(birdBatch, birdCount);

    let butterflyCount = 0;
    for (const critter of butterflies) {
      if (!critter.alive || butterflyCount >= butterflyBatch.capacity) continue;
      writeCritter(butterflyBatch, butterflyCount, critter, 1.05);
      butterflyCount += 1;
    }
    commit(butterflyBatch, butterflyCount);

    let groundCount = 0;
    for (const critter of groundCritters) {
      if (!critter.alive || groundCount >= groundBatch.capacity) continue;
      writeCritter(groundBatch, groundCount, critter, 0.18);
      groundCount += 1;
    }
    commit(groundBatch, groundCount);

    const drawCalls =
      (birdCount > 0 ? 1 : 0) +
      (birdCount > 0 && birdBatch.outline ? 1 : 0) +
      (butterflyCount > 0 ? 1 : 0) +
      (groundCount > 0 ? 1 : 0) +
      (groundCount > 0 && groundBatch.outline ? 1 : 0);
    const triangles =
      birdCount * birdBatch.trianglesPerInstance * (birdBatch.outline ? 2 : 1) +
      butterflyCount * butterflyBatch.trianglesPerInstance +
      groundCount * groundBatch.trianglesPerInstance * (groundBatch.outline ? 2 : 1);

    diagnostics = {
      alive: birdCount + butterflyCount + groundCount,
      birds: birdCount,
      perched: perchedCount,
      butterflies: butterflyCount,
      ground: groundCount,
      flocks: flocks.length,
      drawCalls,
      triangles,
      indoors: indoorsPeak,
      spawnsBlocked,
      wanderBlocked,
    };
  }

  function scare(x: number, y: number, z: number, radius: number): void {
    const radiusSq = radius * radius;
    for (const bird of birds) {
      if (!bird.alive || bird.state !== 'perched') continue;
      // 3D for birds: something running past below a rooftop perch should not
      // empty the roof.
      if ((bird.x - x) ** 2 + (bird.y - y) ** 2 + (bird.z - z) ** 2 > radiusSq) continue;
      if (bird.perch) perches.release(bird.perch);
      bird.perch = null;
      bird.state = 'ascend';
      bird.timer = 2.4;
      bird.perchCooldown = 20;
    }
    for (const critter of groundCritters) {
      if (!critter.alive) continue;
      const dx = critter.x - x;
      const dz = critter.z - z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq > radiusSq || distanceSq < 1e-6) continue;
      const distance = Math.sqrt(distanceSq);
      const profile = profileFor(critter.kind);
      // Straight away from the scare — unless that is through a wall, in which
      // case `wanderTo` sends it home instead. A bolting animal is the one most
      // likely to run somewhere it should not be.
      wanderTo(
        critter,
        critter.x + (dx / distance) * profile.range,
        critter.z + (dz / distance) * profile.range,
      );
      critter.state = 'flee';
      critter.timer = 2.5;
    }
  }

  function dispose(): void {
    group.removeFromParent();
    for (const batch of [birdBatch, butterflyBatch, groundBatch]) {
      batch.mesh.geometry.dispose();
      (batch.mesh.material as THREE.Material).dispose();
      if (batch.outline) (batch.outline.material as THREE.Material).dispose();
      batch.mesh.dispose();
      batch.outline?.dispose();
    }
    ramp.dispose();
    birds.length = 0;
    butterflies.length = 0;
    groundCritters.length = 0;
    flocks.length = 0;
    perches.clear();
  }

  return {
    group,
    perches,
    scare,
    update,
    diagnostics: () => diagnostics,
    dispose,
  };
}
