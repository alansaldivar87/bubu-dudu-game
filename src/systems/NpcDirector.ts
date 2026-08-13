/**
 * The town's population: spawn, schedules, distance tiering, and the instanced
 * renderer that draws all of it in three draw calls.
 *
 * WORLD_STANDARDS §7.3 (NPC seam), §6.1/§6.2 (budget), §6.3 rule 6 + 7,
 * §1.5 (NPC capsule), §3 (pedestrian cadence). ART_BIBLE §9.1, §10.1, §4.4.
 *
 * ------------------------------------------------------------------------
 * Why one geometry instead of "8 archetypes x 2 LODs"
 * ------------------------------------------------------------------------
 * §6.3 rule 6 requires `InstancedMesh` per archetype per LOD with vertex-shader
 * animation, and budgets 14 draw calls for it. The rule exists because a
 * `ChibiRig` per NPC is ~40 draw calls each. This implementation goes further
 * than the rule asks: every silhouette difference the cast has — ear shape, ear
 * tilt, muzzle shape, tail, headwear, neckwear, apron, satchel, fur, accent,
 * blush, size — is a PER-INSTANCE VERTEX ATTRIBUTE, not a separate mesh. Parts a
 * given townsperson does not have collapse to their pivot in the vertex shader
 * and rasterize nothing.
 *
 * The whole population therefore costs:
 *
 *   1. LOD0 body   (MeshToonMaterial, 3-step ramp, unlit face decals)
 *   2. LOD0 outline (BackSide inverted hull, same geometry, Espresso) — desktop only
 *   3. LOD1 body   (coarse, no face, no accessories)
 *
 * = 3 draw calls against an allocation of 14, and ~18k triangles against 22k.
 *
 * ------------------------------------------------------------------------
 * Where they walk
 * ------------------------------------------------------------------------
 * `RoadNetwork.sidewalkGraph()` runs along the through-zone centre line, 7.70 gu
 * from a street centre line. The city building setback is 8.00 gu and the
 * concrete splat band spans 6.60-9.40 gu, so a townsperson on this graph is on
 * the sidewalk and outside every façade by construction. Crossings are the
 * graph's own crossing links, gated by `crosswalkPenalty` against the live signal
 * phase — they wait at the kerb and cross on the walk interval.
 */

import * as THREE from 'three';

import type { NpcAppearance, PaletteBook } from '../characters/NpcAppearance';
import { createPaletteBook } from '../characters/NpcAppearance';
import { archetypeKey } from '../characters/NpcAppearance';
import type { NpcSpec, NpcTier } from '../entities/Npc';
import { Npc, TIER_RADII, createNpcSpec } from '../entities/Npc';
import type { SidewalkNav } from './Steering';
import {
  AgentGrid,
  applySeparation,
  avoidPoint,
  createSidewalkNav,
  decelerate,
  faceVelocity,
  stepAlongPath,
} from './Steering';
import type { RoadNetwork } from '../world/RoadNetwork';
import { CITY, heightAt } from '../world/worldMap';
import { createSeededRandom } from '../utils/random';

// ---------------------------------------------------------------------------
// Local structural types
//
// TODO(H/L2): `Rng`, `FrameContext` and `GameSystem` move to `src/core/types.ts`.
// Declared locally for now, exactly as `RoadNetwork.ts` declares `Rng`/`Vec2`, so
// this system compiles against the tree as it stands. TypeScript is structural:
// H's versions unify with these without a call-site change.
// ---------------------------------------------------------------------------

export type Rng = () => number;

export interface NpcFrameContext {
  readonly delta: number;
  readonly elapsed: number;
  readonly camera: THREE.Camera;
  /** Player position, so the crowd can part around them. */
  readonly playerX: number;
  readonly playerZ: number;
  /** Freezes gait/breath phase for reproducible captures (CLAUDE.md `--freeze`). */
  readonly reducedMotion?: boolean;
  /** Screenshot pause: brains stop, the frame still renders. */
  readonly paused?: boolean;
  /** Local hour 0..24. Defaults to noon, the only preset baselines are shot in. */
  readonly hour?: number;
  readonly mobile?: boolean;
}

export interface GameSystem<TDiagnostics> {
  update(ctx: NpcFrameContext): void;
  diagnostics(): TDiagnostics;
  dispose(): void;
}

/** §7.3 anchor seam. Optional here — `C`/`P` have not landed a registry yet. */
export interface AnchorHandle {
  readonly id: number;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

export interface AnchorRegistry {
  query(kind: string, x: number, z: number, radius: number, out: AnchorHandle[]): number;
  claim(handle: AnchorHandle): boolean;
  release(handle: AnchorHandle): void;
}

export interface NpcDiagnostics {
  readonly simulated: number;
  readonly rendered: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly tierCounts: readonly [number, number, number, number];
  /** Silhouette histogram, keyed by `archetypeKey`. Diagnostic only. */
  readonly archetypes: number;
  /** Agents currently holding at a kerb for a signal (crossingWait > 0). */
  readonly waiting: number;
}

export interface NpcSystem extends GameSystem<NpcDiagnostics> {
  readonly group: THREE.Group;
  populate(rng: Rng, specs?: readonly NpcSpec[]): void;
  setRenderBudget(count: number): void;
  /** Live agent list, for the integrator's collision / interaction passes. */
  readonly agents: readonly Npc[];
}

export interface NpcSystemOptions {
  readonly scene: THREE.Object3D;
  readonly roads: RoadNetwork;
  readonly nav?: SidewalkNav;
  /** Reserved for `C`'s venue catalogue; unused until it lands. */
  readonly venues?: unknown;
  readonly anchors?: AnchorRegistry;
  /** Reserved for `P`'s collider world; unused until it lands. */
  readonly colliders?: unknown;
  readonly rng?: Rng;
  readonly seed?: number;
  readonly ground?: (x: number, z: number) => number;
  readonly palette?: PaletteBook;
  readonly mobile?: boolean;
  /** §7.3: 90 simulated citywide. */
  readonly population?: number;
  /** §7.3: <=34 rendered desktop, <=16 mobile. */
  readonly renderBudget?: number;
}

// ---------------------------------------------------------------------------
// §7.2 seed streams. TODO(H/L2): replace with `streamRng('npcs', cell)`.
// ---------------------------------------------------------------------------

const NPC_STREAM_OFFSET = 13513;

// ---------------------------------------------------------------------------
// Proportions — ART_BIBLE §10.1, in world units, feet at y = 0, facing -Z
// ---------------------------------------------------------------------------

const P = {
  /** Head width >= height: rx / ry = 1.05 : 1 exactly (§10.1). */
  headRx: 0.35,
  headRy: 0.3333,
  headRz: 0.32,
  headY: 1.02,
  bodyRx: 0.34,
  bodyRy: 0.36,
  bodyRz: 0.31,
  bodyY: 0.62,
  hipY: 0.3,
  legRx: 0.085,
  legLen: 0.29,
  legX: 0.145,
  footY: 0.045,
  footR: 0.095,
  shoulderY: 0.745,
  armR: 0.09,
  armLen: 0.28,
  armX: 0.325,
  earPivotX: 0.235,
  earPivotY: 1.245,
  earD: 0.28,
  tailY: 0.5,
  tailZ: 0.3,
  tailD: 0.16,
  /** Rotation centre for the head chain: the (absent) neck. */
  headPivot: [0, 0.82, 0] as const,
  /** Breathing swells from here up, so the belly rises and the feet do not sink. */
  torsoPivot: [0, 0.26, 0] as const,
} as const;

/** Crown height at sizeScale 1. 0.85-0.95 of it is 1.15-1.29 vs Bubu's 1.37. */
const CROWN_Y = P.headY + P.headRy;

// Motion groups, read by the vertex shader.
const MOTION_TORSO = 0;
const MOTION_HEAD = 1;
const MOTION_EAR = 2;
const MOTION_ARM = 3;
const MOTION_LEG = 4;

// Colour slots.
const SLOT_FUR = 0;
const SLOT_ACCENT = 1;
const SLOT_LINE = 2; // unlit
const SLOT_MOUTH = 3; // unlit
const SLOT_BLUSH = 4; // unlit
const SLOT_ACCESSORY = 5;

// Collapse groups -> feature bit index (bit = group - 1).
const COLLAPSE_NONE = 0;
const COLLAPSE_MUZZLE = 1;
const COLLAPSE_TAIL = 2;
const COLLAPSE_HEADWEAR = 3;
const COLLAPSE_NECKWEAR = 4;
const COLLAPSE_PANEL_FRONT = 5;
const COLLAPSE_PANEL_BACK = 6;

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

interface PartTag {
  motion: number;
  side: number;
  slot: number;
  collapse: number;
  pivot: readonly [number, number, number];
}

class PartAccumulator {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly part: number[] = [];
  private readonly pivot: number[] = [];
  private readonly index: number[] = [];
  private vertexCount = 0;
  triangles = 0;

  add(source: THREE.BufferGeometry, matrix: THREE.Matrix4, tag: PartTag): void {
    const geometry = source.clone().applyMatrix4(matrix);
    const positions = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');
    const indices = geometry.getIndex();

    for (let i = 0; i < positions.count; i += 1) {
      this.position.push(positions.getX(i), positions.getY(i), positions.getZ(i));
      this.normal.push(normals.getX(i), normals.getY(i), normals.getZ(i));
      this.part.push(tag.motion, tag.side, tag.slot, tag.collapse);
      this.pivot.push(tag.pivot[0], tag.pivot[1], tag.pivot[2]);
    }
    if (indices) {
      for (let i = 0; i < indices.count; i += 1) this.index.push(this.vertexCount + indices.getX(i));
      this.triangles += indices.count / 3;
    } else {
      for (let i = 0; i < positions.count; i += 1) this.index.push(this.vertexCount + i);
      this.triangles += positions.count / 3;
    }
    this.vertexCount += positions.count;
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
    // Instances are placed by `instanceMatrix`; the shared bounds only need to
    // contain one body, and the meshes opt out of frustum culling anyway.
    geometry.computeBoundingSphere();
    return geometry;
  }
}

const scratchMatrix = new THREE.Matrix4();
const scratchQuaternion = new THREE.Quaternion();
const scratchPosition = new THREE.Vector3();
const scratchScale = new THREE.Vector3();
const scratchNormal = new THREE.Vector3();
const FORWARD_Z = new THREE.Vector3(0, 0, 1);

function place(x: number, y: number, z: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.identity(),
    scratchScale.set(sx, sy, sz),
  );
}

/**
 * Project a face decal onto the head ellipsoid and orient it along the surface
 * normal, so blush wraps onto the cheek in 3/4 view instead of floating as a
 * billboard. (`CharacterRig` learned this the hard way — see its blush comment.)
 */
function faceDecal(dx: number, dy: number, width: number, height: number): THREE.Matrix4 {
  const u = dx / P.headRx;
  const v = dy / P.headRy;
  const w = Math.sqrt(Math.max(0.05, 1 - u * u - v * v));
  const z = -P.headRz * w;
  scratchNormal.set(dx / (P.headRx * P.headRx), dy / (P.headRy * P.headRy), z / (P.headRz * P.headRz)).normalize();
  scratchQuaternion.setFromUnitVectors(FORWARD_Z, scratchNormal);
  return scratchMatrix.compose(
    scratchPosition.set(dx, P.headY + dy, z - 0.006),
    scratchQuaternion,
    scratchScale.set(width, height, 1),
  );
}

interface ChibiGeometry {
  readonly geometry: THREE.BufferGeometry;
  readonly triangles: number;
}

/**
 * LOD0: the full townsperson. 15 parts, ~440 triangles.
 *
 * Segment counts are chosen against §6.1's 22,000-triangle NPC allocation at 18
 * near instances plus their outline hulls, not for their own sake.
 */
function buildChibiLod0(): ChibiGeometry {
  const acc = new PartAccumulator();
  const sphere = (w: number, h: number): THREE.SphereGeometry => new THREE.SphereGeometry(0.5, w, h);
  const disc = (segments: number): THREE.CircleGeometry => new THREE.CircleGeometry(0.5, segments);

  const bodyGeo = sphere(8, 5);
  const headGeo = sphere(9, 6);
  const earGeo = sphere(5, 4);
  const limbGeo = sphere(5, 3);
  const smallGeo = sphere(4, 3);
  const accGeo = sphere(6, 3);
  const panelGeo = new THREE.PlaneGeometry(1, 1);

  acc.add(bodyGeo, place(0, P.bodyY, 0, P.bodyRx * 2, P.bodyRy * 2, P.bodyRz * 2), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.bodyY, 0],
  });

  acc.add(headGeo, place(0, P.headY, 0, P.headRx * 2, P.headRy * 2, P.headRz * 2), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.headY, 0],
  });

  for (const side of [-1, 1] as const) {
    acc.add(earGeo, place(side * P.earPivotX, P.earPivotY, 0, P.earD, P.earD, P.earD), {
      motion: MOTION_EAR,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.earPivotX, P.earPivotY, 0],
    });

    acc.add(
      limbGeo,
      place(side * P.armX, P.shoulderY - P.armLen * 0.42, 0.02, P.armR * 2, P.armLen, P.armR * 2),
      {
        motion: MOTION_ARM,
        side,
        slot: SLOT_FUR,
        collapse: COLLAPSE_NONE,
        pivot: [side * P.armX, P.shoulderY, 0],
      },
    );

    acc.add(limbGeo, place(side * P.legX, P.hipY - P.legLen * 0.44, 0, P.legRx * 2, P.legLen, P.legRx * 2), {
      motion: MOTION_LEG,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.legX, P.hipY, 0],
    });

    // Nub feet at the widest latitude of the leg stub (§10.1).
    acc.add(smallGeo, place(side * P.legX, P.footY, -0.02, P.footR * 2, P.footR * 1.3, P.footR * 2.4), {
      motion: MOTION_LEG,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.legX, P.hipY, 0],
    });
  }

  acc.add(smallGeo, place(0, P.tailY, P.tailZ, P.tailD, P.tailD, P.tailD * 0.8), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_ACCENT,
    collapse: COLLAPSE_TAIL,
    pivot: [0, P.tailY, P.tailZ],
  });

  // Muzzle: shape comes from `aFlags.yz` per instance (round / bill / snout).
  acc.add(limbGeo, place(0, P.headY - 0.075, -P.headRz + 0.05, 0.2, 0.13, 0.16), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_ACCENT,
    collapse: COLLAPSE_MUZZLE,
    pivot: [0, P.headY - 0.075, -P.headRz + 0.05],
  });

  // Face: eyes 0.12 x head width, centres 58% down, ~2.4 eye-widths apart (§10.1).
  const eyeSize = 0.084;
  for (const side of [-1, 1] as const) {
    acc.add(disc(6), faceDecal(side * 0.1, -0.053, eyeSize, eyeSize * 1.12), {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_LINE,
      collapse: COLLAPSE_NONE,
      pivot: [side * 0.1, P.headY - 0.053, -P.headRz],
    });
    acc.add(disc(5), faceDecal(side * 0.205, -0.098, 0.115, 0.075), {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_BLUSH,
      collapse: COLLAPSE_NONE,
      pivot: [side * 0.205, P.headY - 0.098, -P.headRz],
    });
  }
  acc.add(disc(5), faceDecal(0, -0.09, 0.058, 0.042), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_MOUTH,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.headY - 0.09, -P.headRz],
  });

  // Accessories (§10.2 rule 4). Never a bow tie.
  acc.add(accGeo, place(0, CROWN_Y - 0.045, -0.01, 0.62, 0.26, 0.6), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_ACCESSORY,
    collapse: COLLAPSE_HEADWEAR,
    pivot: [0, CROWN_Y - 0.045, -0.01],
  });
  acc.add(accGeo, place(0, 0.855, 0, 0.58, 0.14, 0.54), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_ACCESSORY,
    collapse: COLLAPSE_NECKWEAR,
    pivot: [0, 0.855, 0],
  });
  acc.add(panelGeo, place(0, P.bodyY - 0.03, -P.bodyRz - 0.02, 0.42, 0.5, 1), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_ACCESSORY,
    collapse: COLLAPSE_PANEL_FRONT,
    pivot: [0, P.bodyY - 0.03, -P.bodyRz - 0.02],
  });
  const satchel = place(0, P.bodyY - 0.02, P.bodyRz + 0.03, 0.34, 0.3, 1);
  satchel.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
  acc.add(panelGeo, satchel, {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_ACCESSORY,
    collapse: COLLAPSE_PANEL_BACK,
    pivot: [0, P.bodyY - 0.02, P.bodyRz + 0.03],
  });

  for (const geometry of [bodyGeo, headGeo, earGeo, limbGeo, smallGeo, accGeo, panelGeo]) {
    geometry.dispose();
  }
  return { geometry: acc.build('npc-lod0'), triangles: acc.triangles };
}

/** LOD1: 40-90 gu. Silhouette only — no face, no accessories, no outline. */
function buildChibiLod1(): ChibiGeometry {
  const acc = new PartAccumulator();
  const bodyGeo = new THREE.SphereGeometry(0.5, 6, 4);
  const headGeo = new THREE.SphereGeometry(0.5, 7, 4);
  const earGeo = new THREE.SphereGeometry(0.5, 4, 3);
  const limbGeo = new THREE.SphereGeometry(0.5, 4, 2);

  acc.add(bodyGeo, place(0, P.bodyY, 0, P.bodyRx * 2, P.bodyRy * 2, P.bodyRz * 2), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.bodyY, 0],
  });
  acc.add(headGeo, place(0, P.headY, 0, P.headRx * 2, P.headRy * 2, P.headRz * 2), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.headY, 0],
  });
  for (const side of [-1, 1] as const) {
    acc.add(earGeo, place(side * P.earPivotX, P.earPivotY, 0, P.earD, P.earD, P.earD), {
      motion: MOTION_EAR,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.earPivotX, P.earPivotY, 0],
    });
    acc.add(
      limbGeo,
      place(side * P.armX, P.shoulderY - P.armLen * 0.42, 0.02, P.armR * 2, P.armLen, P.armR * 2),
      {
        motion: MOTION_ARM,
        side,
        slot: SLOT_FUR,
        collapse: COLLAPSE_NONE,
        pivot: [side * P.armX, P.shoulderY, 0],
      },
    );
    acc.add(limbGeo, place(side * P.legX, P.hipY - P.legLen * 0.44, 0, P.legRx * 2, P.legLen, P.legRx * 2), {
      motion: MOTION_LEG,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.legX, P.hipY, 0],
    });
  }

  for (const geometry of [bodyGeo, headGeo, earGeo, limbGeo]) geometry.dispose();
  return { geometry: acc.build('npc-lod1'), triangles: acc.triangles };
}

// ---------------------------------------------------------------------------
// Gait
//
// These three numbers are `ChibiRig.animate`'s, verbatim. NPCs and heroes walk the
// same street, so they walk the same cycle: one footfall per STEP_LENGTH covered,
// and a limb amplitude driven by speed / STRIDE_NORMALISER.
// ---------------------------------------------------------------------------

const STEP_LENGTH = 2;
const STRIDE_NORMALISER = 12;
const MAX_STRIDE = 2.1;

// ---------------------------------------------------------------------------
// Shader
// ---------------------------------------------------------------------------

const NPC_VERTEX_HEADER = /* glsl */ `
attribute vec4 aPart;      // motion, side, colourSlot, collapseGroup
attribute vec3 aPivot;
attribute vec4 aAnim;      // gaitPhase, stride (speed/12), sin(breathPhase), cadenceScale
attribute vec4 aColorPack;  // fur, accent, accessory, blush (packed sRGB bytes)
attribute vec4 aEar;       // scaleX, scaleY, scaleZ, tiltRadians
attribute vec4 aFlags;     // featureBits, muzzleScaleX, muzzleScaleZ, spare

uniform vec3 uHeadPivot;
uniform vec3 uTorsoPivot;
uniform float uOutline;
uniform float uLinearize;
uniform float uOutlineWidthPx;
uniform float uPixelScale;

varying vec3 vNpcColor;
varying float vNpcUnlit;

vec3 npcUnpack( float packed ) {
  float b = mod( packed, 256.0 );
  float g = mod( floor( packed / 256.0 ), 256.0 );
  float r = floor( packed / 65536.0 );
  return vec3( r, g, b ) / 255.0;
}

// The pack is 8-bit sRGB (lossless for a hex swatch); the renderer's working
// space is Linear-sRGB, so the transfer function is applied here rather than
// quantising linear values into 8 bits and crushing the espresso line.
vec3 npcToWorking( vec3 c ) {
  vec3 linear = mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( vec3( 0.04045 ), c ) );
  return mix( c, linear, uLinearize );
}

float npcBit( float bits, float index ) {
  return mod( floor( bits / exp2( index ) ), 2.0 );
}

vec3 npcRotX( vec3 p, float a ) {
  float s = sin( a );
  float c = cos( a );
  return vec3( p.x, c * p.y - s * p.z, s * p.y + c * p.z );
}

vec3 npcRotZ( vec3 p, float a ) {
  float s = sin( a );
  float c = cos( a );
  return vec3( c * p.x - s * p.y, s * p.x + c * p.y, p.z );
}

void npcTransform( out vec3 outPos, out vec3 outNormal ) {
  float motion = aPart.x;
  float side = aPart.y;
  float slot = aPart.z;
  float collapse = aPart.w;

  float keep = 1.0;
  if ( collapse > 0.5 ) keep = npcBit( aFlags.x, collapse - 1.0 );
  // The inverted hull of a flat face decal is a black smear across the cheek.
  if ( uOutline > 0.5 && slot >= 2.0 && slot <= 4.0 ) keep = 0.0;

  vec3 p = position - aPivot;
  vec3 n = normal;

  // Every constant below is ChibiRig.animate transcribed to GLSL. The NPCs and the
  // heroes share a street, so they have to share a walk cycle; the old amplitudes
  // here were ~3.5x the hero's and read as a goose-step next to Bubu.
  float phase = aAnim.x;
  float stride = clamp( aAnim.y, 0.0, 2.1 );
  float gait = min( stride, 1.0 );
  float breath = aAnim.z;
  float swing = sin( phase );
  // Hero: min( speed / 60, 0.02 ), and stride is speed / 12.
  float wobble = min( stride * 0.2, 0.02 );

  if ( motion > 1.5 && motion < 2.5 ) {
    // Ear: the single strongest species cue, and a pure per-instance affine. The
    // tilt is the SHAPE, not the animation — the hero flops its ears vertically
    // (below), it does not swing them out from the skull.
    vec3 s = max( aEar.xyz, vec3( 1e-4 ) );
    float tilt = aEar.w * side;
    p *= s;
    n = normalize( n / s );
    p = npcRotZ( p, tilt );
    n = npcRotZ( n, tilt );
  } else if ( motion > 2.5 && motion < 3.5 ) {
    // radians( 1.6 + stride * 24 ), plus the NPC arm's own resting droop.
    float a = -swing * side * ( 0.0279 + stride * 0.4189 ) + breath * 0.05 - 0.10;
    p = npcRotX( p, a );
    n = npcRotX( n, a );
  } else if ( motion > 3.5 ) {
    // radians( 0.8 + stride * 26 ).
    float a = swing * side * ( 0.0140 + stride * 0.4538 );
    p = npcRotX( p, a );
    n = npcRotX( n, a );
    // Swinging a leg about the hip lifts the foot at BOTH ends of the arc, so the
    // planted foot would hover and skate. Drop the leg by exactly that arc height;
    // the deliberate lift then only touches the forward foot.
    p.y += max( 0.0, swing * side ) * stride * 0.05 - aPivot.y * ( 1.0 - cos( a ) );
  } else if ( collapse > 0.5 && collapse < 1.5 ) {
    vec3 s = vec3( max( aFlags.y, 1e-3 ), 1.0, max( aFlags.z, 1e-3 ) );
    p *= s;
    n = normalize( n / s );
  }

  p += aPivot;

  if ( motion > 0.5 && motion < 2.5 ) {
    // Head chain (head + ears): radians( 1.1 ) of roll, and ONE bob per gait cycle
    // — the doubled frequency here was a jitter the heroes never had.
    float tilt = swing * gait * 0.0192;
    vec3 h = p - uHeadPivot;
    h = npcRotZ( h, tilt );
    n = npcRotZ( n, tilt );
    p = h + uHeadPivot;
    p.y += swing * wobble;
    // Ears trail the head bob, which is what sells the plush.
    if ( motion > 1.5 ) p.y += sin( phase + 0.6 ) * wobble * 0.45;
  } else if ( motion < 0.5 ) {
    float swell = 1.0 + breath * 0.016;
    vec3 t = p - uTorsoPivot;
    t *= vec3( swell, 1.0 + breath * 0.010, swell );
    p = t + uTorsoPivot;
  }

  // Waddle. The hero rolls its ENTIRE group about the feet, so this is a final
  // whole-body rotation and not the torso-only sway it replaces. The global
  // vertical bounce that used to live here is gone: the heroes have no such term,
  // and at 2x gait frequency it was the "hopping" half of the weird walk.
  float roll = swing * min( stride, 1.6 ) * 0.0209;
  p = npcRotZ( p, roll );
  n = npcRotZ( n, roll );

  outPos = mix( aPivot, p, keep );
  outNormal = n;

  vec3 c = npcUnpack( aColorPack.x );
  if ( slot > 0.5 && slot < 1.5 ) c = npcUnpack( aColorPack.y );
  else if ( slot > 1.5 && slot < 2.5 ) c = vec3( 0.2, 0.14902, 0.12941 );   // Espresso #332621
  else if ( slot > 2.5 && slot < 3.5 ) c = vec3( 0.93333, 0.41961, 0.55686 ); // Berry #ee6b8e
  else if ( slot > 3.5 && slot < 4.5 ) c = npcUnpack( aColorPack.w );
  else if ( slot > 4.5 ) c = npcUnpack( aColorPack.z );

  vNpcColor = npcToWorking( c );
  vNpcUnlit = step( 1.5, slot ) * step( slot, 4.5 );
}
`;

const NPC_FRAGMENT_HEADER = /* glsl */ `
varying vec3 vNpcColor;
varying float vNpcUnlit;
`;

const BEGINNORMAL_PATCH = /* glsl */ `
vec3 npcPos_;
vec3 objectNormal;
npcTransform( npcPos_, objectNormal );
`;

const OUTLINE_BEGIN_PATCH = /* glsl */ `
vec3 npcNormal_;
vec3 transformed;
npcTransform( transformed, npcNormal_ );
`;

/**
 * ART_BIBLE §4.4: inverted hull on the SAME BufferGeometry, BackSide, inflated
 * along the normal by `uWidthPx * pixelScale * -mv.z` so the line holds a constant
 * screen weight. The clamp stops a very near NPC growing a halo.
 */
const OUTLINE_PROJECT_PATCH = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
  npcNormal_ = mat3( instanceMatrix ) * npcNormal_;
#endif
mvPosition = modelViewMatrix * mvPosition;
vec3 npcViewNormal = normalize( normalMatrix * npcNormal_ );
float npcDepth = max( -mvPosition.z, 0.05 );
mvPosition.xyz += npcViewNormal * clamp( uOutlineWidthPx * uPixelScale * npcDepth, 0.004, 0.05 );
gl_Position = projectionMatrix * mvPosition;
`;

/** `2 * tan(fov/2) / viewportHeight` — the same derivation as `outline/OutlineMaterial`. */
function pixelScaleFor(fovDegrees: number, viewportHeight: number): number {
  return (2 * Math.tan(THREE.MathUtils.degToRad(fovDegrees) * 0.5)) / Math.max(1, viewportHeight);
}

interface NpcUniforms {
  uHeadPivot: { value: THREE.Vector3 };
  uTorsoPivot: { value: THREE.Vector3 };
  uOutline: { value: number };
  uLinearize: { value: number };
  uOutlineWidthPx: { value: number };
  uPixelScale: { value: number };
}

function createUniforms(outline: boolean): NpcUniforms {
  return {
    uHeadPivot: { value: new THREE.Vector3(...P.headPivot) },
    uTorsoPivot: { value: new THREE.Vector3(...P.torsoPivot) },
    uOutline: { value: outline ? 1 : 0 },
    uLinearize: { value: THREE.ColorManagement.enabled ? 1 : 0 },
    uOutlineWidthPx: { value: 2.2 },
    uPixelScale: { value: pixelScaleFor(52, 720) },
  };
}

/** The 3-step ramp `CharacterRig` uses, so townsfolk grade like the heroes. */
function createToonRamp(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function patchBody(material: THREE.MeshToonMaterial, uniforms: NpcUniforms, key: string): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      NPC_VERTEX_HEADER +
      shader.vertexShader
        .replace('#include <beginnormal_vertex>', BEGINNORMAL_PATCH)
        .replace('#include <begin_vertex>', 'vec3 transformed = npcPos_;');
    shader.fragmentShader =
      NPC_FRAGMENT_HEADER +
      shader.fragmentShader
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( vNpcColor, opacity );')
        // Face decals are `MeshBasicMaterial` in the hero rig (§10.1); here they
        // share the batch and step out of the lighting instead of the draw call.
        .replace(
          '#include <opaque_fragment>',
          '#include <opaque_fragment>\n\tgl_FragColor.rgb = mix( gl_FragColor.rgb, vNpcColor, vNpcUnlit );',
        );
  };
  material.customProgramCacheKey = () => key;
}

function patchOutline(material: THREE.MeshBasicMaterial, uniforms: NpcUniforms, key: string): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      NPC_VERTEX_HEADER +
      shader.vertexShader
        .replace('#include <begin_vertex>', OUTLINE_BEGIN_PATCH)
        .replace('#include <project_vertex>', OUTLINE_PROJECT_PATCH);
  };
  material.customProgramCacheKey = () => key;
}

// ---------------------------------------------------------------------------
// Instance batch
// ---------------------------------------------------------------------------

interface InstanceBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh | null;
  readonly anim: THREE.InstancedBufferAttribute;
  readonly colors: THREE.InstancedBufferAttribute;
  readonly ear: THREE.InstancedBufferAttribute;
  readonly flags: THREE.InstancedBufferAttribute;
  readonly capacity: number;
  readonly trianglesPerInstance: number;
  count: number;
}

function createBatch(
  source: ChibiGeometry,
  capacity: number,
  ramp: THREE.DataTexture,
  withOutline: boolean,
  label: string,
): InstanceBatch {
  const geometry = source.geometry;
  const anim = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const ear = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const flags = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  anim.setUsage(THREE.DynamicDrawUsage);
  colors.setUsage(THREE.DynamicDrawUsage);
  ear.setUsage(THREE.DynamicDrawUsage);
  flags.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAnim', anim);
  geometry.setAttribute('aColorPack', colors);
  geometry.setAttribute('aEar', ear);
  geometry.setAttribute('aFlags', flags);

  const bodyMaterial = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: ramp, fog: true });
  bodyMaterial.name = `${label}-body`;
  patchBody(bodyMaterial, createUniforms(false), `npc-body-v1`);

  const mesh = new THREE.InstancedMesh(geometry, bodyMaterial, capacity);
  mesh.name = label;
  mesh.count = 0;
  mesh.frustumCulled = false; // instances move; culled per-agent on the CPU instead
  // §6.3 rule 7.
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  let outline: THREE.InstancedMesh | null = null;
  if (withOutline) {
    const outlineMaterial = new THREE.MeshBasicMaterial({
      color: 0x332621,
      side: THREE.BackSide,
      fog: true,
    });
    outlineMaterial.name = `${label}-outline`;
    patchOutline(outlineMaterial, createUniforms(true), `npc-outline-v1`);
    // Same BufferGeometry object, so every per-instance attribute above is shared
    // automatically; only `instanceMatrix` has to be mirrored each frame.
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
    ear,
    flags,
    capacity,
    trianglesPerInstance: source.triangles,
    count: 0,
  };
}

function packColor(hex: string): number {
  const value = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = Number.parseInt(value, 16);
  return ((n >> 16) & 255) * 65536 + ((n >> 8) & 255) * 256 + (n & 255);
}

function featureBits(a: NpcAppearance): number {
  let bits = 0;
  if (a.muzzle !== 'none') bits |= 1 << 0;
  if (a.tail !== 'none') bits |= 1 << 1;
  const kind = a.accessory.kind;
  if (kind === 'cap' || kind === 'beret' || kind === 'visor') bits |= 1 << 2;
  if (kind === 'scarf') bits |= 1 << 3;
  if (kind === 'apron') bits |= 1 << 4;
  if (kind === 'satchel') bits |= 1 << 5;
  return bits;
}

const MUZZLE_SHAPE: Record<string, readonly [number, number]> = {
  none: [1, 1],
  round: [1, 1],
  bill: [1.55, 1.6],
  snout: [0.72, 1.5],
};

// ---------------------------------------------------------------------------
// The system
// ---------------------------------------------------------------------------

const DEFAULT_POPULATION = 90;
/** §3 cadence: 1 NPC per 18.00 gu of main street, 1 per 60.00 elsewhere. */
const MAIN_STREET_SPACING = 18;
const SIDE_STREET_SPACING = 62;
/** A node further than this from its predecessor starts a new sidewalk run. */
const RUN_BREAK = 8;

const scratchInstance = new THREE.Matrix4();
const scratchFrustum = new THREE.Frustum();
const scratchProjection = new THREE.Matrix4();
const scratchCameraPosition = new THREE.Vector3();
const scratchAgentPoint = new THREE.Vector3();
const scratchSphere = new THREE.Sphere(new THREE.Vector3(), 1.2);
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export function createNpcSystem(options: NpcSystemOptions): NpcSystem {
  const mobile = options.mobile ?? false;
  const ground = options.ground ?? heightAt;
  const palette = options.palette ?? createPaletteBook();
  const nav = options.nav ?? createSidewalkNav(options.roads);
  const population = options.population ?? DEFAULT_POPULATION;

  // §7.3 population: <=34 rendered desktop, <=16 mobile.
  let renderBudget = options.renderBudget ?? (mobile ? 16 : 34);
  const lod0Capacity = mobile ? 10 : 18;
  const lod1Capacity = mobile ? 8 : 18;

  const group = new THREE.Group();
  group.name = 'npcs';
  group.matrixAutoUpdate = false;
  group.updateMatrix();

  const ramp = createToonRamp();
  const lod0Source = buildChibiLod0();
  const lod1Source = buildChibiLod1();
  const lod0 = createBatch(lod0Source, lod0Capacity, ramp, !mobile, 'npc-lod0');
  const lod1 = createBatch(lod1Source, lod1Capacity, ramp, false, 'npc-lod1');
  group.add(lod0.mesh);
  if (lod0.outline) group.add(lod0.outline);
  group.add(lod1.mesh);
  options.scene.add(group);

  const agents: Npc[] = [];
  const brains: Rng[] = [];
  const grid = new AgentGrid(4);
  const activeIndices: number[] = [];
  const anchorScratch: AnchorHandle[] = [];
  const archetypes = new Set<string>();
  const tierCounts: [number, number, number, number] = [0, 0, 0, 0];

  let diagnostics: NpcDiagnostics = {
    simulated: 0,
    rendered: 0,
    drawCalls: 0,
    triangles: 0,
    tierCounts: [0, 0, 0, 0],
    archetypes: 0,
    waiting: 0,
  };

  // -------------------------------------------------------------------------
  // Spawn
  // -------------------------------------------------------------------------

  /**
   * §3 cadence, applied by construction rather than by sprinkling.
   *
   * The sidewalk graph's nodes are emitted run by run at a fixed 4.00 gu spacing,
   * so walking the node list in index order and resetting on a >8 gu jump
   * recovers the runs without the graph having to expose them. Main-street runs
   * (the two lattice lines through the city centre, which is also the `city`
   * vantage) get the 18.00 gu cadence; everything else gets 62.00.
   */
  function spawnPoints(rng: Rng, limit: number): number[] {
    const graph = nav.graph;
    const chosen: number[] = [];
    let previousX = Number.NaN;
    let previousZ = Number.NaN;
    let travelled = Infinity;
    let target = MAIN_STREET_SPACING;

    for (let node = 0; node < nav.nodeCount; node += 1) {
      const x = graph.nodes[node * 2];
      const z = graph.nodes[node * 2 + 1];
      const step = Number.isNaN(previousX) ? Infinity : Math.hypot(x - previousX, z - previousZ);
      previousX = x;
      previousZ = z;
      if (step > RUN_BREAK) {
        travelled = Infinity;
        continue;
      }
      travelled += step;

      const main =
        Math.abs(x - CITY.centerX) < 9.5 || Math.abs(z - CITY.centerZ) < 9.5;
      if (travelled < target) continue;

      chosen.push(node);
      travelled = 0;
      const spacing = main ? MAIN_STREET_SPACING : SIDE_STREET_SPACING;
      // +/-30% jitter, so a street reads as a crowd rather than a fence.
      target = spacing * (0.7 + rng() * 0.6);
      if (chosen.length >= limit) break;
    }
    return chosen;
  }

  function populate(rng: Rng, specs?: readonly NpcSpec[]): void {
    agents.length = 0;
    brains.length = 0;
    archetypes.clear();

    const nodes = spawnPoints(rng, population);
    const count = specs ? Math.min(specs.length, nodes.length) : nodes.length;

    for (let i = 0; i < count; i += 1) {
      const spec = specs ? specs[i] : createNpcSpec(i, rng, palette);
      const home = nodes[i];
      const work = nav.wanderTarget(
        nav.graph.nodes[home * 2],
        nav.graph.nodes[home * 2 + 1],
        70,
        rng,
      );
      const npc = new Npc({ ...spec, homeNode: home, workNode: work });
      npc.x = nav.graph.nodes[home * 2];
      npc.z = nav.graph.nodes[home * 2 + 1];
      npc.y = ground(npc.x, npc.z) + 0.06;
      npc.lateral = (rng() * 2 - 1) * 1.1;
      npc.gaitPhase = rng() * Math.PI * 2;
      npc.breathPhase = rng() * Math.PI * 2;
      npc.heading = rng() * Math.PI * 2;
      // A freeze-frame capture shows whatever pose the spawn left behind, so the
      // population starts mid-stride at speed rather than standing to attention.
      // Velocity is seeded too, now that the motor accelerates rather than
      // assigning speed — otherwise the whole town visibly ramps up on frame one.
      npc.speed = npc.spec.walkSpeed;
      npc.velocityX = -Math.sin(npc.heading) * npc.speed;
      npc.velocityZ = -Math.cos(npc.heading) * npc.speed;
      npc.activity = 'walk';
      agents.push(npc);
      brains.push(createSeededRandom((NPC_STREAM_OFFSET + i * 7919) >>> 0));
      archetypes.add(archetypeKey(npc.appearance));
    }

    for (let i = 0; i < agents.length; i += 1) assignDestination(agents[i], brains[i], 12);
  }

  // -------------------------------------------------------------------------
  // Brain
  // -------------------------------------------------------------------------

  function assignDestination(npc: Npc, rng: Rng, hour: number): void {
    const entry = npc.scheduledActivity(hour);
    let goal: number;
    switch (entry.destination) {
      case 'home':
        goal = npc.spec.homeNode;
        break;
      case 'work':
        goal = npc.spec.workNode;
        break;
      case 'social':
        goal = anchorNode(npc, rng);
        break;
      default:
        goal = nav.wanderTarget(npc.x, npc.z, 55, rng);
        break;
    }
    if (goal < 0) goal = nav.wanderTarget(npc.x, npc.z, 45, rng);

    const from = nav.nearestNode(npc.x, npc.z);
    if (from === goal) {
      goal = nav.wanderTarget(npc.x, npc.z, 40, rng);
    }
    const written = nav.route(from, goal, npc.path);
    npc.setPath(written);
    npc.goalNode = goal;
    npc.crossing = false;
    npc.crossingWait = 0;
    if (written === 0) {
      // Unreachable (disconnected run); loiter instead of freezing.
      npc.activity = 'idle';
      npc.activityTimer = 2 + rng() * 4;
    } else {
      npc.activity = entry.activity === 'sit' ? 'idle' : 'walk';
    }
  }

  /** Prefer a real anchor (bench, stall, plaza rim) when one has been registered. */
  function anchorNode(npc: Npc, rng: Rng): number {
    const registry = options.anchors;
    if (!registry) return nav.wanderTarget(npc.x, npc.z, 60, rng);
    anchorScratch.length = 0;
    const found = registry.query('social', npc.x, npc.z, 80, anchorScratch);
    if (found <= 0) return nav.wanderTarget(npc.x, npc.z, 60, rng);
    const handle = anchorScratch[Math.floor(rng() * found) % found];
    return nav.nearestNode(handle.x, handle.z);
  }

  const SPEED_SCALE: Record<string, number> = {
    walk: 1,
    idle: 0,
    chat: 0,
    browse: 0.25,
    sit: 0,
    wait: 0,
  };

  function tickBrain(index: number, delta: number, elapsed: number, hour: number): void {
    const npc = agents[index];
    const rng = brains[index];

    if (npc.activityTimer > 0) {
      npc.activityTimer -= delta;
      // Ease to a halt rather than assigning zero: `npc.speed` drives the legs, so
      // a hard zero freezes them mid-stride the instant somebody stops to chat.
      decelerate(npc, delta);
      if (npc.activityTimer > 0) return;
      assignDestination(npc, rng, hour);
    }

    const result = stepAlongPath(npc, nav, delta, elapsed, SPEED_SCALE[npc.activity] ?? 1);
    if (!result.active) {
      // Arrived. Most of the crowd turns straight around: a town where everyone
      // stops on arrival empties out within a minute of the capture.
      const roll = rng();
      if (roll < 0.22) {
        npc.activity = roll < 0.1 ? 'chat' : 'browse';
        npc.activityTimer = 3 + rng() * 7;
      } else {
        assignDestination(npc, rng, hour);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  function writeInstance(batch: InstanceBatch, slot: number, npc: Npc, reducedMotion: boolean): void {
    const a = npc.appearance;
    scratchInstance.compose(
      scratchPosition.set(npc.x, npc.y, npc.z),
      scratchQuaternion.setFromAxisAngle(UP_AXIS, npc.heading),
      scratchScale.setScalar(a.sizeScale),
    );
    batch.mesh.setMatrixAt(slot, scratchInstance);
    if (batch.outline) batch.outline.setMatrixAt(slot, scratchInstance);

    const anim = batch.anim.array as Float32Array;
    anim[slot * 4] = npc.gaitPhase;
    // `ChibiRig.animate`'s stride: speed / 12, capped at 2.1. The old normaliser
    // (speed / 1.8) saturated at a walk and drove ~3.5x the hero's limb swing.
    anim[slot * 4 + 1] = Math.min(
      (reducedMotion ? npc.spec.walkSpeed : npc.speed) / STRIDE_NORMALISER,
      MAX_STRIDE,
    );
    anim[slot * 4 + 2] = Math.sin(npc.breathPhase);
    // Cadence variation is applied to `gaitPhase` on the CPU; kept here so the
    // attribute layout stays documented and stable for the outline pass.
    anim[slot * 4 + 3] = a.gait;

    const colors = batch.colors.array as Float32Array;
    colors[slot * 4] = packColor(a.colors.fur);
    colors[slot * 4 + 1] = packColor(a.colors.accent);
    colors[slot * 4 + 2] = packColor(a.accessory.color);
    colors[slot * 4 + 3] = packColor(a.colors.blush);

    const ear = batch.ear.array as Float32Array;
    ear[slot * 4] = a.earMorph[0];
    ear[slot * 4 + 1] = a.earMorph[1];
    ear[slot * 4 + 2] = a.earMorph[2];
    ear[slot * 4 + 3] = a.earMorph[3];

    const muzzle = MUZZLE_SHAPE[a.muzzle] ?? MUZZLE_SHAPE.round;
    const flags = batch.flags.array as Float32Array;
    flags[slot * 4] = featureBits(a);
    flags[slot * 4 + 1] = muzzle[0];
    flags[slot * 4 + 2] = muzzle[1];
    flags[slot * 4 + 3] = 0;
  }

  function commit(batch: InstanceBatch, count: number): void {
    batch.count = count;
    batch.mesh.count = count;
    batch.mesh.visible = count > 0;
    batch.mesh.instanceMatrix.needsUpdate = true;
    batch.anim.needsUpdate = true;
    batch.colors.needsUpdate = true;
    batch.ear.needsUpdate = true;
    batch.flags.needsUpdate = true;
    if (batch.outline) {
      batch.outline.count = count;
      batch.outline.visible = count > 0;
      (batch.outline.instanceMatrix.array as Float32Array).set(
        (batch.mesh.instanceMatrix.array as Float32Array).subarray(0, count * 16),
      );
      batch.outline.instanceMatrix.needsUpdate = true;
    }
  }

  function tierFor(distance: number, visible: boolean): NpcTier {
    if (!visible) return 3;
    if (distance < TIER_RADII[0]) return 0;
    if (distance < TIER_RADII[1]) return 1;
    if (distance < TIER_RADII[2]) return 2;
    return 3;
  }

  const nearCandidates: number[] = [];
  const farCandidates: number[] = [];

  function update(ctx: NpcFrameContext): void {
    const hour = ctx.hour ?? 12;
    const reducedMotion = ctx.reducedMotion ?? false;
    const delta = ctx.paused ? 0 : ctx.delta;

    ctx.camera.updateMatrixWorld();
    scratchCameraPosition.setFromMatrixPosition(ctx.camera.matrixWorld);
    scratchProjection.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse);
    scratchFrustum.setFromProjectionMatrix(scratchProjection);

    tierCounts[0] = 0;
    tierCounts[1] = 0;
    tierCounts[2] = 0;
    tierCounts[3] = 0;
    nearCandidates.length = 0;
    farCandidates.length = 0;
    activeIndices.length = 0;

    for (let i = 0; i < agents.length; i += 1) {
      const npc = agents[i];
      const dx = npc.x - scratchCameraPosition.x;
      const dz = npc.z - scratchCameraPosition.z;
      const distance = Math.hypot(dx, dz);
      npc.distanceToCamera = distance;

      scratchAgentPoint.set(npc.x, npc.y + npc.spec.height * 0.5, npc.z);
      scratchSphere.center.copy(scratchAgentPoint);
      scratchSphere.radius = npc.spec.height;
      const visible = distance < TIER_RADII[2] && scratchFrustum.intersectsSphere(scratchSphere);
      const tier = tierFor(distance, visible);
      npc.tier = tier;
      tierCounts[tier] += 1;

      // §7.3's 60/10/2/0.5 Hz are DECISION rates, and this used to integrate motion
      // at them too. That was the main reason the crowd walked wrong: a T1 agent —
      // 12..40 gu, i.e. most of what is on screen — advanced its position ten times
      // a second in 0.18 gu jumps while its legs cycled smoothly every frame, so
      // the body slid and stuttered underneath a clean gait.
      //
      // Motion now runs every frame for anything renderable (tier <= 2) and the
      // brain rides along, which is nearly free: `tickBrain` only re-plans on an
      // event (path exhausted, activity timer expired) and routing is A*-cached, so
      // a per-frame tick costs one locomotion substep, not a pathfind. T3 is
      // off-screen and unrendered, so it keeps the cheap coarse step.
      if (delta > 0) {
        if (tier <= 2) {
          tickBrain(i, delta, ctx.elapsed, hour);
          faceVelocity(npc, delta);
          npc.y = ground(npc.x, npc.z) + 0.06;
          if (tier <= 1) activeIndices.push(i);
        } else {
          npc.brainDebt += delta;
          if (npc.brainDebt >= 2) {
            const step = npc.brainDebt;
            npc.brainDebt = 0;
            tickBrain(i, step, ctx.elapsed, hour);
            faceVelocity(npc, step);
            npc.y = ground(npc.x, npc.z) + 0.06;
          }
        }
      }

      if (delta > 0 && !reducedMotion) {
        // Distance-locked cadence: one step per STEP_LENGTH of ground covered, with
        // the same floor and ceiling `CharacterRig.animate` uses, so a townsperson
        // and a hero never walk on visibly different clocks. `appearance.gait`
        // (0.86..1.14) is the only deviation — it de-syncs the crowd so ninety
        // people do not march in lockstep.
        npc.gaitPhase +=
          delta *
          THREE.MathUtils.clamp(
            (npc.speed / STEP_LENGTH) * Math.PI * npc.appearance.gait,
            3,
            30,
          );
        npc.breathPhase += delta * 2.3;
      }

      if (tier <= 1) nearCandidates.push(i);
      else if (tier === 2) farCandidates.push(i);
    }

    if (delta > 0 && activeIndices.length > 0) {
      applySeparation(agents, activeIndices, grid, delta);
      for (const index of activeIndices) {
        avoidPoint(agents[index], ctx.playerX, ctx.playerZ, 0.7, delta);
      }
    }

    nearCandidates.sort((a, b) => agents[a].distanceToCamera - agents[b].distanceToCamera);
    farCandidates.sort((a, b) => agents[a].distanceToCamera - agents[b].distanceToCamera);

    const nearCount = Math.min(nearCandidates.length, lod0.capacity, renderBudget);
    const farCount = Math.min(farCandidates.length, lod1.capacity, Math.max(0, renderBudget - nearCount));

    for (let slot = 0; slot < nearCount; slot += 1) {
      const npc = agents[nearCandidates[slot]];
      npc.slot = slot;
      writeInstance(lod0, slot, npc, reducedMotion);
    }
    for (let slot = 0; slot < farCount; slot += 1) {
      const npc = agents[farCandidates[slot]];
      npc.slot = slot;
      writeInstance(lod1, slot, npc, reducedMotion);
    }
    commit(lod0, nearCount);
    commit(lod1, farCount);

    const drawCalls = (nearCount > 0 ? 1 : 0) + (nearCount > 0 && lod0.outline ? 1 : 0) + (farCount > 0 ? 1 : 0);
    const triangles =
      nearCount * lod0.trianglesPerInstance * (lod0.outline ? 2 : 1) +
      farCount * lod1.trianglesPerInstance;

    let waiting = 0;
    for (const npc of agents) {
      if (npc.crossingWait > 0) waiting += 1;
    }

    diagnostics = {
      simulated: agents.length,
      rendered: nearCount + farCount,
      drawCalls,
      triangles,
      tierCounts: [tierCounts[0], tierCounts[1], tierCounts[2], tierCounts[3]],
      archetypes: archetypes.size,
      waiting,
    };
  }

  function dispose(): void {
    group.removeFromParent();
    lod0.mesh.geometry.dispose();
    lod1.mesh.geometry.dispose();
    (lod0.mesh.material as THREE.Material).dispose();
    (lod1.mesh.material as THREE.Material).dispose();
    if (lod0.outline) (lod0.outline.material as THREE.Material).dispose();
    lod0.mesh.dispose();
    lod1.mesh.dispose();
    lod0.outline?.dispose();
    ramp.dispose();
    agents.length = 0;
  }

  const system: NpcSystem = {
    group,
    agents,
    populate,
    setRenderBudget(count: number) {
      renderBudget = Math.max(0, Math.floor(count));
    },
    update,
    diagnostics: () => diagnostics,
    dispose,
  };

  // Populate immediately from the supplied stream so the system is usable the
  // frame it is constructed; the integrator may re-`populate` with its own specs.
  populate(options.rng ?? createSeededRandom(((options.seed ?? 1337) + NPC_STREAM_OFFSET) >>> 0));
  return system;
}

/** Exposed for the inspector: how many triangles one townsperson costs per LOD. */
export function npcGeometryCost(): { lod0: number; lod1: number } {
  const lod0 = buildChibiLod0();
  const lod1 = buildChibiLod1();
  const cost = { lod0: lod0.triangles, lod1: lod1.triangles };
  lod0.geometry.dispose();
  lod1.geometry.dispose();
  return cost;
}
