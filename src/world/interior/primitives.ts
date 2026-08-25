import * as THREE from 'three';
import { assetFromGeometry, type ModelAsset } from '../AssetLibrary';

/**
 * The no-sharp-corner primitive set (ART_BIBLE §7.1).
 *
 * Everything a venue shell or a piece of furniture is made of is built here, and
 * everything built here flows out through `assetFromGeometry` — so a bakery
 * counter costs exactly what a Kenney tree costs: some triangles in a shared
 * `GeometryBatch('color')`, one material, no extra draw call.
 *
 * The workhorse is `profileBox`: a stack of rectangular (or corner-cut) rings
 * lofted into a closed solid. A chamfered box, a rounded box, a tapered post and
 * a parapet are all the same function with a different ring list, which is why
 * the file is short and why nothing in the world has a 90° edge at eye height.
 *
 * Convention: **every primitive is built with its base on y = 0 and centred on
 * XZ**, so a layout algorithm only ever has to think about a floor position.
 */

/** ART_BIBLE §6 palette. Nothing in this district may use a colour outside it. */
export const PALETTE = {
  espresso: 0x332621,
  cloudCream: 0xfff8f0,
  biscuitTan: 0xc89878,
  toffee: 0xa87a5c,
  warmBlush: 0xf7b2c1,
  honeyBlush: 0xf2b77e,
  berry: 0xee6b8e,
  zenith: 0x56a8e6,
  sky: 0x8fcbf0,
  horizon: 0xd8ecf8,
  shadowViolet: 0x8fa0c8,
  cuteGrass: 0x8cd264,
  deepLeaf: 0x4f9e44,
  meadowGold: 0xc9d96a,
  warmSand: 0xede0c6,
  cocoaSoil: 0x8a6b4f,
  warmSlate: 0x7b7382,
  butter: 0xffd866,
  mint: 0xa6e3cb,
  peach: 0xffbfa0,
  strawberry: 0xf1738c,
  lilac: 0xc6b6f0,
  sageStone: 0xb9c4a8,
} as const;

export type PaletteName = keyof typeof PALETTE;

/**
 * The value above which the cute grade stops telling two colours apart.
 *
 * `AssetLibrary`'s shared shader squares a smoothstepped HSV value
 * (`cuteV = min(smoothstep(0.02, 1.0, sqrt(v)) * 0.94 + 0.10, 1.0)`), and that
 * expression saturates at 1.0 for any linear value above ~0.74 — sRGB ~0.88, or
 * 224/255 on the brightest channel. `cloudCream` (255) and `warmSand` (237) both
 * sit above the line, which is why an interior painted in the two of them renders
 * as one flat white no matter how carefully the palette is authored.
 *
 * Anything that has to read as a distinct surface must land below this.
 */
export const GRADE_FLATTENS_ABOVE = 224;

/**
 * Multiplies an sRGB hex toward black, per channel.
 *
 * The only tonal lever an interior has. There is no AO pass in the renderer and
 * the sun does not reach indoors, so the hemisphere light hands a wall, a floor
 * and the corner between them the exact same indirect term — the difference has
 * to already be in the albedo. Use it to drop a palette colour below
 * `GRADE_FLATTENS_ABOVE` rather than picking a second near-white and hoping.
 */
export function shade(hex: number, k: number): number {
  const ch = (shift: number): number =>
    Math.max(0, Math.min(255, Math.round(((hex >> shift) & 0xff) * k)));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * Blends two sRGB hexes, `t` of the way from `a` to `b`.
 *
 * Pairs with `shade` for interiors. Darkening a saturated accent on its own goes
 * somewhere ugly — the shared grade boosts saturation by 1.45, so a dimmed butter
 * yellow lands on olive, not on tan. Pulling the accent toward a neutral first
 * keeps the venue's identity in the room without the mud.
 */
export function mixHex(a: number, b: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const ch = (shift: number): number =>
    Math.round(((a >> shift) & 0xff) * (1 - k) + ((b >> shift) & 0xff) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * A warm grey. Not a surface colour — the thing interior tones are mixed toward.
 *
 * Slightly red-of-neutral on purpose, because the hemisphere light's ground half
 * is `0x8fa858`, a green, and an indoor surface catches that bounce with nothing
 * to counter it. A wall authored as true grey renders green.
 */
const INTERIOR_NEUTRAL = 0xa8927c;

/**
 * Turns a palette colour into an interior surface tone.
 *
 * Authoring an interior by eye does not work, because the shared cute grade is
 * not a small correction: measured off a real capture, an authored `#B08B5E`
 * renders as `#EEC92D` — value up a third and the blue channel crushed from 94
 * to 45 by the 1.45 saturation boost. Pick tones straight from the palette and
 * the room comes out in fluorescent yellows and pinks.
 *
 * So every interior tone is declared twice over: `value` says how dark to author
 * it so it lands where you meant *after* the lift, and `tint` says how far to
 * pull it toward `INTERIOR_NEUTRAL` so the saturation boost has less to grab.
 * A venue's identity survives in the hue; the lurid version of it does not.
 */
export function interiorTone(hex: number, value: number, tint = 0.5): number {
  return shade(mixHex(hex, INTERIOR_NEUTRAL, tint), value);
}

/** Hex for a palette name, so specs can carry readable colour keys. */
export function paletteHex(name: PaletteName): number {
  return PALETTE[name];
}

/** A ring of the loft: half-extents at a height, with an optional corner cut. */
export type Ring = {
  readonly y: number;
  readonly hx: number;
  readonly hz: number;
  /** > 0 replaces each 90° vertical corner with a 45° cut of this size. */
  readonly corner?: number;
};

/**
 * One ring's outline, as a flat [x, z, x, z, ...] list.
 *
 * `octagon` is decided **once for the whole stack** by `profileBox`, never per
 * ring. Deciding it per ring is a trap: a thin plate's chamfered end ring can have
 * a half-extent smaller than its own corner cut, which used to silently drop that
 * ring to 4 points while its neighbours stayed at 8 and blew the loft up with
 * "rings must share a corner count". Extents are floored above zero for the same
 * reason — a negative half-extent turns a box inside out.
 */
function ringPoints(ring: Ring, octagon: boolean): number[] {
  const hx = Math.max(ring.hx, 1e-4);
  const hz = Math.max(ring.hz, 1e-4);
  if (!octagon) {
    return [-hx, -hz, hx, -hz, hx, hz, -hx, hz];
  }
  const c = Math.max(1e-5, Math.min(ring.corner ?? 0, hx * 0.999, hz * 0.999));
  return [
    -hx + c, -hz,
    hx - c, -hz,
    hx, -hz + c,
    hx, hz - c,
    hx - c, hz,
    -hx + c, hz,
    -hx, hz - c,
    -hx, -hz + c,
  ];
}

/**
 * Lofts a ring stack into a closed solid with flat-shaded faces.
 *
 * Each quad and each cap triangle gets its own vertices, so `computeVertexNormals`
 * produces the crisp storybook facets the kit models already have instead of
 * smearing a bevel into a sphere.
 */
export function profileBox(rings: readonly Ring[]): THREE.BufferGeometry {
  if (rings.length < 2) throw new Error('profileBox needs at least two rings');
  const positions: number[] = [];
  const indices: number[] = [];

  const push = (x: number, y: number, z: number): number => {
    positions.push(x, y, z);
    return positions.length / 3 - 1;
  };

  const octagon = rings.some((ring) => (ring.corner ?? 0) > 1e-5);
  const shapes = rings.map((ring) => ringPoints(ring, octagon));
  const n = octagon ? 8 : 4;

  for (let r = 0; r < rings.length - 1; r += 1) {
    const lower = shapes[r];
    const upper = shapes[r + 1];
    const y0 = rings[r].y;
    const y1 = rings[r + 1].y;
    for (let s = 0; s < n; s += 1) {
      const t = (s + 1) % n;
      const bl = push(lower[s * 2], y0, lower[s * 2 + 1]);
      const br = push(lower[t * 2], y0, lower[t * 2 + 1]);
      const tr = push(upper[t * 2], y1, upper[t * 2 + 1]);
      const tl = push(upper[s * 2], y1, upper[s * 2 + 1]);
      indices.push(bl, tr, br, bl, tl, tr);
    }
  }

  // Caps: fan from vertex 0 of the ring, wound so the bottom faces -Y.
  const bottom = shapes[0];
  const bottomY = rings[0].y;
  const bottomBase = positions.length / 3;
  for (let s = 0; s < n; s += 1) push(bottom[s * 2], bottomY, bottom[s * 2 + 1]);
  for (let s = 1; s < n - 1; s += 1) {
    indices.push(bottomBase, bottomBase + s, bottomBase + s + 1);
  }

  const top = shapes[shapes.length - 1];
  const topY = rings[rings.length - 1].y;
  const topBase = positions.length / 3;
  for (let s = 0; s < n; s += 1) push(top[s * 2], topY, top[s * 2 + 1]);
  for (let s = 1; s < n - 1; s += 1) {
    indices.push(topBase, topBase + s + 1, topBase + s);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** The minimum fillet: 8% of the smallest dimension, hard floor 0.04 (§7.1). */
export function filletFor(...dimensions: number[]): number {
  return Math.max(0.04, Math.min(...dimensions) * 0.08);
}

/**
 * The default solid: a box whose top and bottom edges are chamfered so it
 * catches a highlight instead of dying on a hard edge. 28 triangles.
 */
export function chamferBox(
  width: number,
  height: number,
  depth: number,
  options: { chamfer?: number; corner?: number } = {},
): THREE.BufferGeometry {
  // Clamped against all three dimensions: a 0.04 chamfer on a 0.07-deep sign
  // plate would otherwise eat past the middle of the plate and invert it.
  const c = Math.max(
    0,
    Math.min(
      options.chamfer ?? filletFor(width, height, depth),
      height * 0.45,
      width * 0.45,
      depth * 0.45,
    ),
  );
  const hx = width / 2;
  const hz = depth / 2;
  const corner = options.corner ?? 0;
  return profileBox([
    { y: 0, hx: hx - c, hz: hz - c, corner },
    { y: c, hx, hz, corner },
    { y: height - c, hx, hz, corner },
    { y: height, hx: hx - c, hz: hz - c, corner },
  ]);
}

/**
 * Hand-contact grade: corners cut in plan as well as section, with a two-step
 * cosine roll on the top and bottom edges. ~92 triangles.
 */
export function roundedBox(
  width: number,
  height: number,
  depth: number,
  radius?: number,
): THREE.BufferGeometry {
  const r = Math.min(radius ?? filletFor(width, height, depth) * 1.6, height * 0.45);
  const hx = width / 2;
  const hz = depth / 2;
  const steps = [0, 0.5, 1];
  const rings: Ring[] = [];
  for (const step of steps) {
    const angle = (1 - step) * Math.PI * 0.5;
    const inset = Math.sin(angle) * r;
    rings.push({ y: r - Math.cos(angle) * r, hx: hx - inset, hz: hz - inset, corner: r });
  }
  for (const step of [...steps].reverse()) {
    const angle = (1 - step) * Math.PI * 0.5;
    const inset = Math.sin(angle) * r;
    rings.push({
      y: height - r + Math.cos(angle) * r,
      hx: hx - inset,
      hz: hz - inset,
      corner: r,
    });
  }
  return profileBox(rings);
}

/** Legs, posts and masts. Never a box (§7.1). Base on y = 0. */
export function post(
  radiusBottom: number,
  radiusTop: number,
  height: number,
  segments = 8,
): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments, 1, false);
  geometry.translate(0, height / 2, 0);
  return geometry;
}

/** Plain upright cylinder — drums, tins, cake stands, wheels laid flat. */
export function cylinder(radius: number, height: number, segments = 10): THREE.BufferGeometry {
  return post(radius, radius, height, segments);
}

/** A capped hemisphere-ish dome; `height` squashes it into a cute lid. */
export function dome(radius: number, height = radius, segments = 10): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(radius, segments, Math.max(3, segments >> 1), 0, Math.PI * 2, 0, Math.PI / 2);
  geometry.scale(1, height / radius, 1);
  return geometry;
}

/** Lathed profile for pots, vases, bells and finials. Points are [radius, y]. */
export function lathe(points: readonly (readonly [number, number])[], segments = 10): THREE.BufferGeometry {
  return new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-4), y)),
    segments,
  );
}

/** A cone — parasol tops, ice-cream finials, conical roofs. */
export function cone(radius: number, height: number, segments = 10): THREE.BufferGeometry {
  const geometry = new THREE.ConeGeometry(radius, height, segments, 1, false);
  geometry.translate(0, height / 2, 0);
  return geometry;
}

/**
 * A pitched roof with the mandatory 0.40 overhang, built as a loft from a wide
 * eave ring up to a ridge. `pitch` 0 gives a flat cap, 1 a full gable.
 */
export function gableRoof(
  width: number,
  depth: number,
  rise: number,
  overhang = 0.4,
): THREE.BufferGeometry {
  const hx = width / 2 + overhang;
  const hz = depth / 2 + overhang;
  return profileBox([
    { y: 0, hx: hx - 0.06, hz: hz - 0.06, corner: 0.12 },
    { y: 0.16, hx, hz, corner: 0.12 },
    { y: rise, hx: hx * 0.16, hz, corner: 0.06 },
  ]);
}

/** Flat roof with a parapet lip — the civic/clinic silhouette. */
export function parapetRoof(width: number, depth: number, lip = 0.5): THREE.BufferGeometry {
  const hx = width / 2 + 0.3;
  const hz = depth / 2 + 0.3;
  return profileBox([
    { y: 0, hx: hx - 0.08, hz: hz - 0.08, corner: 0.2 },
    { y: 0.12, hx, hz, corner: 0.2 },
    { y: lip, hx, hz, corner: 0.2 },
    { y: lip + 0.1, hx: hx - 0.1, hz: hz - 0.1, corner: 0.2 },
  ]);
}

// ---------------------------------------------------------------------------
// Part assembly
// ---------------------------------------------------------------------------

/** A baked, coloured piece of procedural geometry plus where it goes. */
export type ShellPart = {
  readonly asset: ModelAsset;
  readonly matrix: THREE.Matrix4;
};

const IDENTITY = new THREE.Matrix4();

/**
 * Accumulates coloured geometry into `ShellPart[]`.
 *
 * Each `add` bakes one flat colour through `assetFromGeometry`, which is the
 * seam WORLD_STANDARDS §7.4 requires: the result concatenates into the same
 * `GeometryBatch('color')` as everything else and rides `library.material('nature')`.
 */
export class PartBuilder {
  private readonly items: ShellPart[] = [];
  private triangleCount = 0;

  constructor(private readonly prefix: string) {}

  get parts(): readonly ShellPart[] {
    return this.items;
  }

  get triangles(): number {
    return this.triangleCount;
  }

  /**
   * Bakes `geometry` at `colorHex`. `place` is applied on top of the geometry's
   * own local transform; pass `at()` to build one.
   */
  add(geometry: THREE.BufferGeometry, colorHex: number, place?: THREE.Matrix4): this {
    const asset = assetFromGeometry(`${this.prefix}-${this.items.length}`, geometry, colorHex);
    this.items.push({ asset, matrix: (place ?? IDENTITY).clone() });
    this.triangleCount += asset.triangles;
    return this;
  }

  /** Merges another builder's parts, optionally under a transform. */
  merge(other: PartBuilder, place?: THREE.Matrix4): this {
    for (const part of other.parts) {
      const matrix = place ? place.clone().multiply(part.matrix) : part.matrix.clone();
      this.items.push({ asset: part.asset, matrix });
    }
    this.triangleCount += other.triangles;
    return this;
  }
}

/**
 * Collapses a part list into a single `ModelAsset`.
 *
 * A shop is authored as ~40 coloured solids; if each stayed its own asset the
 * city batcher would do 40 `add` calls per building. Flattening here means a
 * whole venue enters `GeometryBatch` exactly like one Kenney GLB does, and the
 * per-part colours survive because the batch mode is `'color'` either way.
 */
export function bakeParts(id: string, parts: readonly ShellPart[]): ModelAsset | null {
  let vertexCount = 0;
  let indexCount = 0;
  for (const part of parts) {
    vertexCount += part.asset.position.length / 3;
    indexCount += part.asset.index.length;
  }
  if (indexCount === 0) return null;

  const position = new Float32Array(vertexCount * 3);
  const normal = new Float32Array(vertexCount * 3);
  const color = new Float32Array(vertexCount * 3);
  const index = new Uint32Array(indexCount);

  const normalMatrix = new THREE.Matrix3();
  const vector = new THREE.Vector3();
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

  let vertexBase = 0;
  let indexHead = 0;
  for (const part of parts) {
    const source = part.asset;
    const count = source.position.length / 3;
    normalMatrix.getNormalMatrix(part.matrix);

    for (let i = 0; i < count; i += 1) {
      vector
        .set(source.position[i * 3], source.position[i * 3 + 1], source.position[i * 3 + 2])
        .applyMatrix4(part.matrix);
      const o = (vertexBase + i) * 3;
      position[o] = vector.x;
      position[o + 1] = vector.y;
      position[o + 2] = vector.z;
      min.min(vector);
      max.max(vector);

      vector
        .set(source.normal[i * 3], source.normal[i * 3 + 1], source.normal[i * 3 + 2])
        .applyMatrix3(normalMatrix)
        .normalize();
      normal[o] = vector.x;
      normal[o + 1] = vector.y;
      normal[o + 2] = vector.z;

      const sourceColor = source.color;
      if (sourceColor) {
        color[o] = sourceColor[i * 3];
        color[o + 1] = sourceColor[i * 3 + 1];
        color[o + 2] = sourceColor[i * 3 + 2];
      }
    }

    for (let i = 0; i < source.index.length; i += 1) {
      index[indexHead + i] = vertexBase + source.index[i];
    }
    indexHead += source.index.length;
    vertexBase += count;
  }

  return {
    id,
    kit: 'nature',
    position,
    normal,
    color,
    uv: null,
    index,
    surface: null,
    triangles: indexCount / 3,
    size: max.clone().sub(min),
    min: min.clone(),
  };
}

const scratchPosition = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchEuler = new THREE.Euler();
const scratchScale = new THREE.Vector3();

/** Compose a placement matrix: translate, then yaw, then uniform scale. */
export function at(x: number, y: number, z: number, yaw = 0, scale = 1): THREE.Matrix4 {
  scratchPosition.set(x, y, z);
  scratchEuler.set(0, yaw, 0);
  scratchQuaternion.setFromEuler(scratchEuler);
  scratchScale.setScalar(scale);
  return new THREE.Matrix4().compose(scratchPosition, scratchQuaternion, scratchScale);
}

/** Non-uniform variant, for stretching one primitive into a family of props. */
export function atScaled(
  x: number,
  y: number,
  z: number,
  yaw: number,
  sx: number,
  sy: number,
  sz: number,
): THREE.Matrix4 {
  scratchPosition.set(x, y, z);
  scratchEuler.set(0, yaw, 0);
  scratchQuaternion.setFromEuler(scratchEuler);
  scratchScale.set(sx, sy, sz);
  return new THREE.Matrix4().compose(scratchPosition, scratchQuaternion, scratchScale);
}
