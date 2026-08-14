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
 *   1. LOD0 body    (MeshToonMaterial, 3-step ramp, unlit face decals)
 *   2. LOD0 outline (BackSide inverted hull, same geometry, Espresso) — both tiers
 *   3. LOD1 body    (eyes + muzzle + hat, no blush/mouth/tail/panels)
 *   4. LOD1 outline — desktop only
 *   5. LOD2 body    (silhouette only, no face, no outline)
 *
 * = 5 draw calls against an allocation of 14, and <=20k triangles against 22k.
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
import { createPlushieGeometry } from '../characters/plushieGeometry';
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
import { CITY, heightAt, pedestrianSafeAt } from '../world/worldMap';
import { createSeededRandom } from '../utils/random';
import { DEFAULT_OUTLINE_WIDTH_PX } from '../world/outline/OutlineMaterial';
import { LID_FLOOR, LID_SPREAD, blinkLid, blinkPhase } from '../characters/blink';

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
  /** Calm switch (GAME_DESIGN §12.7): animated motion removed, meaning kept. */
  readonly calm?: boolean;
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
  /** Authored residents seated in the town (`characters/TownCast.ts`). */
  readonly named: number;
  /**
   * How many of them survived the render budget this frame. Residents sort ahead
   * of the crowd inside their tier, so on the high street this should be all of
   * them — a probe asserts it, on mobile too.
   */
  readonly namedRendered: number;
  /** Residents mid-greeting right now. */
  readonly greeting: number;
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
  /**
   * Start a greeting on every resident within `radius` of a point, and report
   * how many actually began one. This is what the Wave button reaches for; it is
   * NOT how a greeting normally starts (walking up to somebody is), so nothing
   * here is on a key binding — see `src/core/actions.ts`, all five slots taken.
   */
  greetNear(x: number, z: number, radius: number): number;
  /** The authored eight, in cast order. Empty until `populate` seats them. */
  readonly residents: readonly Npc[];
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
  /**
   * The authored residents, already carrying their `resident` identity and their
   * `seat` (venue door apron plus optional work/social anchors, in world units).
   * They are placed FIRST and take their nodes from those points; the anonymous
   * crowd then fills what is left of `population`, so seating the cast does not
   * grow the simulated count.
   */
  readonly residents?: readonly NpcSpec[];
  /** §7.3: <=34 rendered desktop, <=16 mobile. */
  readonly renderBudget?: number;
}

// ---------------------------------------------------------------------------
// §7.2 seed streams. TODO(H/L2): replace with `streamRng('npcs', cell)`.
// ---------------------------------------------------------------------------

const NPC_STREAM_OFFSET = 13513;

// ---------------------------------------------------------------------------
// Proportions — ART_BIBLE §10.1, in world units, feet at y = 0, facing -Z
//
// Every number below is `ChibiRig`'s own derivation re-run with a townsperson's
// spec, not a hand-tuned lookalike. The crowd used to be built from raw
// low-poly spheres on a 1.05:1 head and a 2.03-head-height body; next to a
// hero's 1.20:1 plushie blob at 1.64 head-heights that reads as a different
// game. The ONLY intentional deviations from `BUBU_SPEC` are the ones §10.2
// requires: a slightly less extreme head (1.18 vs 1.20) and `sizeScale`
// 0.85-0.95, so a hero is always the biggest-headed, tallest thing on screen.
// ---------------------------------------------------------------------------

/**
 * `CharacterRig`'s `LINE`, verbatim: the espresso stroke lives in world units, so
 * a townsperson standing beside Bubu is inked identically. Change the two
 * together — `OutlineMaterial.DEFAULT_OUTLINE_WIDTH_PX` carries the conversion.
 */
const HERO_LINE = 0.04;

/**
 * Ceiling on the world-space stroke, so a townsperson at the far end of the
 * street never grows a hull thicker than they are. 2.5x `HERO_LINE`: with the
 * screen-space term that is reached at ~48 units, past which the line tapers off
 * in pixels instead of holding — deliberate, since the far tier is a silhouette.
 */
const NPC_LINE_CEILING = 0.1;

/** Head width : height. Bubu is 1.20, Dudu 1.25 — townsfolk stay just under. */
const HEAD_ASPECT = 1.18;
const HH = 1 / HEAD_ASPECT;

const HEAD_RADIUS = 0.5;
const HEAD_DEPTH = 0.91;
const HEAD_LUMPS = 5;
const HEAD_LUMP_AMPLITUDE = 0.03;
/** Cheek line, verbatim from `ChibiRig`'s head params. */
const HEAD_BULGE = { latitude: 0.62, amplitude: 0.05, sigma: 0.18 } as const;
const CHIN_FLATTEN = { fromLatitude: 0.75, yScale: 0.8 } as const;

const BODY_LUMPS = 4;
const BODY_LUMP_AMPLITUDE = 0.035;
const BODY = { width: 0.7, height: 0.78 * HH, depth: 0.63, widestLatitude: 0.66, bulge: 0.04 } as const;
const BODY_RADIUS = BODY.width / 2;
/** `ChibiRig`: semiY * (1 + bottomHemisphereYScale) = target height. */
const BODY_SEMI_Y = BODY.height / 1.8;
const BODY_CENTER_Y = BODY_SEMI_Y * 0.8;
const BODY_TOP = BODY_CENTER_Y + BODY_SEMI_Y;

const ARM = { length: 0.27, radius: 0.092, splayDegrees: 42 } as const;
/** Local +Y of the arm ellipsoid rolled to this angle becomes the arm axis. */
const ARM_ANGLE = THREE.MathUtils.degToRad(90 + ARM.splayDegrees);
const ARM_AXIS_X = Math.sin(ARM_ANGLE);
const ARM_AXIS_Y = Math.cos(ARM_ANGLE);
/** Attach point on the body's widest latitude (§10.1), = the arm's midpoint. */
const ARM_MID_X = BODY_RADIUS - ARM.radius * 0.15;
const ARM_MID_Y = BODY_TOP - 0.28 * BODY.height;
/** Shoulder joint: half an arm back up the arm axis from the midpoint. */
const ARM_PIVOT_X = ARM_MID_X - ARM_AXIS_X * ARM.length * 0.5;
const ARM_PIVOT_Y = ARM_MID_Y - ARM_AXIS_Y * ARM.length * 0.5;

const LEG = { length: 0.21 * HH, radius: 0.072, x: 0.2, tiltDegrees: 10 } as const;
const LEG_HALF = LEG.length * 0.5 + LEG.radius;
const HIP_Y = LEG_HALF * 1.92;

const HEAD_OVERLAP = 0.2;
const HEAD_BASE_Y = BODY_TOP - HEAD_OVERLAP * HH + HH / 2;

const P = {
  headRx: HEAD_RADIUS,
  headRy: HEAD_RADIUS * HH,
  headRz: HEAD_RADIUS * HEAD_DEPTH,
  headY: HEAD_BASE_Y,
  bodyY: BODY_CENTER_Y,
  bodyRx: BODY_RADIUS,
  bodyRy: BODY_SEMI_Y,
  bodyRz: BODY_RADIUS * (BODY.depth / BODY.width),
  earPivotX: 0.36,
  earPivotY: HEAD_BASE_Y + 0.44 * HH,
  earD: 0.26,
  tailY: BODY_CENTER_Y + BODY_SEMI_Y * 0.15,
  tailZ: BODY_RADIUS * (BODY.depth / BODY.width) * 1.16,
  tailD: 0.15,
  /**
   * Rotation centre for the head chain. `ChibiRig` rolls `this.head` about its
   * own origin — the head centre — and the ears ride along as children, so the
   * NPC pivot is the head centre too, not the fake neck it used to be.
   */
  headPivot: [0, HEAD_BASE_Y, 0] as const,
  /** `ChibiRig` scales `bodyGroup` about the floor; legs are outside it. */
  torsoPivot: [0, 0, 0] as const,
} as const;

/**
 * Skull crown at sizeScale 1: 1.339. Times §10.2's 0.85-0.95 that is
 * 1.138-1.272, against Bubu's 1.317 and Dudu's 1.436 — heroes stay tallest.
 */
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
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

function place(x: number, y: number, z: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.identity(),
    scratchScale.set(sx, sy, sz),
  );
}

function placeRot(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  axis: THREE.Vector3,
  angle: number,
): THREE.Matrix4 {
  return scratchMatrix.compose(
    scratchPosition.set(x, y, z),
    scratchQuaternion.setFromAxisAngle(axis, angle),
    scratchScale.set(sx, sy, sz),
  );
}

interface Decal {
  readonly matrix: THREE.Matrix4;
  readonly pivot: readonly [number, number, number];
}

/**
 * Project a face decal onto the head and orient it along the surface normal, so
 * blush wraps onto the cheek in 3/4 view instead of floating as a billboard.
 * (`CharacterRig` learned this the hard way — see its blush comment.)
 *
 * `latitude` is measured crown (0) -> chin (1), the same axis `ChibiRig` places
 * eyes/mouth/blush on, so the two rigs can share literal spec numbers. The head
 * is a plushie BLOB, not the bare ellipsoid this used to solve against: the
 * cheek bulge is reproduced here (identical latitude/sigma) and `lift` clears
 * the lump amplitude, or a decal sinks into the cheek exactly where the blush
 * belongs.
 */
function faceDecal(
  dx: number,
  latitude: number,
  width: number,
  height: number,
  lift = 0.018,
): Decal {
  const u = dx / P.headRx;
  const v = 1 - 2 * latitude;
  const w = Math.sqrt(Math.max(0.05, 1 - u * u - v * v));
  const offset = (latitude - HEAD_BULGE.latitude) / HEAD_BULGE.sigma;
  const widen = 1 + HEAD_BULGE.amplitude * Math.exp(-0.5 * offset * offset);
  const x = P.headRx * u * widen;
  const y = P.headRy * v;
  const z = -P.headRz * w * widen;
  scratchNormal
    .set(x / (P.headRx * P.headRx), y / (P.headRy * P.headRy), z / (P.headRz * P.headRz))
    .normalize();
  const pivot: [number, number, number] = [
    x + scratchNormal.x * lift,
    P.headY + y + scratchNormal.y * lift,
    z + scratchNormal.z * lift,
  ];
  scratchQuaternion.setFromUnitVectors(FORWARD_Z, scratchNormal);
  const matrix = scratchMatrix.compose(
    scratchPosition.set(pivot[0], pivot[1], pivot[2]),
    scratchQuaternion,
    scratchScale.set(width, height, 1),
  );
  return { matrix, pivot };
}

interface ChibiGeometry {
  readonly geometry: THREE.BufferGeometry;
  readonly triangles: number;
}

/**
 * The blob seed. One geometry serves the whole crowd, so this is a constant
 * rather than per-NPC: the lumps are the plushie's *fabric*, and every
 * silhouette difference the cast has is a per-instance attribute instead.
 */
const NPC_BLOB_SEED = 41;

type LodLevel = 0 | 1 | 2;

interface LodDetail {
  readonly label: string;
  readonly head: readonly [number, number];
  readonly body: readonly [number, number];
  readonly ear: readonly [number, number];
  readonly limb: readonly [number, number];
  /** Eyes + muzzle: the minimum that still reads as a face. */
  readonly face: boolean;
  /** Blush, mouth, inner ear, tail, scarf, apron, satchel. */
  readonly trim: boolean;
  /** Headwear is the job cue (§10.2 rule 4), so it outlives the rest of the trim. */
  readonly headwear: boolean;
}

/**
 * Segment counts are chosen against §6.1's 22,000-triangle NPC allocation, not
 * for their own sake. Worst case with the desktop capacities and the 34-agent
 * render budget: 8x703x2 + 16x238x2 + 10x112 = 19,984.
 */
const LOD_DETAIL: Record<LodLevel, LodDetail> = {
  0: {
    label: 'npc-lod0',
    head: [12, 8],
    body: [10, 7],
    ear: [6, 5],
    limb: [6, 4],
    face: true,
    trim: true,
    headwear: true,
  },
  1: {
    label: 'npc-lod1',
    head: [8, 6],
    body: [7, 5],
    ear: [4, 3],
    limb: [4, 2],
    face: true,
    trim: false,
    headwear: true,
  },
  2: {
    label: 'npc-lod2',
    head: [6, 4],
    body: [6, 4],
    ear: [4, 2],
    limb: [3, 2],
    face: false,
    trim: false,
    headwear: false,
  },
};

/**
 * One townsperson, at one level of detail.
 *
 * Head and body are `createPlushieGeometry` — the SAME function `ChibiRig`
 * builds Bubu and Dudu from, with the same lump counts, cheek bulge, chin
 * flatten and beanbag floor clamp. That is the whole point of this pass: the
 * crowd used to be raw `SphereGeometry`, and a faceted 8x5 hexagon standing
 * next to a 56x42 lumpy blob is the single loudest "different game" tell,
 * louder than any proportion. Everything else here is `ChibiRig`'s own
 * placement arithmetic re-run against the townsperson spec above.
 */
function buildChibi(level: LodLevel): ChibiGeometry {
  const d = LOD_DETAIL[level];
  const acc = new PartAccumulator();
  const trash: THREE.BufferGeometry[] = [];
  const own = <T extends THREE.BufferGeometry>(geometry: T): T => {
    trash.push(geometry);
    return geometry;
  };
  const sphere = (w: number, h: number): THREE.SphereGeometry =>
    own(new THREE.SphereGeometry(0.5, w, h));
  const disc = (segments: number): THREE.CircleGeometry =>
    own(new THREE.CircleGeometry(0.5, segments));

  // --- Body: pear beanbag, flat-bottomed, hips wider than shoulders ---
  const bodyGeo = own(
    createPlushieGeometry({
      radius: BODY_RADIUS,
      scale: { x: 1, y: BODY_SEMI_Y / BODY_RADIUS, z: BODY.depth / BODY.width },
      lumps: BODY_LUMPS,
      amplitude: BODY_LUMP_AMPLITUDE,
      seed: NPC_BLOB_SEED,
      bulge: { latitude: BODY.widestLatitude, amplitude: BODY.bulge, sigma: 0.22 },
      bottomHemisphereYScale: 0.8,
      flattenBottom: 0.12,
      widthSegments: d.body[0],
      heightSegments: d.body[1],
    }),
  );
  acc.add(bodyGeo, place(0, P.bodyY, 0, 1, 1, 1), {
    motion: MOTION_TORSO,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.bodyY, 0],
  });

  // --- Head: the character IS the head. Sunk into the body, no neck. ---
  const headGeo = own(
    createPlushieGeometry({
      radius: HEAD_RADIUS,
      scale: { x: 1, y: HH, z: HEAD_DEPTH },
      lumps: HEAD_LUMPS,
      amplitude: HEAD_LUMP_AMPLITUDE,
      seed: NPC_BLOB_SEED + 1,
      bulge: HEAD_BULGE,
      capFlatten: CHIN_FLATTEN,
      widthSegments: d.head[0],
      heightSegments: d.head[1],
    }),
  );
  acc.add(headGeo, place(0, P.headY, 0, 1, 1, 1), {
    motion: MOTION_HEAD,
    side: 0,
    slot: SLOT_FUR,
    collapse: COLLAPSE_NONE,
    pivot: [0, P.headY, 0],
  });

  const earGeo = sphere(d.ear[0], d.ear[1]);
  const limbGeo = sphere(d.limb[0], d.limb[1]);

  for (const side of [-1, 1] as const) {
    // Ears at 10-and-2. The morph (shape, tilt) is per-instance — see `aEar`.
    acc.add(earGeo, place(side * P.earPivotX, P.earPivotY, 0, P.earD, P.earD, P.earD), {
      motion: MOTION_EAR,
      side,
      slot: SLOT_FUR,
      collapse: COLLAPSE_NONE,
      pivot: [side * P.earPivotX, P.earPivotY, 0],
    });

    if (d.trim) {
      // Inner ear. Placed deep enough in -z that it stays proud of the ear after
      // `aEar.z` (0.48-0.55) squashes both it and the ear it sits on.
      acc.add(
        disc(6),
        placeRot(side * P.earPivotX, P.earPivotY, -0.15, P.earD * 0.55, P.earD * 0.55, 1, Y_AXIS, Math.PI),
        {
          motion: MOTION_EAR,
          side,
          // Blush pink, unlit, and already excluded from the outline hull — an
          // inverted hull on a flat disc is a black smear.
          slot: SLOT_BLUSH,
          collapse: COLLAPSE_NONE,
          pivot: [side * P.earPivotX, P.earPivotY, 0],
        },
      );
    }

    // Plush nub arms: fat, short, splayed 42 degrees out-and-down from the
    // body's widest latitude, barely past the body line. The old NPC arm hung
    // straight down from above the shoulder line, which is the pose a doll
    // takes, not a Bubu. The shader swings these about the axis perpendicular
    // to the arm (see `npcTransform`), not world X — an arm at 42 degrees has
    // almost no moment arm about X.
    acc.add(
      limbGeo,
      placeRot(
        side * ARM_MID_X,
        ARM_MID_Y,
        0,
        ARM.radius * 2,
        ARM.length,
        ARM.radius * 2,
        Z_AXIS,
        -side * ARM_ANGLE,
      ),
      {
        motion: MOTION_ARM,
        side,
        slot: SLOT_FUR,
        collapse: COLLAPSE_NONE,
        pivot: [side * ARM_PIVOT_X, ARM_PIVOT_Y, 0],
      },
    );

    // Legs are barely-there nubs, flush with the floor — no separate foot. The
    // hip sits on the CENTRELINE (pivot x = 0) exactly as `ChibiRig`'s does, so
    // the swing is a clean yz arc and the nub keeps its own x offset.
    acc.add(
      limbGeo,
      placeRot(
        side * LEG.x,
        LEG_HALF * 0.92,
        0,
        LEG.radius * 2,
        LEG.length + LEG.radius * 2,
        LEG.radius * 2,
        Z_AXIS,
        side * THREE.MathUtils.degToRad(LEG.tiltDegrees),
      ),
      {
        motion: MOTION_LEG,
        side,
        slot: SLOT_FUR,
        collapse: COLLAPSE_NONE,
        pivot: [0, HIP_Y, 0],
      },
    );
  }

  if (d.trim) {
    // Ball tail, proud of the rump: the hip bulge plus the outline hull push the
    // body surface out past the ellipsoid, so anything tighter vanishes.
    acc.add(sphere(d.limb[0], d.limb[1]), place(0, P.tailY, P.tailZ, P.tailD, P.tailD, P.tailD * 0.82), {
      motion: MOTION_TORSO,
      side: 0,
      slot: SLOT_ACCENT,
      collapse: COLLAPSE_TAIL,
      pivot: [0, P.tailY, P.tailZ],
    });
  }

  if (d.face) {
    // Muzzle: a flat accent patch by default (Dudu's — anything that protrudes
    // reads as a snout on everyone), scaled into a bill or a snout per instance
    // by `aFlags.yz`. Sunk 0.012 into the skull so the round case is a patch.
    const muzzle = faceDecal(0, 0.61, 1, 1, -0.012);
    acc.add(limbGeo, place(muzzle.pivot[0], muzzle.pivot[1], muzzle.pivot[2], 0.26, 0.127, 0.16), {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_ACCENT,
      collapse: COLLAPSE_MUZZLE,
      pivot: muzzle.pivot,
    });

    // Eyes: `BUBU_SPEC`'s spacing (0.32) and latitude (0.59). A shade larger
    // than the hero's 0.075 because these are flat discs with no specular dot
    // to catch, and they have to read at 12 gu.
    for (const side of [-1, 1] as const) {
      const eye = faceDecal(side * 0.16, 0.59, 0.092, 0.103);
      acc.add(disc(7), eye.matrix, {
        motion: MOTION_HEAD,
        // THE EYE MARKER. `side` is dead data on a MOTION_HEAD vertex — the
        // shader only reads it in the ear / arm / leg branches — so it is free
        // here, and it is the only thing that distinguishes an eye from the
        // mouth rim below, which otherwise carries an identical tag. The blink
        // squash keys off `abs( side ) > 0.5`; do not zero this.
        side,
        slot: SLOT_LINE,
        collapse: COLLAPSE_NONE,
        pivot: eye.pivot,
      });
    }
  }

  if (d.trim) {
    // Every character has blush (§10.1).
    for (const side of [-1, 1] as const) {
      const blush = faceDecal(side * 0.29, 0.655, 0.15, 0.1154);
      acc.add(disc(6), blush.matrix, {
        motion: MOTION_HEAD,
        side: 0,
        slot: SLOT_BLUSH,
        collapse: COLLAPSE_NONE,
        pivot: blush.pivot,
      });
    }
    // Open lens mouth: espresso rim, berry fill. Lifted clear of the round
    // muzzle patch; a bill or a snout swallows it, which is what a bill does.
    const rim = faceDecal(0, 0.615, 0.066, 0.042, 0.032);
    acc.add(disc(7), rim.matrix, {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_LINE,
      collapse: COLLAPSE_NONE,
      pivot: rim.pivot,
    });
    const fill = faceDecal(0, 0.615, 0.052, 0.029, 0.036);
    acc.add(disc(6), fill.matrix, {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_MOUTH,
      collapse: COLLAPSE_NONE,
      pivot: fill.pivot,
    });
  }

  // Accessories (§10.2 rule 4). Never a bow tie — that is Bubu's, reserved.
  if (d.headwear) {
    acc.add(sphere(6, 3), place(0, CROWN_Y - 0.07, -0.01, 0.9, 0.3, 0.82), {
      motion: MOTION_HEAD,
      side: 0,
      slot: SLOT_ACCESSORY,
      collapse: COLLAPSE_HEADWEAR,
      pivot: [0, CROWN_Y - 0.07, -0.01],
    });
  }

  if (d.trim) {
    const panelGeo = own(new THREE.PlaneGeometry(1, 1));
    acc.add(sphere(6, 3), place(0, BODY_TOP - 0.09, 0, 0.78, 0.17, 0.7), {
      motion: MOTION_TORSO,
      side: 0,
      slot: SLOT_ACCESSORY,
      collapse: COLLAPSE_NECKWEAR,
      pivot: [0, BODY_TOP - 0.09, 0],
    });
    acc.add(panelGeo, place(0, P.bodyY - 0.02, -P.bodyRz - 0.035, 0.44, 0.46, 1), {
      motion: MOTION_TORSO,
      side: 0,
      slot: SLOT_ACCESSORY,
      collapse: COLLAPSE_PANEL_FRONT,
      pivot: [0, P.bodyY - 0.02, -P.bodyRz - 0.035],
    });
    // Sits below the tail so the two can co-occur.
    const satchel = place(0, P.bodyY - 0.09, P.bodyRz + 0.03, 0.34, 0.3, 1);
    satchel.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    acc.add(panelGeo, satchel, {
      motion: MOTION_TORSO,
      side: 0,
      slot: SLOT_ACCESSORY,
      collapse: COLLAPSE_PANEL_BACK,
      pivot: [0, P.bodyY - 0.09, P.bodyRz + 0.03],
    });
  }

  for (const geometry of trash) geometry.dispose();
  return { geometry: acc.build(d.label), triangles: acc.triangles };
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

/**
 * `ChibiRig`'s arm swing axis, `(-armAxis.y, armAxis.x, 0)`, with the per-side
 * factor left to the shader. Rotating a shoulder about world X barely moves an
 * arm that hangs 42 degrees out to the side — almost no moment arm; the axis
 * perpendicular to the arm within the xy plane gives the full arc and sweeps
 * the mitten cleanly fore/aft on both sides.
 */
const ARM_SWING_AXIS_X = (-ARM_AXIS_Y).toFixed(6);
const ARM_SWING_AXIS_Y = ARM_AXIS_X.toFixed(6);

/**
 * The hero's blink squash, inlined into GLSL so the two casts shut their eyes
 * by the same amount. `blink.ts` owns the numbers; interpolating them here
 * rather than adding three uniforms keeps them constant-folded and keeps the
 * NPC material's uniform block the static thing it is.
 */
const NPC_LID_FLOOR = LID_FLOOR.toFixed(4);
const NPC_LID_RANGE = (1 - LID_FLOOR).toFixed(4);
const NPC_LID_SPREAD = LID_SPREAD.toFixed(4);

const NPC_VERTEX_HEADER = /* glsl */ `
attribute vec4 aPart;      // motion, side, colourSlot, collapseGroup
attribute vec3 aPivot;
attribute vec4 aAnim;      // gaitPhase, stride (speed/12), sin(breathPhase), cadenceScale
attribute vec4 aColorPack;  // fur, accent, accessory, blush (packed sRGB bytes)
attribute vec4 aEar;       // scaleX, scaleY, scaleZ, tiltRadians
attribute vec4 aFlags;     // featureBits, muzzleScaleX, muzzleScaleZ, blinkLid (1 open .. 0 shut)
// Greeting wave, |aGreet| = 0 idle .. 1 mitten fully up. ZERO for every agent
// that is not mid-greeting, which is what makes the branch below a provable
// no-op for the other eighty-nine. The SIGN is the accessibility flag: negative
// means "held pose, no flap" (prefers-reduced-motion, the Calm setting, or a
// frozen capture) — the wave still happens, it just stops oscillating.
attribute float aGreet;

uniform vec3 uHeadPivot;
uniform vec3 uTorsoPivot;
uniform float uOutline;
uniform float uLinearize;
uniform float uOutlineWidthPx;
uniform float uPixelScale;
uniform float uHeroLine;
uniform float uLineCeiling;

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

// Rodrigues, for the splayed arm axis. \`axis\` must be unit length.
vec3 npcRotAxis( vec3 p, vec3 axis, float a ) {
  float s = sin( a );
  float c = cos( a );
  return p * c + cross( axis, p ) * s + axis * dot( axis, p ) * ( 1.0 - c );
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

  // Blink. \`faceDecal\` returns the decal's own centre as its pivot, so the eye
  // disc is already centred on the origin here and the lid is a plain squash of
  // p.y — no lid geometry, no second draw, and it costs one branch on a vertex
  // count that is a rounding error next to the body.
  //
  // Eyes are the only MOTION_HEAD + SLOT_LINE part tagged with a non-zero side
  // (see buildChibi); the mouth rim shares everything else and must NOT squash.
  if ( motion > 0.5 && motion < 1.5 && slot > 1.5 && slot < 2.5 && abs( side ) > 0.5 ) {
    float lid = aFlags.w;
    p.y *= ${NPC_LID_FLOOR} + ${NPC_LID_RANGE} * lid;
    p.x *= 1.0 + ${NPC_LID_SPREAD} * ( 1.0 - lid );
  }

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
    // radians( 1.6 + stride * 24 ). The resting droop this used to add is gone:
    // the 42-degree splay is baked into the geometry now, as the heroes have it.
    float a = -swing * side * ( 0.0279 + stride * 0.4189 ) + breath * 0.05;
    vec3 armAxis = vec3( ${ARM_SWING_AXIS_X}, side * ${ARM_SWING_AXIS_Y}, 0.0 );
    p = npcRotAxis( p, armAxis, a );
    n = npcRotAxis( n, armAxis, a );
    // One mitten goes up and waves back. Only the +side arm: a two-handed wave
    // reads as surrender, and one raised paw is what the heroes do on a sticker.
    // The gait clock never stops (its floor is 3 rad/s, see the phase integrator)
    // so a standing resident still has a clock to flap on.
    float greet = abs( aGreet );
    if ( greet > 0.001 && side > 0.0 ) {
      float flap = max( aGreet, 0.0 ) * sin( phase * 2.2 ) * 0.35;
      float lift = greet * 1.2 + flap;
      p = npcRotZ( p, lift );
      n = npcRotZ( n, lift );
    }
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
 * ART_BIBLE §4.4: inverted hull on the SAME BufferGeometry, BackSide.
 *
 * The floor is `CharacterRig`'s own `LINE` (0.02 world units, ~0.02 x head width),
 * NOT a screen-space minimum: up close a townsperson must be inked with literally
 * the same stroke as Bubu and Dudu, and a screen-constant 0.8 px works out ~4x
 * thinner than the heroes' at the follow distance. Past ~18 gu the screen-space
 * term takes over so distant silhouettes keep a readable edge, and the ceiling
 * stops a far NPC growing a halo.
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
mvPosition.xyz += npcViewNormal * clamp( uOutlineWidthPx * uPixelScale * npcDepth, uHeroLine, uLineCeiling );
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
  uHeroLine: { value: number };
  uLineCeiling: { value: number };
}

function createUniforms(outline: boolean): NpcUniforms {
  return {
    uHeadPivot: { value: new THREE.Vector3(...P.headPivot) },
    uTorsoPivot: { value: new THREE.Vector3(...P.torsoPivot) },
    uOutline: { value: outline ? 1 : 0 },
    uLinearize: { value: THREE.ColorManagement.enabled ? 1 : 0 },
    // The far-field weight, imported rather than copied so the townsfolk can
    // never drift off the world line; `uHeroLine` governs everything closer.
    uOutlineWidthPx: { value: DEFAULT_OUTLINE_WIDTH_PX },
    uPixelScale: { value: pixelScaleFor(52, 720) },
    uHeroLine: { value: HERO_LINE },
    uLineCeiling: { value: NPC_LINE_CEILING },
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
  readonly greet: THREE.InstancedBufferAttribute;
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
  // Zero-filled, and only a greeting resident ever writes anything else — the
  // outline hull shares this BufferGeometry, so the raised mitten is inked for
  // free rather than needing a second attribute on a second geometry.
  const greet = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
  anim.setUsage(THREE.DynamicDrawUsage);
  colors.setUsage(THREE.DynamicDrawUsage);
  ear.setUsage(THREE.DynamicDrawUsage);
  flags.setUsage(THREE.DynamicDrawUsage);
  greet.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAnim', anim);
  geometry.setAttribute('aColorPack', colors);
  geometry.setAttribute('aEar', ear);
  geometry.setAttribute('aFlags', flags);
  geometry.setAttribute('aGreet', greet);

  const bodyMaterial = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: ramp, fog: true });
  bodyMaterial.name = `${label}-body`;
  patchBody(bodyMaterial, createUniforms(false), `npc-body-v3`);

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
    patchOutline(outlineMaterial, createUniforms(true), `npc-outline-v3`);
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
    greet,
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

/**
 * Per-instance muzzle scale (x, z) against the flat base patch. `round` stays
 * nearly flat — a protruding round muzzle reads as a snout on every species.
 */
const MUZZLE_SHAPE: Record<string, readonly [number, number]> = {
  none: [1, 1],
  round: [1, 0.34],
  bill: [1.35, 1.3],
  snout: [0.78, 1],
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
  // Three tiers, three LODs: detail is spent where the player actually looks.
  // T0 (<12 gu) is a handful of agents and gets the full plushie; T1 (12-40 gu)
  // is most of what is on screen and keeps eyes, muzzle, hat and its outline;
  // T2 (40-90 gu) is silhouette only.
  const lod0Capacity = mobile ? 4 : 8;
  const lod1Capacity = mobile ? 10 : 16;
  const lod2Capacity = mobile ? 8 : 18;

  const group = new THREE.Group();
  group.name = 'npcs';
  group.matrixAutoUpdate = false;
  group.updateMatrix();

  const ramp = createToonRamp();
  // LOD0 is inked on BOTH tiers: it is at most 4 agents on mobile, and they are
  // the ones standing next to the player, where an un-inked townsfolk next to an
  // inked Bubu is the one place the cartoon line visibly breaks. LOD1 stays
  // desktop-only — it is 10 more instances for a line that is already a
  // mid-ground detail, and the mobile triangle row is the tight one.
  const lod0 = createBatch(buildChibi(0), lod0Capacity, ramp, true, 'npc-lod0');
  const lod1 = createBatch(buildChibi(1), lod1Capacity, ramp, !mobile, 'npc-lod1');
  const lod2 = createBatch(buildChibi(2), lod2Capacity, ramp, false, 'npc-lod2');
  for (const batch of [lod0, lod1, lod2]) {
    group.add(batch.mesh);
    if (batch.outline) group.add(batch.outline);
  }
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
    named: 0,
    namedRendered: 0,
    greeting: 0,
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
      // Distance still accumulates across an unstandable node — skipping it must
      // not reset the cadence, only veto this one as a spawn point. A run walks
      // straight over the mouth of every side street, and those nodes are in the
      // carriageway; the population would otherwise start the game in traffic.
      if (!nav.isStandable(node)) continue;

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

  /** Sidewalk node nearest a world point that a townsperson may actually stand on. */
  function standableNodeAt(x: number, z: number): number {
    return nav.nearestStandable(nav.nearestNode(x, z));
  }

  /**
   * Seat the authored cast at their venues, before the crowd exists.
   *
   * Order matters twice over: they take the door-apron nodes they belong at
   * rather than whatever the §3 cadence walk happens to leave free, and they own
   * the low agent indices, so a resident is never the agent that falls off the
   * end of the population budget.
   */
  function seatResidents(): void {
    const specs = options.residents;
    if (!specs) return;
    for (const spec of specs) {
      const seat = spec.seat;
      const home = seat ? standableNodeAt(seat.door.x, seat.door.z) : 0;
      const work = seat?.work ? standableNodeAt(seat.work.x, seat.work.z) : home;
      const social = seat?.social ? standableNodeAt(seat.social.x, seat.social.z) : work;
      const npc = new Npc({ ...spec, homeNode: home, workNode: work, socialNode: social });
      npc.x = nav.graph.nodes[home * 2];
      npc.z = nav.graph.nodes[home * 2 + 1];
      npc.y = ground(npc.x, npc.z) + 0.06;
      // No lateral jitter: she stands where her shop is, not 1.15 gu off it.
      npc.lateral = 0;
      npc.gaitPhase = (spec.id % 7) * 0.9;
      npc.breathPhase = (spec.id % 5) * 1.25;
      // Offset well clear of the crowd's 0..89 so no resident shares a blink
      // beat with the stranger standing next to her.
      npc.blinkPhase = blinkPhase(1000 + agents.length);
      // The apron carries the direction you leave the shop in — which is the way
      // she should be looking, rather than back at her own door.
      npc.heading = seat?.face ?? 0;
      npc.speed = 0;
      npc.velocityX = 0;
      npc.velocityZ = 0;
      npc.activity = 'idle';
      agents.push(npc);
      residents.push(npc);
      brains.push(createSeededRandom((NPC_STREAM_OFFSET + spec.id * 7919) >>> 0));
      archetypes.add(archetypeKey(npc.appearance));
    }
  }

  function populate(rng: Rng, specs?: readonly NpcSpec[]): void {
    agents.length = 0;
    brains.length = 0;
    archetypes.clear();
    residents.length = 0;

    seatResidents();

    const nodes = spawnPoints(rng, population);
    // The cast counts against the population, so seating eight residents costs
    // eight strangers rather than adding eight agents to every budget row.
    const room = Math.max(0, population - agents.length);
    const count = Math.min(specs ? specs.length : nodes.length, nodes.length, room);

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
      // Not `rng()`: the golden-ratio stride spreads consecutive indices as far
      // apart as possible, and neighbours on a pavement are almost always
      // consecutive indices. A uniform draw would occasionally seat two people
      // on the same bench blinking in lockstep, which reads as a bug.
      npc.blinkPhase = blinkPhase(i);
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
        // A resident's social mark is her own venue's queue/easel anchor; the
        // crowd searches for one. Both still go through `nearestStandable` below.
        goal = npc.spec.socialNode !== undefined && npc.spec.socialNode >= 0
          ? npc.spec.socialNode
          : anchorNode(npc, rng);
        break;
      default:
        goal = nav.wanderTarget(npc.x, npc.z, 55, rng);
        break;
    }
    if (goal < 0) goal = nav.wanderTarget(npc.x, npc.z, 45, rng);

    // Last line of defence for the goal. `wanderTarget` already snaps, but `home`,
    // `work` and an anchor's nearest node all arrive here unfiltered, and a path
    // that ENDS on a crossing node ends with a townsperson standing in the road.
    goal = nav.nearestStandable(goal);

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
      // Unreachable (disconnected run); loiter instead of freezing — but only
      // where loitering is safe. Mid-carriageway this would park somebody in a
      // travel lane indefinitely, so there we walk to the kerb instead and let
      // the next arrival re-roll.
      if (retreatToKerb(npc)) return;
      npc.activity = 'idle';
      npc.activityTimer = 2 + rng() * 4;
    } else {
      npc.activity = entry.activity === 'sit' ? 'idle' : 'walk';
    }
  }

  /**
   * If `npc` is standing on a carriageway, send it to the nearest kerb and return
   * true. Otherwise leave it alone and return false.
   *
   * Tested on the NPC's POSITION, not on its nearest node: `npc.lateral` offsets
   * it by up to 1.15 gu off the centre line and it can halt part-way along an
   * edge, so the node it is nearest to can be standable while the agent itself is
   * over the asphalt.
   */
  function retreatToKerb(npc: Npc): boolean {
    if (pedestrianSafeAt(npc.x, npc.z)) return false;
    const kerb = nav.nearestStandable(nav.nearestNode(npc.x, npc.z));
    const written = nav.route(nav.nearestNode(npc.x, npc.z), kerb, npc.path);
    npc.setPath(written);
    npc.goalNode = kerb;
    npc.crossing = false;
    npc.crossingWait = 0;
    npc.activityTimer = 0;
    npc.activity = 'walk';
    return written > 0;
  }

  /** Prefer a real anchor (bench, stall, plaza rim) when one has been registered. */
  function anchorNode(npc: Npc, rng: Rng): number {
    const registry = options.anchors;
    if (!registry) return nav.wanderTarget(npc.x, npc.z, 60, rng);
    anchorScratch.length = 0;
    const found = registry.query('social', npc.x, npc.z, 80, anchorScratch);
    if (found <= 0) return nav.wanderTarget(npc.x, npc.z, 60, rng);
    const handle = anchorScratch[Math.floor(rng() * found) % found];
    return nav.nearestStandable(nav.nearestNode(handle.x, handle.z));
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
      //
      // The roll is drawn UNCONDITIONALLY, before the safety test, so that
      // vetoing a stop cannot re-phase this agent's rng stream and change every
      // later decision it makes. Same discipline as the scatter gate.
      const roll = rng();
      const linger = 3 + rng() * 7;
      if (roll < 0.22 && !retreatToKerb(npc)) {
        npc.activity = roll < 0.1 ? 'chat' : 'browse';
        npc.activityTimer = linger;
      } else if (roll >= 0.22) {
        assignDestination(npc, rng, hour);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Greeting
  //
  // The whole feature, in one state machine: walk up to a resident and she stops,
  // turns to look at you, bobs once and puffs a heart. Three rules shape it, and
  // all three come from the kids-UX charter rather than from the renderer:
  //
  //   - It must never read as rejection (GAME_DESIGN §12). The cooldown suppresses
  //     the REPEAT bob and squeak only; while you are stood in front of her she
  //     keeps facing you and holds a soft idle, every time, forever.
  //   - It must be legible with the sound off (§12.7). The turn, the raised
  //     mitten and the heart puff carry it; the squeak is a bonus, never the
  //     message.
  //   - It must not park her in traffic (§0). Every start is gated on
  //     `pedestrianSafeAt`, and a vetoed start walks her to the kerb instead.
  // -------------------------------------------------------------------------

  /** She notices you inside this. About two shopfronts of pavement. */
  const GREET_RADIUS = 6.5;
  /** Seconds of bob + wave. */
  const GREET_DURATION = 1.4;
  /** Seconds before the bob and squeak may repeat. The LOOK never cools down. */
  const GREET_COOLDOWN = 12;
  /** rad/s. Slower than `TURN_RATE` — a townsperson turns to look, she doesn't snap. */
  const GREET_TURN_RATE = 4.2;
  const GREET_BOB = 0.06;

  const residents: Npc[] = [];
  /** Residents whose greeting BEGAN this frame; drained by the integrator. */
  const greetStarts: Npc[] = [];
  let calmMotion = false;

  function easeHeadingTo(npc: Npc, target: number, delta: number): void {
    // Under Calm (or a frozen capture) she still ends up facing the player —
    // she just gets there without the turn being animated. §12.7 asks for the
    // motion removed, not the greeting.
    if (calmMotion) {
      npc.heading = target;
      return;
    }
    let diff = target - npc.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const step = GREET_TURN_RATE * delta;
    npc.heading += THREE.MathUtils.clamp(diff, -step, step);
  }

  function startGreeting(index: number): boolean {
    const npc = agents[index];
    const rng = brains[index];
    // Both draws happen on BOTH paths, before the safety test, so vetoing a
    // greeting cannot re-phase this resident's stream and change every later
    // decision she makes. Same discipline as `tickBrain`'s scatter gate.
    const jitter = rng();
    const retry = rng();
    if (!pedestrianSafeAt(npc.x, npc.z)) {
      retreatToKerb(npc);
      // Not the full cooldown: she was interrupted, not answered. She will greet
      // from the kerb a moment later, which is the no-rejection rule.
      npc.greetCooldown = 1 + retry * 1.5;
      return false;
    }
    npc.greetTimer = GREET_DURATION * (0.92 + jitter * 0.16);
    npc.greetCooldown = GREET_COOLDOWN;
    greetStarts.push(npc);
    return true;
  }

  /**
   * One resident's frame of greeting. Runs after the brain and after
   * `faceVelocity`, so the look-at wins the frame it is engaged.
   */
  function tickGreeting(index: number, delta: number, playerX: number, playerZ: number): void {
    const npc = agents[index];
    if (npc.greetCooldown > 0) npc.greetCooldown -= delta;
    if (npc.greetTimer > 0) npc.greetTimer = Math.max(0, npc.greetTimer - delta);

    const near = Math.hypot(npc.x - playerX, npc.z - playerZ) <= GREET_RADIUS;
    if (near && npc.greetTimer <= 0 && npc.greetCooldown <= 0) startGreeting(index);
    if (!near && npc.greetTimer <= 0) return;

    npc.greetHeading = Math.atan2(-(playerX - npc.x), -(playerZ - npc.z));
    easeHeadingTo(npc, npc.greetHeading, delta);

    // Held still by topping up the activity timer rather than by pinning the
    // speed: `tickBrain` then eases her to a halt through the same `decelerate`
    // everybody else stops with, and resumes her schedule the moment you leave.
    npc.activity = 'idle';
    npc.activityTimer = Math.max(npc.activityTimer, 0.25);

    if (npc.greetTimer > 0 && !calmMotion) {
      const t = 1 - npc.greetTimer / GREET_DURATION;
      // One bob, enveloped so it starts and ends on the ground rather than
      // snapping down when the timer runs out.
      npc.y += Math.sin(t * Math.PI * 2) * Math.sin(t * Math.PI) * GREET_BOB;
    }
  }

  /** |aGreet| for this frame: ramp in, hold, ease out. 0 when not greeting. */
  function greetPose(npc: Npc): number {
    if (npc.greetTimer <= 0) return 0;
    const remaining = npc.greetTimer;
    const elapsed = GREET_DURATION - remaining;
    return THREE.MathUtils.clamp(Math.min(elapsed / 0.22, remaining / 0.3), 0, 1);
  }

  /** See `NpcSystem.greetNear` — the Wave button's reach, not the normal path. */
  function greetNear(x: number, z: number, radius: number): number {
    let began = 0;
    for (let i = 0; i < agents.length; i += 1) {
      const npc = agents[i];
      if (!npc.spec.resident) continue;
      // Mid-greeting residents are already answering; nothing new begins.
      if (npc.greetTimer > 0) continue;
      if (Math.hypot(npc.x - x, npc.z - z) > radius) continue;
      if (startGreeting(i)) began += 1;
    }
    return began;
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
    flags[slot * 4 + 3] = blinkLid(npc.blinkClock, npc.blinkPhase);

    // Negative = held pose, no flap: the Calm setting, `prefers-reduced-motion`,
    // and the capture freeze all land here.
    const pose = greetPose(npc);
    (batch.greet.array as Float32Array)[slot] =
      calmMotion || reducedMotion ? -pose : pose;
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
    batch.greet.needsUpdate = true;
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
  const midCandidates: number[] = [];
  const farCandidates: number[] = [];

  function update(ctx: NpcFrameContext): void {
    const hour = ctx.hour ?? 12;
    const reducedMotion = ctx.reducedMotion ?? false;
    const delta = ctx.paused ? 0 : ctx.delta;
    calmMotion = (ctx.calm ?? false) || reducedMotion;

    ctx.camera.updateMatrixWorld();
    scratchCameraPosition.setFromMatrixPosition(ctx.camera.matrixWorld);
    scratchProjection.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse);
    scratchFrustum.setFromProjectionMatrix(scratchProjection);

    tierCounts[0] = 0;
    tierCounts[1] = 0;
    tierCounts[2] = 0;
    tierCounts[3] = 0;
    nearCandidates.length = 0;
    midCandidates.length = 0;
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
          // After the brain and after `faceVelocity`: an engaged resident's
          // look-at has to win the frame, and `faceVelocity` early-returns below
          // 0.05 speed anyway, so the two never fight for long.
          if (npc.spec.resident) tickGreeting(i, delta, ctx.playerX, ctx.playerZ);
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
        // Blink runs on wall-clock, not on distance covered: a townsperson
        // standing at a shop window blinks at the same rate as one hurrying past.
        // The lid itself is evaluated in the packer, not here, so the test-hook
        // override lands on a frozen frame too.
        npc.blinkClock += delta;
      }

      if (tier === 0) nearCandidates.push(i);
      else if (tier === 1) midCandidates.push(i);
      else if (tier === 2) farCandidates.push(i);
    }

    if (delta > 0 && activeIndices.length > 0) {
      applySeparation(agents, activeIndices, grid, delta);
      for (const index of activeIndices) {
        avoidPoint(agents[index], ctx.playerX, ctx.playerZ, 0.7, delta);
      }
    }

    // Residents sort ahead of the crowd inside their tier (`NpcDiagnostics.
    // namedRendered`): the render budget drops strangers before it drops the cast.
    const residentsFirst = (a: number, b: number) =>
      (agents[b].spec.resident ? 1 : 0) - (agents[a].spec.resident ? 1 : 0) ||
      agents[a].distanceToCamera - agents[b].distanceToCamera;
    nearCandidates.sort(residentsFirst);
    midCandidates.sort(residentsFirst);
    farCandidates.sort(residentsFirst);

    const nearCount = Math.min(nearCandidates.length, lod0.capacity, renderBudget);
    const midCount = Math.min(midCandidates.length, lod1.capacity, Math.max(0, renderBudget - nearCount));
    const farCount = Math.min(
      farCandidates.length,
      lod2.capacity,
      Math.max(0, renderBudget - nearCount - midCount),
    );

    let namedRendered = 0;
    for (let slot = 0; slot < nearCount; slot += 1) {
      const npc = agents[nearCandidates[slot]];
      npc.slot = slot;
      if (npc.spec.resident) namedRendered += 1;
      writeInstance(lod0, slot, npc, reducedMotion);
    }
    for (let slot = 0; slot < midCount; slot += 1) {
      const npc = agents[midCandidates[slot]];
      npc.slot = slot;
      if (npc.spec.resident) namedRendered += 1;
      writeInstance(lod1, slot, npc, reducedMotion);
    }
    for (let slot = 0; slot < farCount; slot += 1) {
      const npc = agents[farCandidates[slot]];
      npc.slot = slot;
      if (npc.spec.resident) namedRendered += 1;
      writeInstance(lod2, slot, npc, reducedMotion);
    }
    commit(lod0, nearCount);
    commit(lod1, midCount);
    commit(lod2, farCount);

    let drawCalls = 0;
    let triangles = 0;
    for (const [batch, count] of [
      [lod0, nearCount],
      [lod1, midCount],
      [lod2, farCount],
    ] as const) {
      if (count === 0) continue;
      drawCalls += batch.outline ? 2 : 1;
      triangles += count * batch.trianglesPerInstance * (batch.outline ? 2 : 1);
    }

    let waiting = 0;
    let greeting = 0;
    for (const npc of agents) {
      if (npc.crossingWait > 0) waiting += 1;
      if (npc.spec.resident && npc.greetTimer > 0) greeting += 1;
    }

    diagnostics = {
      simulated: agents.length,
      rendered: nearCount + midCount + farCount,
      named: residents.length,
      namedRendered,
      greeting,
      drawCalls,
      triangles,
      tierCounts: [tierCounts[0], tierCounts[1], tierCounts[2], tierCounts[3]],
      archetypes: archetypes.size,
      waiting,
    };
  }

  function dispose(): void {
    group.removeFromParent();
    for (const batch of [lod0, lod1, lod2]) {
      batch.mesh.geometry.dispose();
      (batch.mesh.material as THREE.Material).dispose();
      batch.mesh.dispose();
      if (batch.outline) {
        (batch.outline.material as THREE.Material).dispose();
        batch.outline.dispose();
      }
    }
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
    greetNear,
    residents,
    diagnostics: () => diagnostics,
    dispose,
  };

  // Populate immediately from the supplied stream so the system is usable the
  // frame it is constructed; the integrator may re-`populate` with its own specs.
  populate(options.rng ?? createSeededRandom(((options.seed ?? 1337) + NPC_STREAM_OFFSET) >>> 0));
  return system;
}

/** Exposed for the inspector: how many triangles one townsperson costs per LOD. */
export function npcGeometryCost(): { lod0: number; lod1: number; lod2: number } {
  const levels = ([0, 1, 2] as const).map((level) => buildChibi(level));
  const cost = { lod0: levels[0].triangles, lod1: levels[1].triangles, lod2: levels[2].triangles };
  for (const level of levels) level.geometry.dispose();
  return cost;
}
