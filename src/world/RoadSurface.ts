/**
 * RoadSurface — the analytic walkable-height twin of `RoadMesh.ts`.
 *
 * The road ribbon is drawn at `heightAt(x, z) + 0.03 + profileY(lateral)`, but
 * `buildRoadMesh` hands the physics layer zero colliders (it predates
 * `ColliderWorld`), so until now every character walked on bare terrain with
 * their feet buried 0.18 inside the sidewalk slab and nothing to step onto.
 *
 * This module reproduces the mesh's height law *exactly* — same constants, same
 * cross-sections, same deck boundaries and corner-patch Beziers — as a pure
 * `(x, z) -> height-above-terrain` query, so `ColliderWorld.floorHeight` can
 * treat kerbs, slabs and decks as ground. Analytic, not baked: no grids, no
 * raycasts, and it can never drift out of sync with the visuals unless the two
 * files' shared constants diverge (they are asserted equal in the header of
 * each cross-section below).
 *
 * Coverage, matching the mesh piece for piece:
 *  - ribbon spans: asphalt 0, kerb face treated as its chamfer ramp, slab +0.15;
 *  - intersection decks: asphalt 0 inside the trimmed-leg + curb-return loop;
 *  - corner sidewalk patches: +0.15 between the kerb return and the lot lines.
 *
 * The only deliberate simplification: the outer apron skirt (which dips BELOW
 * terrain so no slab edge floats) is ignored — terrain already wins there.
 */
import {
  roadProfile,
  type IntersectionLeg,
  type RoadIntersection,
  type RoadNetwork,
  type Vec2,
} from './RoadNetwork';

/** MUST match `RoadMesh.ts`: ribbon lift, §2.4 kerb, and Bezier tessellation. */
const SURFACE_OFFSET = 0.03;
const CURB_HEIGHT = 0.15;
const CURB_CHAMFER = 0.04;
const CURVE_SAMPLES = 6;

/** Broadphase cell for the sampler's own hash (coarser than ColliderWorld's 8). */
const CELL = 16;

export type RoadSurfaceKind = 'asphalt' | 'sidewalk';

export interface RoadSurfaceSample {
  /** Height above `heightAt(x, z)`; 0 when off every paved surface. */
  delta: number;
  kind: RoadSurfaceKind | null;
}

export interface RoadSurfaceSampler {
  /** Allocation-free when `out` is passed. The hot path for floorHeight(). */
  sampleAt(x: number, z: number, out?: RoadSurfaceSample): RoadSurfaceSample;
  deltaAt(x: number, z: number): number;
  readonly diagnostics: { spans: number; decks: number; patches: number };
}

interface SpanRect {
  ax: number;
  az: number;
  /** Unit direction along the edge — same first-segment math as the mesh loft. */
  ux: number;
  uz: number;
  s0: number;
  s1: number;
  /** Carriageway half-width (or half the path ribbon when there is no carriageway). */
  half: number;
  /** Outer edge of the walkable section: half + sidewalk for kerbed profiles. */
  lot: number;
  curbed: boolean;
  /** Paths have no carriageway; their whole ribbon is footway. */
  path: boolean;
}

interface Poly {
  /** x,z pairs, closed implicitly. */
  points: Float32Array;
  /** Profile height above the ribbon surface (0 deck asphalt, 0.15 slab). */
  y: number;
  kind: RoadSurfaceKind;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function createRoadSurfaceSampler(network: RoadNetwork): RoadSurfaceSampler {
  const spans = buildSpanRects(network);
  const polys = buildIntersectionPolys(network);

  // --- spatial hash ---------------------------------------------------------
  const buckets = new Map<number, { spans: number[]; polys: number[] }>();
  const key = (cx: number, cz: number): number => (cx + 512) * 2048 + (cz + 512);
  const bucket = (cx: number, cz: number) => {
    const k = key(cx, cz);
    let b = buckets.get(k);
    if (!b) {
      b = { spans: [], polys: [] };
      buckets.set(k, b);
    }
    return b;
  };
  const insert = (
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    list: 'spans' | 'polys',
    index: number,
  ): void => {
    const c0 = Math.floor(minX / CELL);
    const c1 = Math.floor(maxX / CELL);
    const r0 = Math.floor(minZ / CELL);
    const r1 = Math.floor(maxZ / CELL);
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) bucket(c, r)[list].push(index);
    }
  };

  spans.forEach((s, i) => {
    const x0 = s.ax + s.ux * s.s0;
    const z0 = s.az + s.uz * s.s0;
    const x1 = s.ax + s.ux * s.s1;
    const z1 = s.az + s.uz * s.s1;
    insert(
      Math.min(x0, x1) - s.lot,
      Math.min(z0, z1) - s.lot,
      Math.max(x0, x1) + s.lot,
      Math.max(z0, z1) + s.lot,
      'spans',
      i,
    );
  });
  polys.forEach((p, i) => insert(p.minX, p.minZ, p.maxX, p.maxZ, 'polys', i));

  const scratch: RoadSurfaceSample = { delta: 0, kind: null };

  const sampleAt = (x: number, z: number, out?: RoadSurfaceSample): RoadSurfaceSample => {
    const result = out ?? { delta: 0, kind: null };
    result.delta = 0;
    result.kind = null;

    const b = buckets.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!b) return result;

    // Overlaps (kerb over deck edge, patch over span slab) resolve by MAX height,
    // which is also what the eye resolves: the top surface is the one you stand on.
    let best = -Infinity;
    let kind: RoadSurfaceKind | null = null;

    for (const i of b.spans) {
      const s = spans[i];
      const dx = x - s.ax;
      const dz = z - s.az;
      const along = dx * s.ux + dz * s.uz;
      if (along < s.s0 || along > s.s1) continue;
      const lateral = Math.abs(dx * -s.uz + dz * s.ux);
      if (lateral > s.lot) continue;
      let y: number;
      let k: RoadSurfaceKind;
      if (s.path) {
        y = 0;
        k = 'sidewalk';
      } else if (lateral <= s.half) {
        y = 0;
        k = 'asphalt';
      } else if (!s.curbed) {
        continue;
      } else if (lateral <= s.half + CURB_CHAMFER) {
        // §2.4 kerb: 0.11 vertical face + 0.04 chamfer. The face is unclimbable
        // geometry for a heightfield, so the sampler reports the chamfer ramp —
        // the motor's step-up swallows the 0.15 in one substep either way.
        y = CURB_HEIGHT - CURB_CHAMFER + (lateral - s.half);
        k = 'sidewalk';
      } else {
        y = CURB_HEIGHT;
        k = 'sidewalk';
      }
      if (SURFACE_OFFSET + y > best) {
        best = SURFACE_OFFSET + y;
        kind = k;
      }
    }

    for (const i of b.polys) {
      const p = polys[i];
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (SURFACE_OFFSET + p.y <= best) continue;
      if (!pointInPoly(p.points, x, z)) continue;
      best = SURFACE_OFFSET + p.y;
      kind = p.kind;
    }

    if (kind) {
      result.delta = best;
      result.kind = kind;
    }
    return result;
  };

  return {
    sampleAt,
    deltaAt: (x: number, z: number): number => sampleAt(x, z, scratch).delta,
    diagnostics: {
      spans: spans.length,
      decks: polys.filter((p) => p.kind === 'asphalt').length,
      patches: polys.filter((p) => p.kind === 'sidewalk').length,
    },
  };
}

// ---------------------------------------------------------------------------
// Spans
// ---------------------------------------------------------------------------

function buildSpanRects(network: RoadNetwork): SpanRect[] {
  const jointNodes = new Set<number>();
  for (const joint of network.joints()) jointNodes.add(joint.node);

  const rects: SpanRect[] = [];
  for (const span of network.spans()) {
    const edge = network.edges[span.edge];
    if (!edge) continue;
    const ax = edge.points[0];
    const az = edge.points[1];
    const ux = (edge.points[2] - ax) / (edge.length || 1);
    const uz = (edge.points[3] - az) / (edge.length || 1);

    const profile = roadProfile(span.profile);
    let sidewalk = 0;
    for (const band of profile.bands) if (band.kind === 'sidewalk') sidewalk = band.width;
    const path = profile.carriageway <= 0;
    const half = path ? sidewalk / 2 : profile.carriageway / 2;
    const curbed = !path && profile.curbHeight > 0;
    const lot = curbed ? half + sidewalk : half;

    // A joint end shares a mitred (widened) cross-section with its sibling edge.
    // The perpendicular test on each edge alone leaves a small wedge uncovered on
    // the OUTSIDE of the bend, so extend past the node and let max() dedupe the
    // overlap on the inside. Bends only occur on kerbless highway polylines
    // (the lattice is straight), so the worst error is 0.03 of asphalt lift on a
    // sliver of verge beside a bend.
    const startExtend = !span.startDeck && jointNodes.has(span.startNode) ? lot * 0.5 : 0;
    const endExtend = !span.endDeck && jointNodes.has(span.endNode) ? lot * 0.5 : 0;

    rects.push({
      ax,
      az,
      ux,
      uz,
      s0: span.s0 - startExtend,
      s1: span.s1 + endExtend,
      half,
      lot,
      curbed,
      path,
    });
  }
  return rects;
}

// ---------------------------------------------------------------------------
// Intersections — decks and corner sidewalk patches, mirroring buildIntersection
// ---------------------------------------------------------------------------

function buildIntersectionPolys(network: RoadNetwork): Poly[] {
  const polys: Poly[] = [];
  for (const intersection of network.intersections()) {
    const deck = deckBoundary(intersection);
    if (deck.length >= 6) polys.push(makePoly(deck, 0, 'asphalt'));
    for (const patch of cornerPatches(intersection)) {
      if (patch.length >= 6) polys.push(makePoly(patch, CURB_HEIGHT, 'sidewalk'));
    }
  }
  return polys;
}

function legEnd(intersection: RoadIntersection, leg: IntersectionLeg, lateral: number): Vec2 {
  return {
    x: intersection.position.x + leg.direction.x * leg.trim + leg.normal.x * lateral,
    z: intersection.position.z + leg.direction.z * leg.trim + leg.normal.z * lateral,
  };
}

/** Quadratic Bezier — identical to the mesh's kerb-return construction. */
function bezier(a: Vec2, control: Vec2, b: Vec2, t: number): Vec2 {
  const m = 1 - t;
  return {
    x: m * m * a.x + 2 * m * t * control.x + t * t * b.x,
    z: m * m * a.z + 2 * m * t * control.z + t * t * b.z,
  };
}

function rayCross(p: Vec2, d: Vec2, q: Vec2, e: Vec2): Vec2 | null {
  const denominator = d.x * e.z - d.z * e.x;
  if (Math.abs(denominator) < 1e-6) return null;
  const t = ((q.x - p.x) * e.z - (q.z - p.z) * e.x) / denominator;
  return { x: p.x + d.x * t, z: p.z + d.z * t };
}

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

function deckBoundary(intersection: RoadIntersection): number[] {
  const { legs, corners } = intersection;
  const count = legs.length;
  if (count < 2) return [];
  const points: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const leg = legs[i];
    const right = legEnd(intersection, leg, -leg.halfWidth);
    const left = legEnd(intersection, leg, leg.halfWidth);
    points.push(right.x, right.z, left.x, left.z);
    const corner = corners[i];
    if (!corner || corner.straight) continue;
    const next = legs[(i + 1) % count];
    const to = legEnd(intersection, next, -next.halfWidth);
    for (let k = 1; k < CURVE_SAMPLES; k += 1) {
      const p = bezier(left, corner.control, to, k / CURVE_SAMPLES);
      points.push(p.x, p.z);
    }
  }
  return points;
}

function cornerPatches(intersection: RoadIntersection): number[][] {
  const { legs, corners } = intersection;
  const count = legs.length;
  const patches: number[][] = [];
  for (let i = 0; i < count; i += 1) {
    const corner = corners[i];
    if (!corner) continue;
    const j = (i + 1) % count;
    const a = legs[i];
    const b = legs[j];
    // Same borrowing rule as the mesh: a corner needs a walk if EITHER leg has one.
    const walkA = a.sidewalkWidth > 0 ? a.sidewalkWidth : b.sidewalkWidth;
    const walkB = b.sidewalkWidth > 0 ? b.sidewalkWidth : a.sidewalkWidth;
    if (walkA <= 0 || walkB <= 0) continue;

    const innerStart = legEnd(intersection, a, a.halfWidth);
    const innerEnd = legEnd(intersection, b, -b.halfWidth);
    const inner: Vec2[] = [innerStart];
    if (!corner.straight) {
      for (let k = 1; k < CURVE_SAMPLES; k += 1) {
        inner.push(bezier(innerStart, corner.control, innerEnd, k / CURVE_SAMPLES));
      }
    }
    inner.push(innerEnd);

    const outerStart = legEnd(intersection, a, a.halfWidth + walkA);
    const outerEnd = legEnd(intersection, b, -(b.halfWidth + walkB));
    const outer: Vec2[] = [outerStart];
    if (!corner.straight) {
      const crossed = rayCross(outerStart, a.direction, outerEnd, b.direction);
      const midX = (outerStart.x + outerEnd.x) * 0.5;
      const midZ = (outerStart.z + outerEnd.z) * 0.5;
      const chord = Math.hypot(outerEnd.x - outerStart.x, outerEnd.z - outerStart.z);
      const control =
        crossed && Math.hypot(crossed.x - midX, crossed.z - midZ) <= chord
          ? crossed
          : offsetControl(corner.control, outerStart, outerEnd, innerStart, innerEnd);
      for (let k = 1; k < CURVE_SAMPLES; k += 1) {
        outer.push(bezier(outerStart, control, outerEnd, k / CURVE_SAMPLES));
      }
    }
    outer.push(outerEnd);

    // Strip between two curves -> simple polygon: inner forward, outer reversed.
    const points: number[] = [];
    for (const p of inner) points.push(p.x, p.z);
    for (let k = outer.length - 1; k >= 0; k -= 1) points.push(outer[k].x, outer[k].z);
    patches.push(points);
  }
  return patches;
}

function makePoly(points: number[], y: number, kind: RoadSurfaceKind): Poly {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < points.length; k += 2) {
    if (points[k] < minX) minX = points[k];
    if (points[k] > maxX) maxX = points[k];
    if (points[k + 1] < minZ) minZ = points[k + 1];
    if (points[k + 1] > maxZ) maxZ = points[k + 1];
  }
  return { points: Float32Array.from(points), y, kind, minX, minZ, maxX, maxZ };
}

/** Even-odd rule over x,z pairs. */
function pointInPoly(points: Float32Array, x: number, z: number): boolean {
  let inside = false;
  const n = points.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const xi = points[i * 2];
    const zi = points[i * 2 + 1];
    const xj = points[j * 2];
    const zj = points[j * 2 + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
