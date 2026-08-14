import * as THREE from 'three';
import { applyCuteGrade } from './AssetLibrary';
import {
  CROSSWALK_DEPTH,
  roadProfile,
  type RoadEdge,
  type RoadIntersection,
  type RoadNetwork,
  type RoadClass,
  type RoadJoint,
  type Vec2,
} from './RoadNetwork';
import { heightAt } from './worldMap';

/**
 * The road surface: carriageway, curb, sidewalk and paint, lofted along the
 * graph in [RoadNetwork.ts](./RoadNetwork.ts).
 *
 * THE FOUR THINGS THIS FILE HAS TO GET RIGHT
 * ==========================================
 *
 * **1. Cross-section.** Every class is built to its §2.2 profile, not to a
 * fudge factor: `street` is 10.80 of carriageway between 0.15 curbs, then 3.60
 * of sidewalk each side, 18.00 façade to façade. The curb is a real step —
 * vertical 0.11 face, 0.04 chamfer, top at 0.15 — which is under half the
 * character controller's 0.35 step-up (§1.5), so a chibi walks onto the
 * sidewalk without a hitch and the silhouette still catches a rim highlight.
 *
 * **2. Intersections.** Two ribbons crossing at 90° means two coplanar quads
 * fighting for the same depth values. Instead of biasing that away, the overlap
 * is *removed*: `RoadNetwork.spans()` trims every leg back to its corner-arc
 * tangent point and `buildDeck()` fills the hole with one polygon whose
 * boundary is the ribbon ends joined by quadratic-Bezier curb returns. No two
 * surfaces in the road system ever share ground, so the intersection is correct
 * at any depth precision and from any distance.
 *
 * **3. Paint.** One merged mesh, `MeshBasicMaterial` (§1.8: never shade a
 * sticker), at `heightAt + 0.03 + 0.012` with `polygonOffset(-2, -4)` and
 * `renderOrder = 1` — the full §2.3 depth stack. Paint quads sample the same
 * `heightAt` the ribbon does, so the 0.012 gap is constant along the road
 * instead of being eaten by terrain slope. The intersection law is enforced
 * geometrically: longitudinal paint is generated per SPAN, and a span begins
 * outside the intersection box by construction, then is clipped a further
 * `crosswalk + stop bar` back so the last thing before a junction is a stop bar
 * and never a centre line.
 *
 * **4. Draw calls.** Four merged meshes for the entire town: asphalt, curb,
 * sidewalk, paint. Vertex colours, no textures, no per-block chunking.
 */

export type GroundSampler = (x: number, z: number) => number;

/** Legacy `World.adopt` collider shape (`src/physics/ColliderWorld.ts` is not landed). */
export type RoadCollider = { x: number; z: number; radius: number };

export interface RoadMeshOptions {
  /** Defaults to `worldMap.heightAt` — the same sampler the terrain mesh uses. */
  readonly ground?: GroundSampler;
  /** §1.6: ribbon surface above the terrain sample. MUST be 0.03. */
  readonly surfaceOffset?: number;
  /** §1.6: paint above the ribbon. MUST be 0.012. */
  readonly paintOffset?: number;
  /** Longitudinal sample spacing in world units; the terrain grid is 4.00. */
  readonly sampleSpacing?: number;
}

export interface RoadMeshOutput {
  readonly group: THREE.Group;
  readonly meshes: readonly THREE.Mesh[];
  /** Curbs need none: a 0.15 lip is auto-cleared by the 0.35 step-up (§1.5). */
  readonly colliders: readonly RoadCollider[];
  readonly triangles: number;
  readonly drawCalls: number;
  readonly spans: number;
  readonly intersections: number;
  readonly crosswalks: number;
}

// ---------------------------------------------------------------------------
// Palette (ART_BIBLE §6 — every hex below is on the 24-swatch list or a shade)
// ---------------------------------------------------------------------------

/** Warm Slate — the only grey-family surface the palette allows, asphalt only. */
// Warm slate, deliberately near-neutral with R > G > B. The previous values
// (0x7b7382 / 0x847c91 / 0x6d6675) were violet-leaning, and the cute grade's
// `uSatBoost 1.45` multiplies whatever hue it is handed: on screen the
// carriageway came out periwinkle, which is the single largest block of colour
// in a city frame and dragged the whole district cold. Keeping a hair of warmth
// instead means the boost lands on grey rather than lilac.
const ASPHALT = 0x7e7a76;
const ASPHALT_EDGE = 0x8a847f;
const ASPHALT_DEEP = 0x6f6a66;
/** Warm Sand and its shades: sidewalk field, joint line, curb face. */
const SIDEWALK = 0xede0c6;
const SIDEWALK_JOINT = 0xe2d3b6;
const CURB_FACE = 0xd9c9aa;
/** Cloud Cream tint on the bullnose — §3.2 wants the chamfer to catch a highlight. */
const CURB_TOP = 0xf6ecda;
/** Cloud Cream and Butter Yellow, taken down ~15% because paint renders unlit. */
const PAINT_WHITE = 0xe9e1d3;
const PAINT_YELLOW = 0xefc95c;
/** Cute Grass and Deep Leaf: the boulevard median is planted, not paved (§2.2). */
const MEDIAN_TOP = 0x8cd264;
const MEDIAN_EDGE = 0x4f9e44;

// ---------------------------------------------------------------------------
// Cross-sections (§2.1 / §2.2)
// ---------------------------------------------------------------------------

type Layer = 'asphalt' | 'curb' | 'sidewalk';

interface ProfilePoint {
  /** Lateral offset from the centre line; +u is to the LEFT of travel. */
  readonly u: number;
  /** Height above the ribbon surface. */
  readonly y: number;
}

interface ProfileStrip {
  readonly a: number;
  readonly b: number;
  readonly layer: Layer;
  readonly color: number;
  /** Reference direction for facing, in the (lateral, up) frame. */
  readonly refU: number;
  readonly refY: number;
}

interface Section {
  readonly points: readonly ProfilePoint[];
  readonly strips: readonly ProfileStrip[];
  readonly halfWidth: number;
}

/** §2.4: 0.15 curb = 0.11 vertical face + 0.04 chamfer. */
const CURB_HEIGHT = 0.15;
const CURB_CHAMFER = 0.04;
/** The ribbon's outer skirt, dropped below the terrain so no slab edge floats. */
const APRON_WIDTH = 0.35;
const APRON_DROP = -0.09;

/**
 * Kerbed cross-section, built outer-in so a `median` band can be spliced into
 * the middle without a second copy of the sidewalk half.
 *
 * With `median = 0` this emits exactly the 15 points and 14 strips it always
 * did. With `median > 0` the flat `u = 0` centre is replaced by a raised
 * planted island — its own kerb face and chamfer either side, grass on top —
 * and the carriageway becomes two one-way halves of `(halfWidth - median/2)`.
 * That is the whole geometric difference between an arterial and a wide street,
 * and it is what makes the boulevard legible from the ground.
 */
function curbedSection(halfWidth: number, sidewalk: number, median = 0): Section {
  const w = halfWidth;
  const chamferTop = w + CURB_CHAMFER;
  const lot = w + sidewalk;
  const mid = (chamferTop + lot) * 0.5;
  const points: ProfilePoint[] = [
    { u: -(lot + APRON_WIDTH), y: APRON_DROP },
    { u: -lot, y: CURB_HEIGHT },
    { u: -mid, y: CURB_HEIGHT },
    { u: -chamferTop, y: CURB_HEIGHT },
    { u: -w, y: CURB_HEIGHT - CURB_CHAMFER },
    { u: -w, y: 0 },
  ];
  const strips: ProfileStrip[] = [
    { a: 0, b: 1, layer: 'sidewalk', color: SIDEWALK_JOINT, refU: -1, refY: 0.5 },
    { a: 1, b: 2, layer: 'sidewalk', color: SIDEWALK_JOINT, refU: 0, refY: 1 },
    { a: 2, b: 3, layer: 'sidewalk', color: SIDEWALK, refU: 0, refY: 1 },
    { a: 3, b: 4, layer: 'curb', color: CURB_TOP, refU: -0.6, refY: 1 },
    { a: 4, b: 5, layer: 'curb', color: CURB_FACE, refU: -1, refY: 0.08 },
  ];

  /** Appends a point and returns its index, so the strip list stays declarative. */
  const at = (u: number, y: number): number => points.push({ u, y }) - 1;
  const strip = (a: number, b: number, layer: Layer, color: number, refU: number, refY: number) => {
    strips.push({ a, b, layer, color, refU, refY });
  };

  let last = 5;
  if (median > 0) {
    const hm = median * 0.5;
    const crown = hm - CURB_CHAMFER;
    const lane = (w + hm) * 0.5;
    strip(last, (last = at(-lane, 0)), 'asphalt', ASPHALT_EDGE, 0, 1);
    strip(last, (last = at(-hm, 0)), 'asphalt', ASPHALT, 0, 1);
    // Outward for an ISLAND is away from u = 0 — the reverse of the outer kerbs,
    // whose solid side is the sidewalk. Both faces here look at moving traffic.
    strip(last, (last = at(-hm, CURB_HEIGHT - CURB_CHAMFER)), 'curb', CURB_FACE, -1, 0.08);
    strip(last, (last = at(-crown, CURB_HEIGHT)), 'curb', CURB_TOP, -0.6, 1);
    strip(last, (last = at(-crown * 0.4, CURB_HEIGHT)), 'sidewalk', MEDIAN_EDGE, 0, 1);
    strip(last, (last = at(crown * 0.4, CURB_HEIGHT)), 'sidewalk', MEDIAN_TOP, 0, 1);
    strip(last, (last = at(crown, CURB_HEIGHT)), 'sidewalk', MEDIAN_EDGE, 0, 1);
    strip(last, (last = at(hm, CURB_HEIGHT - CURB_CHAMFER)), 'curb', CURB_TOP, 0.6, 1);
    strip(last, (last = at(hm, 0)), 'curb', CURB_FACE, 1, 0.08);
    strip(last, (last = at(lane, 0)), 'asphalt', ASPHALT, 0, 1);
    strip(last, (last = at(w, 0)), 'asphalt', ASPHALT_EDGE, 0, 1);
  } else {
    strip(last, (last = at(-w * 0.5, 0)), 'asphalt', ASPHALT_EDGE, 0, 1);
    strip(last, (last = at(0, 0)), 'asphalt', ASPHALT, 0, 1);
    strip(last, (last = at(w * 0.5, 0)), 'asphalt', ASPHALT, 0, 1);
    strip(last, (last = at(w, 0)), 'asphalt', ASPHALT_EDGE, 0, 1);
  }

  strip(last, (last = at(w, CURB_HEIGHT - CURB_CHAMFER)), 'curb', CURB_FACE, 1, 0.08);
  strip(last, (last = at(chamferTop, CURB_HEIGHT)), 'curb', CURB_TOP, 0.6, 1);
  strip(last, (last = at(mid, CURB_HEIGHT)), 'sidewalk', SIDEWALK, 0, 1);
  strip(last, (last = at(lot, CURB_HEIGHT)), 'sidewalk', SIDEWALK_JOINT, 0, 1);
  strip(last, at(lot + APRON_WIDTH, APRON_DROP), 'sidewalk', SIDEWALK_JOINT, 1, 0.5);

  return { points, strips, halfWidth: w };
}

/** No curb: shoulders feather into a verge instead of stepping up. */
function openSection(halfWidth: number): Section {
  const w = halfWidth;
  const skirt = w + 0.5;
  const points: ProfilePoint[] = [
    { u: -skirt, y: APRON_DROP },
    { u: -w, y: 0 },
    { u: -w * 0.5, y: 0 },
    { u: 0, y: 0 },
    { u: w * 0.5, y: 0 },
    { u: w, y: 0 },
    { u: skirt, y: APRON_DROP },
  ];
  const strips: ProfileStrip[] = [
    { a: 0, b: 1, layer: 'asphalt', color: ASPHALT_DEEP, refU: -1, refY: 0.5 },
    { a: 1, b: 2, layer: 'asphalt', color: ASPHALT_EDGE, refU: 0, refY: 1 },
    { a: 2, b: 3, layer: 'asphalt', color: ASPHALT, refU: 0, refY: 1 },
    { a: 3, b: 4, layer: 'asphalt', color: ASPHALT, refU: 0, refY: 1 },
    { a: 4, b: 5, layer: 'asphalt', color: ASPHALT_EDGE, refU: 0, refY: 1 },
    { a: 5, b: 6, layer: 'asphalt', color: ASPHALT_DEEP, refU: 1, refY: 0.5 },
  ];
  return { points, strips, halfWidth: w };
}

const sectionCache = new Map<RoadClass, Section>();

function sectionFor(cls: RoadClass): Section {
  const cached = sectionCache.get(cls);
  if (cached) return cached;
  const profile = roadProfile(cls);
  let sidewalk = 0;
  let median = 0;
  for (const b of profile.bands) {
    if (b.kind === 'sidewalk') sidewalk = b.width;
    // The median is the one band that is inside the carriageway rather than
    // beside it, so it has to be lofted, not just measured. Before this it was
    // silently dropped and a boulevard rendered as one 15.00 sheet of asphalt.
    if (b.kind === 'median') median = b.width;
  }
  // `path` has no carriageway at all (§2.2 leaves the column blank): loft the
  // walking surface as a kerbless ribbon of sidewalk width instead.
  const half = profile.carriageway > 0 ? profile.carriageway / 2 : sidewalk / 2;
  const built =
    profile.curbHeight > 0 ? curbedSection(half, sidewalk, median) : openSection(half);
  sectionCache.set(cls, built);
  return built;
}

// ---------------------------------------------------------------------------
// Markings (§2.3)
// ---------------------------------------------------------------------------

interface Longitudinal {
  readonly u0: number;
  readonly u1: number;
  readonly color: number;
  /** `[on, off]` in metres, or absent for a solid line. §2.3: lane dash 3.00/6.00. */
  readonly dash?: readonly [number, number];
}

/** §2.3: normal line 0.30; double-yellow is two of them 0.30 apart. */
const LINE = 0.3;
/** §2.3: edge line inset 0.30 from the gutter line. */
const EDGE_INSET = 0.3;
/** §2.3: stop bar 0.60 wide, set back 1.20 from the crosswalk. */
const STOP_BAR = 0.6;
const STOP_SETBACK = 1.2;
/** §2.3: crosswalk bars 0.60 wide with a 0.60 gap. */
const ZEBRA_BAR = 0.6;
const ZEBRA_GAP = 0.6;
/** §3: a parking tick every 6.00, 0.30 x 0.90. */
const TICK_SPACING = 6.0;
/** §2.3: lane dash 3.00 on / 6.00 off, period 9.00. */
const LANE_DASH: readonly [number, number] = [3.0, 6.0];

function longitudinalsFor(cls: RoadClass): Longitudinal[] {
  const profile = roadProfile(cls);
  const w = profile.carriageway / 2;
  const out: Longitudinal[] = [];
  if (profile.markings.centreLine === 'double-yellow-solid') {
    out.push({ u0: -LINE * 1.5, u1: -LINE * 0.5, color: PAINT_YELLOW });
    out.push({ u0: LINE * 0.5, u1: LINE * 1.5, color: PAINT_YELLOW });
  }
  if (profile.markings.laneLine === 'white-dashed') {
    // Same-direction lanes, so the line goes between the two travel bands on
    // each side of the median: 0.30 white dashed, never yellow (§2.3).
    let median = 0;
    let travel = 0;
    for (const b of profile.bands) {
      if (b.kind === 'median') median = b.width;
      if (b.kind === 'travel') travel = b.width;
    }
    const u = median * 0.5 + travel;
    if (travel > 0 && u + LINE * 0.5 < w) {
      out.push({ u0: -(u + LINE * 0.5), u1: -(u - LINE * 0.5), color: PAINT_WHITE, dash: LANE_DASH });
      out.push({ u0: u - LINE * 0.5, u1: u + LINE * 0.5, color: PAINT_WHITE, dash: LANE_DASH });
    }
  }
  if (profile.markings.edgeLine) {
    out.push({ u0: -(w - EDGE_INSET), u1: -(w - EDGE_INSET - LINE), color: PAINT_WHITE });
    out.push({ u0: w - EDGE_INSET - LINE, u1: w - EDGE_INSET, color: PAINT_WHITE });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Merge buffers
// ---------------------------------------------------------------------------

type P3 = readonly [number, number, number];

const colorCache = new Map<number, [number, number, number]>();
const scratchColor = new THREE.Color();

function linearOf(hex: number): [number, number, number] {
  const cached = colorCache.get(hex);
  if (cached) return cached;
  scratchColor.set(hex);
  const rgb: [number, number, number] = [scratchColor.r, scratchColor.g, scratchColor.b];
  colorCache.set(hex, rgb);
  return rgb;
}

class SurfaceBuilder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly color: number[] = [];
  private readonly index: number[] = [];
  private vertices = 0;
  private faces = 0;

  get triangles(): number {
    return this.faces;
  }

  /**
   * Adds a quad, choosing the winding that makes the face point along `ref`.
   * Every surface in this file is authored as a strip between two cross-sections,
   * so the caller always knows which way is "out" but never which way the
   * geometry happened to wind.
   */
  quad(a: P3, b: P3, c: P3, d: P3, hex: number, ref: P3): void {
    this.tri(a, b, c, hex, ref);
    this.tri(a, c, d, hex, ref);
  }

  tri(a: P3, b: P3, c: P3, hex: number, ref: P3): void {
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-12) return;
    nx /= length;
    ny /= length;
    nz /= length;

    let p = b;
    let q = c;
    if (nx * ref[0] + ny * ref[1] + nz * ref[2] < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      p = c;
      q = b;
    }

    const rgb = linearOf(hex);
    const base = this.vertices;
    for (const v of [a, p, q]) {
      this.position.push(v[0], v[1], v[2]);
      this.normal.push(nx, ny, nz);
      this.color.push(rgb[0], rgb[1], rgb[2]);
    }
    this.index.push(base, base + 1, base + 2);
    this.vertices += 3;
    this.faces += 1;
  }

  build(): THREE.BufferGeometry | null {
    if (this.faces === 0) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Float32Array.from(this.position), 3),
    );
    geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(this.normal), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(this.color), 3));
    geometry.setIndex(
      new THREE.BufferAttribute(
        this.vertices > 65535 ? Uint32Array.from(this.index) : Uint16Array.from(this.index),
        1,
      ),
    );
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

const UP: P3 = [0, 1, 0];

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

interface Frame {
  /** Lateral unit (or mitre-widened) vector at a station. */
  readonly nx: number;
  readonly nz: number;
}

export function buildRoadMesh(network: RoadNetwork, options: RoadMeshOptions = {}): RoadMeshOutput {
  const ground = options.ground ?? heightAt;
  const surfaceOffset = options.surfaceOffset ?? 0.03;
  const paintOffset = options.paintOffset ?? 0.012;
  const spacing = options.sampleSpacing ?? 4.0;

  const asphalt = new SurfaceBuilder();
  const curb = new SurfaceBuilder();
  const walk = new SurfaceBuilder();
  const paint = new SurfaceBuilder();
  const builders: Record<Layer, SurfaceBuilder> = { asphalt, curb, sidewalk: walk };

  const edges = network.edges;
  const jointByNode = new Map<number, RoadJoint>();
  for (const joint of network.joints()) jointByNode.set(joint.node, joint);

  const at = (x: number, z: number, lift: number): P3 => [x, ground(x, z) + lift, z];
  const road = (x: number, z: number, y = 0): P3 => at(x, z, surfaceOffset + y);
  const onPaint = (x: number, z: number, extra = 0): P3 =>
    at(x, z, surfaceOffset + paintOffset + extra);

  // --- ribbons ---------------------------------------------------------------
  const spans = network.spans();
  for (const span of spans) {
    const edge: RoadEdge | undefined = edges[span.edge];
    if (!edge) continue;
    const ax = edge.points[0];
    const az = edge.points[1];
    const ux = (edge.points[2] - ax) / (edge.length || 1);
    const uz = (edge.points[3] - az) / (edge.length || 1);
    const section = sectionFor(span.profile);

    const length = span.s1 - span.s0;
    const divisions = Math.max(1, Math.round(length / spacing));

    const startFrame = frameAt(span.startDeck ? null : jointByNode.get(span.startNode), ux, uz);
    const endFrame = frameAt(span.endDeck ? null : jointByNode.get(span.endNode), ux, uz);

    const rings: P3[][] = [];
    const centres: { x: number; z: number; frame: Frame }[] = [];
    for (let k = 0; k <= divisions; k += 1) {
      const s = span.s0 + (length * k) / divisions;
      const px = ax + ux * s;
      const pz = az + uz * s;
      const frame = k === 0 ? startFrame : k === divisions ? endFrame : { nx: -uz, nz: ux };
      centres.push({ x: px, z: pz, frame });
      const ring: P3[] = [];
      for (const point of section.points) {
        const wx = px + frame.nx * point.u;
        const wz = pz + frame.nz * point.u;
        ring.push(road(wx, wz, point.y));
      }
      rings.push(ring);
    }

    for (let k = 0; k < divisions; k += 1) {
      const near = rings[k];
      const far = rings[k + 1];
      for (const strip of section.strips) {
        const ref: P3 = [
          centres[k].frame.nx * strip.refU,
          strip.refY,
          centres[k].frame.nz * strip.refU,
        ];
        builders[strip.layer].quad(near[strip.a], near[strip.b], far[strip.b], far[strip.a], strip.color, ref);
      }
    }

    // --- longitudinal paint --------------------------------------------------
    const marks = longitudinalsFor(span.profile);
    if (marks.length > 0) {
      const clearStart = span.startDeck ? paintClearance(network, span.startNode) : 0;
      const clearEnd = span.endDeck ? paintClearance(network, span.endNode) : 0;
      const p0 = span.s0 + clearStart;
      const p1 = span.s1 - clearEnd;
      if (p1 - p0 > 0.8) {
        const steps = Math.max(1, Math.round((p1 - p0) / spacing));
        for (let k = 0; k < steps; k += 1) {
          const sA = p0 + ((p1 - p0) * k) / steps;
          const sB = p0 + ((p1 - p0) * (k + 1)) / steps;
          for (const mark of marks) {
            if (mark.dash) continue;
            paintQuad(paint, ax, az, ux, uz, sA, sB, mark.u0, mark.u1, mark.color, onPaint);
          }
        }
        // Dashes run on their own period, not the terrain sample spacing, and
        // are centred in the span so a boulevard never ends on half a stripe.
        for (const mark of marks) {
          if (!mark.dash) continue;
          const [on, off] = mark.dash;
          const period = on + off;
          const cycles = Math.max(1, Math.floor((p1 - p0 + off) / period));
          const lead = (p1 - p0 - (cycles * period - off)) * 0.5;
          for (let k = 0; k < cycles; k += 1) {
            const sA = p0 + lead + k * period;
            paintQuad(paint, ax, az, ux, uz, sA, sA + on, mark.u0, mark.u1, mark.color, onPaint);
          }
        }
        // §3: parking bay ticks, street class only.
        if (roadProfile(span.profile).markings.parkingTicks) {
          const w = section.halfWidth;
          for (let s = p0 + TICK_SPACING; s < p1 - 0.4; s += TICK_SPACING) {
            for (const side of [-1, 1] as const) {
              paintQuad(
                paint,
                ax,
                az,
                ux,
                uz,
                s,
                s + LINE,
                side * (w - 1.5),
                side * (w - 0.6),
                PAINT_WHITE,
                onPaint,
              );
            }
          }
        }
      }
    }
  }

  // --- intersections ---------------------------------------------------------
  const intersections = network.intersections();
  let crosswalkCount = 0;
  for (const intersection of intersections) {
    crosswalkCount += buildIntersection(
      intersection,
      asphalt,
      curb,
      walk,
      paint,
      road,
      onPaint,
      ground,
      surfaceOffset,
    );
  }

  // --- meshes ----------------------------------------------------------------
  const group = new THREE.Group();
  group.name = 'road-network';
  const meshes: THREE.Mesh[] = [];

  const surface = (
    builder: SurfaceBuilder,
    name: string,
    roughness: number,
  ): THREE.Mesh | null => {
    const geometry = builder.build();
    if (!geometry) return null;
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness,
      metalness: 0,
      dithering: true,
    });
    material.name = name;
    // Ground-class surfaces have no silhouette, so the grade runs without rim.
    applyCuteGrade(material, { rimStrength: 0, roughRange: [0.7, 0.94] });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    meshes.push(mesh);
    return mesh;
  };

  surface(asphalt, 'road-asphalt', 0.88);
  surface(curb, 'road-curb', 0.82);
  surface(walk, 'road-sidewalk', 0.9);

  const paintGeometry = paint.build();
  if (paintGeometry) {
    // §2.3 depth stack, all four parts: the ribbon sits at heightAt + 0.03, paint
    // at + 0.012 on top of that, polygonOffset biases it another notch toward the
    // camera, and renderOrder 1 draws it after the surface in the opaque queue.
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    material.name = 'road-paint';
    const mesh = new THREE.Mesh(paintGeometry, material);
    mesh.name = 'road-paint';
    mesh.renderOrder = 1;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    meshes.push(mesh);
  }

  const triangles = asphalt.triangles + curb.triangles + walk.triangles + paint.triangles;
  return {
    group,
    meshes,
    colliders: [],
    triangles,
    drawCalls: meshes.length,
    spans: spans.length,
    intersections: intersections.length,
    crosswalks: crosswalkCount,
  };
}

function frameAt(joint: RoadJoint | null | undefined, ux: number, uz: number): Frame {
  const nx = -uz;
  const nz = ux;
  if (!joint) return { nx, nz };
  // The joint's mitre normal is shared by both ribbons; only the sign is local.
  const sign = joint.normal.x * nx + joint.normal.z * nz >= 0 ? 1 : -1;
  return { nx: joint.normal.x * sign, nz: joint.normal.z * sign };
}

/**
 * How far past the deck edge longitudinal paint has to wait.
 *
 * The crosswalk's near edge is on the crossing carriageway's edge line
 * (`trim - cornerRadius`), so measured from the span start the stop bar's far
 * side lands at `CROSSWALK_DEPTH + 1.20 + 0.60 - cornerRadius`. Everything
 * longitudinal starts there — §2.3's intersection law.
 */
function paintClearance(network: RoadNetwork, node: number): number {
  const intersection = network.intersections().find((entry) => entry.node === node);
  if (!intersection || intersection.control === 'none') return 0;
  return Math.max(0, CROSSWALK_DEPTH + STOP_SETBACK + STOP_BAR - intersection.cornerRadius);
}

function paintQuad(
  builder: SurfaceBuilder,
  ax: number,
  az: number,
  ux: number,
  uz: number,
  sA: number,
  sB: number,
  u0: number,
  u1: number,
  hex: number,
  lift: (x: number, z: number, extra?: number) => P3,
): void {
  const nx = -uz;
  const nz = ux;
  const p = (s: number, u: number): P3 => lift(ax + ux * s + nx * u, az + uz * s + nz * u);
  builder.quad(p(sA, u0), p(sA, u1), p(sB, u1), p(sB, u0), hex, UP);
}

/** Quadratic Bezier — tangent to both carriageway edges at its endpoints. */
function bezier(a: Vec2, control: Vec2, b: Vec2, t: number): Vec2 {
  const m = 1 - t;
  return {
    x: m * m * a.x + 2 * m * t * control.x + t * t * b.x,
    z: m * m * a.z + 2 * m * t * control.z + t * t * b.z,
  };
}

/**
 * Where the line through `p` along `d` meets the line through `q` along `e`,
 * or null when they are within a whisker of parallel.
 */
function rayCross(p: Vec2, d: Vec2, q: Vec2, e: Vec2): Vec2 | null {
  const denominator = d.x * e.z - d.z * e.x;
  if (Math.abs(denominator) < 1e-6) return null;
  const t = ((q.x - p.x) * e.z - (q.z - p.z) * e.x) / denominator;
  return { x: p.x + d.x * t, z: p.z + d.z * t };
}

/** Parallel-leg fallback: push the kerb control out by the mean sidewalk offset. */
function offsetControl(
  control: Vec2,
  outerStart: Vec2,
  outerEnd: Vec2,
  innerStart: Vec2,
  innerEnd: Vec2,
): Vec2 {
  return {
    x: control.x + (outerStart.x - innerStart.x + (outerEnd.x - innerEnd.x)) * 0.5,
    z: control.z + (outerStart.z - innerStart.z + (outerEnd.z - innerEnd.z)) * 0.5,
  };
}

const CURVE_SAMPLES = 6;

interface BoundaryPoint {
  readonly p: Vec2;
  /** True when the segment STARTING here is a curb return rather than a ribbon end. */
  readonly curb: boolean;
}

function buildIntersection(
  intersection: RoadIntersection,
  asphalt: SurfaceBuilder,
  curb: SurfaceBuilder,
  walk: SurfaceBuilder,
  paint: SurfaceBuilder,
  road: (x: number, z: number, y?: number) => P3,
  onPaint: (x: number, z: number, extra?: number) => P3,
  ground: GroundSampler,
  surfaceOffset: number,
): number {
  const { legs, corners, position } = intersection;
  const count = legs.length;
  if (count < 2) return 0;

  const legEnd = (i: number, lateral: number): Vec2 => {
    const leg = legs[i];
    return {
      x: position.x + leg.direction.x * leg.trim + leg.normal.x * lateral,
      z: position.z + leg.direction.z * leg.trim + leg.normal.z * lateral,
    };
  };

  // --- deck boundary, counter-clockwise --------------------------------------
  const boundary: BoundaryPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const leg = legs[i];
    boundary.push({ p: legEnd(i, -leg.halfWidth), curb: false });
    boundary.push({ p: legEnd(i, leg.halfWidth), curb: true });
    const corner = corners[i];
    if (!corner) continue;
    const next = legs[(i + 1) % count];
    const to = legEnd((i + 1) % count, -next.halfWidth);
    if (!corner.straight) {
      const from = legEnd(i, leg.halfWidth);
      for (let k = 1; k < CURVE_SAMPLES; k += 1) {
        boundary.push({ p: bezier(from, corner.control, to, k / CURVE_SAMPLES), curb: true });
      }
    }
  }

  // --- deck surface: two-ring fan so it tracks the terrain, not a cone --------
  const centre = road(position.x, position.z);
  const n = boundary.length;
  for (let i = 0; i < n; i += 1) {
    const a = boundary[i].p;
    const b = boundary[(i + 1) % n].p;
    const midA = { x: (a.x + position.x) * 0.5, z: (a.z + position.z) * 0.5 };
    const midB = { x: (b.x + position.x) * 0.5, z: (b.z + position.z) * 0.5 };
    const ma = road(midA.x, midA.z);
    const mb = road(midB.x, midB.z);
    asphalt.tri(centre, ma, mb, ASPHALT, UP);
    asphalt.quad(ma, road(a.x, a.z), road(b.x, b.z), mb, ASPHALT, UP);
  }

  // --- curb return along every boundary segment that borders a sidewalk ------
  for (let i = 0; i < n; i += 1) {
    if (!boundary[i].curb) continue;
    const a = boundary[i].p;
    const b = boundary[(i + 1) % n].p;
    let dx = b.x - a.x;
    let dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) continue;
    dx /= length;
    dz /= length;
    // CCW boundary: the deck is on the left, so the sidewalk is on the right.
    const ox = dz;
    const oz = -dx;
    const ref: P3 = [ox, 0.08, oz];
    const faceA = road(a.x, a.z, CURB_HEIGHT - CURB_CHAMFER);
    const faceB = road(b.x, b.z, CURB_HEIGHT - CURB_CHAMFER);
    curb.quad(road(a.x, a.z), road(b.x, b.z), faceB, faceA, CURB_FACE, ref);
    const topA = road(a.x + ox * CURB_CHAMFER, a.z + oz * CURB_CHAMFER, CURB_HEIGHT);
    const topB = road(b.x + ox * CURB_CHAMFER, b.z + oz * CURB_CHAMFER, CURB_HEIGHT);
    curb.quad(faceA, faceB, topB, topA, CURB_TOP, [ox * 0.6, 1, oz * 0.6]);
  }

  // --- sidewalk corner patches ----------------------------------------------
  for (let i = 0; i < count; i += 1) {
    const corner = corners[i];
    if (!corner) continue;
    const j = (i + 1) % count;
    const a = legs[i];
    const b = legs[j];
    // A corner needs a walk if EITHER leg has one. The old test skipped the whole
    // patch when one leg was a highway (`PROFILES.highway.sidewalk` is 0), and
    // since the street's own span sidewalk is trimmed back by `leg.trim`, that
    // left bare terrain in the corner — a wedge of raw ground aggregate, ~10 m
    // across at the (-118,-112) highway merge, sitting in the near field of the
    // eye-level city capture. Raycasting straight down over that corner returned
    // the terrain mesh, not `road-sidewalk`, which is how it was pinned.
    //
    // The leg without a walk borrows its neighbour's width, so the footway wraps
    // the corner at constant width and ends square against the highway shoulder
    // — the same thing a real footway does where it meets a road that has none.
    // The strip construction below is unchanged and still cannot self-intersect.
    const walkA = a.sidewalkWidth > 0 ? a.sidewalkWidth : b.sidewalkWidth;
    const walkB = b.sidewalkWidth > 0 ? b.sidewalkWidth : a.sidewalkWidth;
    if (walkA <= 0 || walkB <= 0) continue;

    const inner: Vec2[] = [legEnd(i, a.halfWidth)];
    const to = legEnd(j, -b.halfWidth);
    if (!corner.straight) {
      for (let k = 1; k < CURVE_SAMPLES; k += 1) {
        inner.push(bezier(inner[0], corner.control, to, k / CURVE_SAMPLES));
      }
    }
    inner.push(to);

    // The outer edge of the corner is its own curve, NOT a fan around a hub.
    // A fan needed an apex that sees every edge of the ring, and `corner.outer`
    // is the outer arc *centre*: at a skewed leg, at a T where the third leg
    // moves the corner, or where the two legs carry different sidewalk widths,
    // that point falls outside the wedge and the fan sweeps pale triangles
    // across the carriageway — the floating slabs in the top-down capture.
    // A strip between two curves cannot do that: every triangle is bounded by
    // the kerb on one side and the building line on the other, by construction.
    const outerStart = legEnd(i, a.halfWidth + walkA);
    const outerEnd = legEnd(j, -(b.halfWidth + walkB));
    const outer: Vec2[] = [outerStart];
    if (!corner.straight) {
      // Control point = where the two outer building lines would meet, which is
      // the same construction `corner.control` uses for the kerb lines, so the
      // two curves share a parameterisation and the strip stays a strip.
      //
      // Bounded, though: at a shallow merge the two building lines cross a long
      // way off, and a quadratic through a control that distant bows the outer
      // edge metres past the kerb — a pale apron sweeping over the block instead
      // of a footway. Anything further from the chord midpoint than the chord
      // itself is not a corner, so fall back to the offset control, which is
      // parallel to the kerb curve by construction and cannot bow.
      const crossed = rayCross(outerStart, a.direction, outerEnd, b.direction);
      const midX = (outerStart.x + outerEnd.x) * 0.5;
      const midZ = (outerStart.z + outerEnd.z) * 0.5;
      const chord = Math.hypot(outerEnd.x - outerStart.x, outerEnd.z - outerStart.z);
      const control =
        crossed && Math.hypot(crossed.x - midX, crossed.z - midZ) <= chord
          ? crossed
          : offsetControl(corner.control, outerStart, outerEnd, inner[0], to);
      for (let k = 1; k < CURVE_SAMPLES; k += 1) {
        outer.push(bezier(outerStart, control, outerEnd, k / CURVE_SAMPLES));
      }
    }
    outer.push(outerEnd);

    const y = surfaceOffset + CURB_HEIGHT;
    for (let k = 0; k < inner.length - 1; k += 1) {
      walk.quad(
        pointAt(ground, inner[k].x, inner[k].z, y),
        pointAt(ground, inner[k + 1].x, inner[k + 1].z, y),
        pointAt(ground, outer[k + 1].x, outer[k + 1].z, y),
        pointAt(ground, outer[k].x, outer[k].z, y),
        k === 0 || k === inner.length - 2 ? SIDEWALK_JOINT : SIDEWALK,
        UP,
      );
    }
  }

  // --- crosswalks and stop bars ---------------------------------------------
  if (intersection.control === 'none') return 0;
  let crosswalks = 0;
  for (const leg of legs) {
    if (leg.curbHeight <= 0) continue;
    const near = leg.trim - intersection.cornerRadius;
    const far = near + CROSSWALK_DEPTH;
    const w = leg.halfWidth;
    const pitch = ZEBRA_BAR + ZEBRA_GAP;
    const bars = Math.max(1, Math.floor((2 * w + ZEBRA_GAP) / pitch));
    const covered = bars * ZEBRA_BAR + (bars - 1) * ZEBRA_GAP;
    let u = -covered / 2;
    for (let k = 0; k < bars; k += 1) {
      legQuad(paint, intersection, leg, near, far, u, u + ZEBRA_BAR, PAINT_WHITE, onPaint);
      u += pitch;
    }
    // §2.3: stop bar 1.20 behind the crossing, approach lanes only. Traffic
    // approaching the node travels along -d, and right-hand traffic keeps to the
    // right of its own heading — which is the -normal side of the outbound leg.
    const stop = far + STOP_SETBACK;
    legQuad(paint, intersection, leg, stop, stop + STOP_BAR, -LINE * 1.5, -w, PAINT_WHITE, onPaint);
    crosswalks += 1;
  }
  return crosswalks;
}

function pointAt(ground: GroundSampler, x: number, z: number, lift: number): P3 {
  return [x, ground(x, z) + lift, z];
}

/** A quad in a leg's own (along, lateral) frame, measured from the node centre. */
function legQuad(
  builder: SurfaceBuilder,
  intersection: RoadIntersection,
  leg: RoadIntersection['legs'][number],
  s0: number,
  s1: number,
  u0: number,
  u1: number,
  hex: number,
  lift: (x: number, z: number, extra?: number) => P3,
): void {
  const p = (s: number, u: number): P3 =>
    lift(
      intersection.position.x + leg.direction.x * s + leg.normal.x * u,
      intersection.position.z + leg.direction.z * s + leg.normal.z * u,
      0.008,
    );
  builder.quad(p(s0, u0), p(s0, u1), p(s1, u1), p(s1, u0), hex, UP);
}
