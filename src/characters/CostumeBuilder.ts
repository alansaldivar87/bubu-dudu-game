/**
 * The one shared costume builder.
 *
 * Every piece in [catalogue.ts](../systems/economy/catalogue.ts) is 2–4 of the
 * nine shape verbs, and this file is the only place those verbs become geometry.
 * That is deliberate: it is what keeps costumes a *table* (the
 * `VenueCatalogue.ts` pattern) rather than a pile of bespoke per-item mesh code
 * (the `VehicleCatalog.ts` pattern).
 *
 * Draw-call plan — [WARDROBE.md](../../docs/WARDROBE.md) §2.3. Per worn piece:
 *
 * 1. build every part, writing its resolved swatch into a **vertex colour**;
 * 2. `mergeGeometries()` into ONE `BufferGeometry`;
 * 3. draw it with ONE globally shared `MeshToonMaterial({ vertexColors: true })`;
 * 4. draw a second merged geometry, inflated `LINE` along its normals, with ONE
 *    globally shared BackSide `MeshBasicMaterial`.
 *
 * **2 draw calls per worn piece, 0 new materials, 0 new textures.** Recolouring
 * rebuilds one small geometry rather than swapping a material, which is what
 * lets the material stay shared.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CostumePart, CostumePiece, Colourway, SwatchSlot } from '../systems/economy/catalogue';
import { paletteHex, chamferBox, type PaletteName } from '../world/interior/primitives';

/** Same outline stroke the rig uses, so a hat's line weight matches the head's. */
const LINE = 0.04;
/** ART_BIBLE §6.2 #1. The one colour that is never a swatch. */
const ESPRESSO = 0x332621;

const DEG = Math.PI / 180;

let fillMaterial: THREE.MeshToonMaterial | null = null;
let outlineMaterial: THREE.MeshBasicMaterial | null = null;
let gradientMap: THREE.DataTexture | null = null;

/**
 * The globally shared costume materials. Created on first use, never disposed —
 * they outlive every piece, and there are exactly two of them for the whole
 * game no matter how many characters are dressed.
 */
function materials(): { fill: THREE.MeshToonMaterial; outline: THREE.MeshBasicMaterial } {
  if (!fillMaterial || !outlineMaterial) {
    // The rig's quantized 3-step toon ramp, so a costume bands exactly like the
    // fur it sits on instead of reading as a different render style.
    gradientMap = new THREE.DataTexture(new Uint8Array([176, 220, 255]), 3, 1, THREE.RedFormat);
    gradientMap.minFilter = THREE.NearestFilter;
    gradientMap.magFilter = THREE.NearestFilter;
    gradientMap.needsUpdate = true;
    fillMaterial = new THREE.MeshToonMaterial({
      vertexColors: true,
      gradientMap,
      // Capes, aprons and wings are single-sided sheets; without this they
      // vanish when the camera swings behind the character.
      side: THREE.DoubleSide,
    });
    outlineMaterial = new THREE.MeshBasicMaterial({ color: ESPRESSO, side: THREE.BackSide });
  }
  return { fill: fillMaterial, outline: outlineMaterial };
}

/** Resolve a swatch slot against a colourway. `line` is never a swatch. */
function swatch(slot: SwatchSlot, colourway: Colourway): number {
  if (slot === 'line') return ESPRESSO;
  return paletteHex(colourway[slot === 'main' ? 0 : 1]);
}

/** '#rrggbb' for both slots of a colourway — the UI paints its dots with this. */
export function colourwayHex(colourway: Colourway): readonly [main: string, trim: string] {
  const hex = (name: PaletteName): string => `#${paletteHex(name).toString(16).padStart(6, '0')}`;
  return [hex(colourway[0]), hex(colourway[1])];
}

/** A five-point star, used by the wand, the cape and the sparkle boots. */
function starShape(outer: number, innerRatio: number): THREE.Shape {
  const shape = new THREE.Shape();
  const inner = outer * innerRatio;
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner;
    // Start at the top point (-90°) so a star reads upright without a rotation.
    const angle = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

/** How thick a `sheet` is made. See `sheetGeometry` for why it cannot be zero. */
const SHEET_THICKNESS = 0.03;

/**
 * A flat sheet with a shallow cylindrical bend, so a cape or an apron wraps the
 * body instead of reading as a floating rectangle.
 *
 * Built as a slab of two back-to-back surfaces rather than one plane, and that
 * is not cosmetic: `inflate()` builds the outline by pushing vertices along
 * their normals, which only encloses a shape that HAS an inside. Push a single
 * plane and every normal points the same way, so the hull is just the same
 * plane shifted 0.04 forward — coincident from behind, invisible from in front.
 * Capes, wings and scarf tails all rendered as unoutlined pastel slabs until
 * this had two faces to push apart.
 */
function sheetGeometry(halfWidth: number, length: number, bend: number): THREE.BufferGeometry {
  const front = new THREE.PlaneGeometry(halfWidth * 2, length, 8, 8);
  const position = front.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    // z = bend * (x/halfWidth)^2 — a parabola, close enough to a cylinder at
    // these arcs and far cheaper to reason about than a real lathe.
    const t = halfWidth > 0 ? x / halfWidth : 0;
    position.setZ(i, bend * t * t + SHEET_THICKNESS / 2);
  }
  position.needsUpdate = true;
  front.computeVertexNormals();

  const back = flipFaces(front.clone());
  back.translate(0, 0, -SHEET_THICKNESS);

  // The rim between the two faces is left open. At 0.03 rig units it is thinner
  // than the outline that covers it, so closing it would cost triangles for a
  // seam nothing can see.
  const slab = mergeGeometries([front, back], false);
  front.dispose();
  back.dispose();
  // Plane geometry is authored in xy; the catalogue's `length` runs down the
  // body, which is already y. Nothing to rotate.
  return slab;
}

/** Turn a surface inside out: reverse the winding and negate the normals. */
function flipFaces(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const normal = geometry.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < normal.count; i++) {
    normal.setXYZ(i, -normal.getX(i), -normal.getY(i), -normal.getZ(i));
  }
  normal.needsUpdate = true;
  const index = geometry.index;
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      index.setX(i, index.getX(i + 2));
      index.setX(i + 2, a);
    }
    index.needsUpdate = true;
  }
  return geometry;
}

/** One shape verb -> one geometry, centred on its own origin. */
function partGeometry(part: CostumePart): THREE.BufferGeometry {
  const { kind, r, h, r2 } = part;
  switch (kind) {
    case 'dome': {
      const geometry = new THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      if (r > 0) geometry.scale(1, h / r, 1);
      return geometry;
    }
    case 'disc':
      return new THREE.CylinderGeometry(r2 ?? r, r, h, 20);
    case 'cone':
      return new THREE.ConeGeometry(r, h, 16);
    case 'band':
      return new THREE.CylinderGeometry(r, r, h, 20, 1, true);
    case 'ring':
      return new THREE.TorusGeometry(r, r2 ?? 0.02, 8, 20);
    case 'box': {
      const geometry = chamferBox(r * 2, h, (r2 ?? r) * 2);
      // chamferBox builds from y=0 upward; every other verb is origin-centred.
      geometry.translate(0, -h / 2, 0);
      return geometry;
    }
    case 'sheet':
      return sheetGeometry(r, h, r2 ?? 0.25);
    case 'blob':
      return new THREE.SphereGeometry(r, 14, 10);
    case 'star':
      return new THREE.ExtrudeGeometry(starShape(r, r2 ?? 0.45), {
        depth: h,
        bevelEnabled: false,
        curveSegments: 1,
      });
  }
}

/** Paint every vertex of a geometry one colour, so parts can merge into one mesh. */
function paint(geometry: THREE.BufferGeometry, hex: number): void {
  const color = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Drop the index if there is one.
 *
 * `mergeGeometries` refuses a mix of indexed and non-indexed inputs, and the
 * nine verbs are a mix: `star` is an `ExtrudeGeometry` (non-indexed) while the
 * spheres and cylinders are indexed. Flattening is the only merge-safe common
 * form. It happens AFTER `inflate`, so the outline still rides the smooth
 * per-vertex normals rather than shattered face normals.
 */
function flatten(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  let flat = geometry;
  if (geometry.index) {
    flat = geometry.toNonIndexed();
    geometry.dispose();
  }
  // Merge also demands an identical attribute SET, and the verbs disagree:
  // `box` comes from `profileBox`, which builds position + normal only, while
  // the spheres and cylinders carry uv as well. Nothing here samples a uv — the
  // toon gradient is indexed by N·L and colour is per-vertex — so the honest
  // common denominator is to drop everything the shared material never reads.
  for (const name of Object.keys(flat.attributes)) {
    if (name !== 'position' && name !== 'normal') flat.deleteAttribute(name);
  }
  return flat;
}

/** Push every vertex `LINE` along its normal — the rig's outline trick. */
function inflate(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const hull = geometry.clone();
  const position = hull.attributes.position as THREE.BufferAttribute;
  const normal = hull.attributes.normal as THREE.BufferAttribute | undefined;
  if (!normal) return hull;
  for (let i = 0; i < position.count; i++) {
    position.setXYZ(
      i,
      position.getX(i) + normal.getX(i) * LINE,
      position.getY(i) + normal.getY(i) * LINE,
      position.getZ(i) + normal.getZ(i) * LINE,
    );
  }
  position.needsUpdate = true;
  return hull;
}

/** Place one part in the piece's local space. `mirror` flips x and yaw/roll. */
function placed(part: CostumePart, geometry: THREE.BufferGeometry, mirrored: boolean): THREE.BufferGeometry {
  const [x = 0, y = 0, z = 0] = part.at ?? [];
  const [rx = 0, ry = 0, rz = 0] = part.rot ?? [];
  const sign = mirrored ? -1 : 1;
  const matrix = new THREE.Matrix4().compose(
    new THREE.Vector3(x * sign, y, z),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(rx * DEG, ry * DEG * sign, rz * DEG * sign),
    ),
    new THREE.Vector3(1, 1, 1),
  );
  geometry.applyMatrix4(matrix);
  return geometry;
}

/**
 * A worn costume piece: one fill mesh, one outline mesh, and the disposal the
 * rig deliberately does not do for us.
 */
export class CostumeNode extends THREE.Group {
  private readonly owned: THREE.BufferGeometry[] = [];

  constructor(piece: CostumePiece, colourway: Colourway, side: -1 | 1) {
    super();
    this.name = `costume:${piece.id}`;

    const fills: THREE.BufferGeometry[] = [];
    const hulls: THREE.BufferGeometry[] = [];

    for (const part of piece.parts) {
      // `mirror` emits the same part twice; a two-anchor socket (feet) instead
      // mirrors the WHOLE piece via `side`, which is why the left boot is not
      // simply the right boot translated.
      const copies: boolean[] = part.mirror ? [false, true] : [false];
      for (const mirrored of copies) {
        let geometry = placed(part, partGeometry(part), mirrored !== (side < 0));
        // Specks below 0.05 get no hull: at that size the outline would swallow
        // the shape whole.
        const wantsOutline = part.outline ?? part.r >= 0.05;
        const hull = wantsOutline ? flatten(inflate(geometry)) : null;
        geometry = flatten(geometry);
        paint(geometry, swatch(part.color, colourway));
        fills.push(geometry);
        if (hull) {
          // The hull is drawn flat espresso, but merge demands every input carry
          // the same attributes, so it gets a colour buffer too.
          paint(hull, ESPRESSO);
          hulls.push(hull);
        }
      }
    }

    const { fill, outline } = materials();
    const mergedFill = fills.length ? mergeGeometries(fills, false) : null;
    if (mergedFill) {
      this.owned.push(mergedFill);
      const mesh = new THREE.Mesh(mergedFill, fill);
      mesh.castShadow = true;
      this.add(mesh);
    }
    const mergedHull = hulls.length ? mergeGeometries(hulls, false) : null;
    if (mergedHull) {
      this.owned.push(mergedHull);
      this.add(new THREE.Mesh(mergedHull, outline));
    }
    // The per-part geometries were consumed by the merge; only the two merged
    // results are kept alive.
    for (const geometry of [...fills, ...hulls]) geometry.dispose();
  }

  /** Meshes this node adds to the scene — 2 when the piece has an outline. */
  get meshCount(): number {
    return this.children.length;
  }

  dispose(): void {
    for (const geometry of this.owned) geometry.dispose();
    this.owned.length = 0;
    this.clear();
  }
}

/**
 * Build one wearable piece. `side` comes from the rig anchor, so the two-anchor
 * `feet` socket gets a genuine left/right pair rather than two right boots.
 */
export function buildCostume(
  piece: CostumePiece,
  colourwayIndex: number,
  side: -1 | 1 = 1,
): CostumeNode {
  const colourway = piece.colourways[colourwayIndex] ?? piece.colourways[0];
  return new CostumeNode(piece, colourway, side);
}
