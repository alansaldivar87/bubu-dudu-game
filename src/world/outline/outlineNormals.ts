import * as THREE from 'three';

/**
 * Vertex attribute that carries the *welded* (position-merged) normal used to
 * inflate an outline hull. It is a second normal, never a replacement: the
 * geometry keeps its original hard-edged `normal` for shading.
 */
export const OUTLINE_NORMAL_ATTRIBUTE = 'aOutlineNormal';

/**
 * Companion scalar attribute: how much further than the nominal width this
 * vertex must travel so that every face meeting here is pushed out by the full
 * width. It is `1 / cos(angle between the welded normal and the sharpest face
 * that shares it)` — 1.73 on a cube corner, 1.0 in the middle of a face.
 *
 * It is baked **per cluster**, not per vertex, and that is the whole point: the
 * offset of a vertex must depend only on quantities that every coincident copy
 * agrees on (position, welded normal, this scale), or the copies separate again
 * and the hull re-opens. Deriving the same factor in the shader from the
 * per-copy `normal` looks equivalent and is not — see `cornerProof.html`, which
 * measures exactly this failure (0.10 world units of split on a 0.05 line).
 */
export const OUTLINE_SCALE_ATTRIBUTE = 'aOutlineScale';

/**
 * Floor on the crease cosine, i.e. a ceiling of 1 / 0.5774 = **1.732x** on the
 * widening.
 *
 * Some floor is mandatory: a near-180 degree crease (the rim of a
 * zero-thickness leaf card, where the front and back face normals are opposite)
 * has a cluster cosine near 0 and would divide a vertex off to infinity.
 *
 * The *value* is 1/sqrt(3) = cos(54.7 deg), the cosine at the corner of a box —
 * the widest crease a low-poly building kit legitimately contains. Anything
 * blunter than a box corner is not a convex corner at all, it is a thin sheet or
 * a spike, where 1/cos is simply the wrong model and clamping to the box-corner
 * value is the honest answer.
 *
 * Measured, at 2.2 px: the previous 0.30 floor (3.33x) put a 7 px hull around
 * the meadow's leaf fans and read as a dark blob with green slivers in it. See
 * `artifacts/zoom-meadow-on.png` from before this change.
 */
export const MIN_CREASE_DOT = 0.5773502691896258;

/**
 * Weld radius in world units.
 *
 * Chosen against the two numbers that bracket it: float32 resolution at the
 * world edge (256 * 2^-23 = 3.1e-5, so anything above ~1e-4 is above the noise)
 * and the smallest authored feature in the world, the 0.15 trim module
 * (WORLD_STANDARDS 1.3). 1e-3 sits two orders below the feature size and one
 * above the noise, so it merges split creases and never merges real detail.
 */
export const DEFAULT_WELD_EPSILON = 1e-3;

export type OutlineNormalStats = {
  /** Vertices in the geometry. */
  readonly vertices: number;
  /** Distinct positions after welding. */
  readonly clusters: number;
  /** Vertices that shared a position with at least one other — the seams fixed. */
  readonly weldedVertices: number;
  /** Clusters whose summed face normal cancelled out (back-to-back faces). */
  readonly degenerate: number;
  /** Vertices on a double-sided sheet, given scale 0 so they grow no hull. */
  readonly sheetVertices: number;
  /** Largest crease widening baked, capped at 1 / MIN_CREASE_DOT. */
  readonly maxScale: number;
  readonly millis: number;
};

const GEOMETRY_KEY = 'outlineNormalStats';

export function outlineNormalStats(geometry: THREE.BufferGeometry): OutlineNormalStats | null {
  return (geometry.userData?.[GEOMETRY_KEY] as OutlineNormalStats | undefined) ?? null;
}

export function hasOutlineNormals(geometry: THREE.BufferGeometry): boolean {
  return (
    geometry.getAttribute(OUTLINE_NORMAL_ATTRIBUTE) !== undefined &&
    geometry.getAttribute(OUTLINE_SCALE_ATTRIBUTE) !== undefined
  );
}

/** Integer hash of a spatial-hash cell. Constants are the classic Teschner triple. */
function hashCell(cx: number, cy: number, cz: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) | 0;
}

/**
 * Bakes a smoothed outline normal onto `geometry`, in place.
 *
 * ## Why this exists
 *
 * Low-poly kit models are hard-shaded: every crease has **split** vertex
 * normals, so a box corner is three coincident vertices each carrying a
 * different face normal. Inflating an outline hull along `normal` therefore
 * pushes those three copies in three different directions and **tears the hull
 * open at every corner** — the silhouette line breaks up exactly where the eye
 * looks for it. Measured on this world's merged nature chunks: **100%** of their
 * vertices share a position with at least one other copy
 * (`weldedVertexShare 1.0`), so naive extrusion tears every single one of them.
 *
 * The fix is to merge normals *by position* and store the result as a second
 * attribute. Shading still uses the original `normal` (crisp facets); only the
 * outline pass reads `aOutlineNormal` (closed hull).
 *
 * ## Method
 *
 * 1. Cluster vertices by position with a spatial hash at `epsilon` (exact
 *    distance test inside the cell probe, so the grid never splits a pair that
 *    straddles a cell boundary).
 * 2. Accumulate **angle-weighted** face normals into the cluster (Thurmer &
 *    Wuthrich): each triangle contributes its unit normal scaled by the interior
 *    angle it occupies at that corner. Area weighting was the first attempt and
 *    is wrong here — a box face is two triangles, so a corner belongs to one of
 *    them or to both depending on which way the quad was split, and the welded
 *    normal ends up leaning towards whichever face happened to be triangulated
 *    in its favour (measured: a cube corner came out 61 degrees off-diagonal,
 *    demanding a 3.29x crease widening instead of 1.73x). Angle weighting is
 *    tessellation-invariant: a cube corner is three right angles no matter how
 *    the quads are cut, so the welded normal is the exact diagonal.
 * 3. Normalize per cluster, derive the crease widening, and write both to every
 *    vertex of the cluster.
 *
 * Cost is O(vertices + triangles) and allocation-free apart from the output.
 * Measured in Chrome on a warmed-up JIT, per merged chunk:
 *
 *     24,126 verts /  9,572 tris -> 6.3 ms  (copy 2.2, cluster 2.5, normals 1.0,
 *                                            crease 0.4, write 0.2)
 *      6,500 verts /  2,398 tris -> 1.4 ms
 *
 * The first bake of the session runs ~2x slower while the JIT warms. It happens
 * once per geometry (the result is cached on it), and `WorldOutlines` amortizes
 * the work across frames with a millisecond deadline.
 *
 * Idempotent: a geometry that already carries the attribute is returned as-is,
 * so several outline meshes may share one source geometry for free.
 */
export function bakeOutlineNormals(
  geometry: THREE.BufferGeometry,
  epsilon = DEFAULT_WELD_EPSILON,
): OutlineNormalStats {
  const cached = outlineNormalStats(geometry);
  if (cached && hasOutlineNormals(geometry)) return cached;

  const started = performance.now();
  const position = geometry.getAttribute('position');
  if (!position) throw new Error('bakeOutlineNormals: geometry has no position attribute');

  const count = position.count;
  // Copied out through the accessors so interleaved buffers work too.
  const px = new Float32Array(count);
  const py = new Float32Array(count);
  const pz = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    px[i] = position.getX(i);
    py[i] = position.getY(i);
    pz[i] = position.getZ(i);
  }

  // --- 1. Cluster by position ------------------------------------------------
  // Cell size is 4x epsilon, not epsilon. With cells the size of the search
  // radius the AABB [p-eps, p+eps] is two cells wide on every axis and always
  // straddles a boundary, so every vertex pays 8-27 probes; at 4x it usually
  // fits in one cell and never needs more than 8. (Measured on a 24k-vertex
  // chunk: 4.0 ms -> 1.1 ms.) Larger cells only lengthen the chains, and the
  // chains stay short because real geometry has no 4 mm feature detail.
  const inverseCell = 1 / Math.max(epsilon * 4, 1e-6);
  const epsilonSq = epsilon * epsilon;
  const clusterOf = new Int32Array(count);
  const clusterFirst = new Int32Array(count);
  let clusters = 0;

  // Open-addressed chain table instead of Map<number, number[]>. Only cluster
  // representatives are inserted, and a hash collision between two different
  // cells is harmless because the exact distance test below is the authority.
  // (The Map version measured 24 ms on a 7k-triangle nature chunk — eight Map
  // probes and an array allocation per vertex. This is the same algorithm with
  // the allocation removed.)
  let capacity = 16;
  while (capacity < count * 2) capacity <<= 1;
  const mask = capacity - 1;
  const head = new Int32Array(capacity).fill(-1);
  const chain = new Int32Array(count).fill(-1);

  for (let i = 0; i < count; i += 1) {
    const x = px[i];
    const y = py[i];
    const z = pz[i];
    // A representative within `epsilon` can only live in the cells this AABB
    // touches, which is 1 or 2 per axis — never the full 27-cell neighbourhood.
    const cx0 = Math.floor((x - epsilon) * inverseCell);
    const cx1 = Math.floor((x + epsilon) * inverseCell);
    const cy0 = Math.floor((y - epsilon) * inverseCell);
    const cy1 = Math.floor((y + epsilon) * inverseCell);
    const cz0 = Math.floor((z - epsilon) * inverseCell);
    const cz1 = Math.floor((z + epsilon) * inverseCell);

    let found = -1;
    for (let cx = cx0; cx <= cx1 && found < 0; cx += 1) {
      for (let cy = cy0; cy <= cy1 && found < 0; cy += 1) {
        for (let cz = cz0; cz <= cz1 && found < 0; cz += 1) {
          let slot = head[hashCell(cx, cy, cz) & mask];
          while (slot >= 0) {
            const dx = px[slot] - x;
            const dy = py[slot] - y;
            const dz = pz[slot] - z;
            if (dx * dx + dy * dy + dz * dz <= epsilonSq) {
              found = clusterOf[slot];
              break;
            }
            slot = chain[slot];
          }
        }
      }
    }

    if (found >= 0) {
      clusterOf[i] = found;
      continue;
    }

    clusterOf[i] = clusters;
    clusterFirst[clusters] = i;
    clusters += 1;
    const key =
      hashCell(
        Math.floor(x * inverseCell),
        Math.floor(y * inverseCell),
        Math.floor(z * inverseCell),
      ) & mask;
    chain[i] = head[key];
    head[key] = i;
  }

  // --- 2. Accumulate angle-weighted face normals per cluster -----------------
  const accumulator = new Float64Array(clusters * 3);
  const index = geometry.getIndex();
  const triangles = index ? index.count / 3 : count / 3;
  const ux = new Float64Array(3);
  const uy = new Float64Array(3);
  const uz = new Float64Array(3);
  const corner = new Int32Array(3);

  for (let t = 0; t < triangles; t += 1) {
    corner[0] = index ? index.getX(t * 3) : t * 3;
    corner[1] = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    corner[2] = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const a = corner[0];
    const b = corner[1];
    const c = corner[2];

    const abx = px[b] - px[a];
    const aby = py[b] - py[a];
    const abz = pz[b] - pz[a];
    const acx = px[c] - px[a];
    const acy = py[c] - py[a];
    const acz = pz[c] - pz[a];

    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const area2 = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (area2 < 1e-20) continue; // degenerate sliver: no direction to contribute
    nx /= area2;
    ny /= area2;
    nz /= area2;

    // Edge vectors leaving each corner, for the interior angles below.
    ux[0] = abx;
    uy[0] = aby;
    uz[0] = abz;
    ux[1] = px[c] - px[b];
    uy[1] = py[c] - py[b];
    uz[1] = pz[c] - pz[b];
    ux[2] = -acx;
    uy[2] = -acy;
    uz[2] = -acz;

    for (let k = 0; k < 3; k += 1) {
      const j = (k + 2) % 3;
      // Outgoing edge k and incoming edge j, reversed to leave the corner too.
      const e1x = ux[k];
      const e1y = uy[k];
      const e1z = uz[k];
      const e2x = -ux[j];
      const e2y = -uy[j];
      const e2z = -uz[j];
      const l1 = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z);
      const l2 = Math.sqrt(e2x * e2x + e2y * e2y + e2z * e2z);
      if (l1 < 1e-12 || l2 < 1e-12) continue;
      const cos = (e1x * e2x + e1y * e2y + e1z * e2z) / (l1 * l2);
      const angle = Math.acos(cos < -1 ? -1 : cos > 1 ? 1 : cos);

      const slot = clusterOf[corner[k]] * 3;
      accumulator[slot] += nx * angle;
      accumulator[slot + 1] += ny * angle;
      accumulator[slot + 2] += nz * angle;
    }
  }

  // --- 3. Normalize per cluster ----------------------------------------------
  const sourceNormal = geometry.getAttribute('normal');
  const clusterNormal = new Float32Array(clusters * 3);
  let degenerate = 0;

  for (let c = 0; c < clusters; c += 1) {
    let nx = accumulator[c * 3];
    let ny = accumulator[c * 3 + 1];
    let nz = accumulator[c * 3 + 2];
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);

    if (length < 1e-12) {
      // Back-to-back faces (a zero-thickness card, or two props whose surfaces
      // are coincident) cancel out. Fall back to the cluster's first vertex
      // normal so the hull still inflates outwards on one side instead of
      // collapsing — and so every copy still agrees on the direction.
      degenerate += 1;
      const seed = clusterFirst[c];
      if (sourceNormal) {
        nx = sourceNormal.getX(seed);
        ny = sourceNormal.getY(seed);
        nz = sourceNormal.getZ(seed);
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }
    } else {
      nx /= length;
      ny /= length;
      nz /= length;
    }

    clusterNormal[c * 3] = nx;
    clusterNormal[c * 3 + 1] = ny;
    clusterNormal[c * 3 + 2] = nz;
  }

  // --- 4. Crease widening, resolved per cluster ------------------------------
  // The sharpest face sharing this position decides how far the whole cluster
  // travels. Taking the minimum (not each copy's own dot) is what keeps the
  // extruded copies coincident, and it errs towards a slightly fatter line at a
  // corner rather than a thin one — which is what ink wants anyway.
  const clusterDot = new Float32Array(clusters).fill(1);
  if (sourceNormal) {
    for (let i = 0; i < count; i += 1) {
      const c = clusterOf[i];
      const dot =
        clusterNormal[c * 3] * sourceNormal.getX(i) +
        clusterNormal[c * 3 + 1] * sourceNormal.getY(i) +
        clusterNormal[c * 3 + 2] * sourceNormal.getZ(i);
      if (dot < clusterDot[c]) clusterDot[c] = dot;
    }
  }

  // --- 5. Write ---------------------------------------------------------------
  const out = new Float32Array(count * 3);
  const scales = new Float32Array(count);
  const clusterSize = new Uint32Array(clusters);
  for (let i = 0; i < count; i += 1) clusterSize[clusterOf[i]] += 1;

  let weldedVertices = 0;
  let sheetVertices = 0;
  let maxScale = 1;
  for (let i = 0; i < count; i += 1) {
    const c = clusterOf[i];
    if (clusterSize[c] > 1) weldedVertices += 1;
    out[i * 3] = clusterNormal[c * 3];
    out[i * 3 + 1] = clusterNormal[c * 3 + 1];
    out[i * 3 + 2] = clusterNormal[c * 3 + 2];

    // A negative cluster cosine means two faces at this position point away from
    // each other: the position is on a **double-sided sheet** (the foliage kit
    // builds its leaves as a card plus a flipped copy), not on a convex corner.
    // 1/cos is meaningless there, and a hull around a zero-thickness card covers
    // the card, so the plant renders as a solid ink blob with slivers of green
    // in it. Scale 0 collapses the hull onto the source surface, where BackSide
    // plus the depth test hides it completely.
    //
    // This is a per-cluster decision, so the solid trunks, rocks and mushrooms
    // merged into the same `nature-chunk-N` BufferGeometry keep their ink; only
    // the card vertices inside that merge opt out. A solid slab is safe: its rim
    // cluster resolves to cos 0, not a negative one.
    const sheet = clusterDot[c] < 0;
    if (sheet) sheetVertices += 1;
    const scale = sheet ? 0 : 1 / Math.min(1, Math.max(MIN_CREASE_DOT, clusterDot[c]));
    scales[i] = scale;
    if (scale > maxScale) maxScale = scale;
  }

  geometry.setAttribute(OUTLINE_NORMAL_ATTRIBUTE, new THREE.BufferAttribute(out, 3));
  geometry.setAttribute(OUTLINE_SCALE_ATTRIBUTE, new THREE.BufferAttribute(scales, 1));

  const stats: OutlineNormalStats = {
    vertices: count,
    clusters,
    weldedVertices,
    degenerate,
    sheetVertices,
    maxScale: Number(maxScale.toFixed(3)),
    millis: Number((performance.now() - started).toFixed(2)),
  };
  geometry.userData[GEOMETRY_KEY] = stats;
  return stats;
}

/** Drops the baked attributes; used by `WorldOutlines.dispose()`. */
export function clearOutlineNormals(geometry: THREE.BufferGeometry): void {
  if (geometry.getAttribute(OUTLINE_NORMAL_ATTRIBUTE)) {
    geometry.deleteAttribute(OUTLINE_NORMAL_ATTRIBUTE);
  }
  if (geometry.getAttribute(OUTLINE_SCALE_ATTRIBUTE)) {
    geometry.deleteAttribute(OUTLINE_SCALE_ATTRIBUTE);
  }
  if (geometry.userData) delete geometry.userData[GEOMETRY_KEY];
}
