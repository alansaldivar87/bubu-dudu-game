import * as THREE from 'three';
import { GeometryBatch } from '../AssetLibrary';
import { CLEAR_HEIGHT, type AnchorPoint, type Collider, type PlacedVenue, type Rng, type VenueId } from '../VenueCatalogue';
import {
  PALETTE,
  PartBuilder,
  at,
  bakeParts,
  chamferBox,
  cone,
  cylinder,
  dome,
  lathe,
  post,
  roundedBox,
  type PaletteName,
} from './primitives';

/**
 * Furniture, and the rule that decides where it goes.
 *
 * ART_BIBLE puts the bar at **8-12 props per room** — below that a shop reads as
 * an empty box with a counter in it, which is the single most common way a
 * hobby world looks unfinished. Every set here clears the bar, and every set is
 * *specific*: the bakery has an oven and bread racks, the clinic has beds and a
 * curtain rail, the school has desks facing a blackboard. Swapping a bakery for a
 * school must change what you see through the window, not just the wall colour.
 *
 * The layout is a pure function of the room and a seeded stream, so the same seed
 * always produces the same shop and a screenshot baseline can be trusted.
 *
 * ### Cost
 *
 * A finished room is **one merged mesh**: every piece is baked to a colour-vertex
 * `ModelAsset` and concatenated, so ten props cost one draw call, not ten. The
 * ceiling is a second mesh so it can be hidden — and it ships hidden, because a
 * lid over the room turns a lit interior into a black hole seen from the street.
 *
 * ### Deviation from the WORLD_STANDARDS §7.3 seam
 *
 * `createInteriorSystem` takes the shared kit material as a third argument.
 * The declared two-argument form cannot build a mesh: `AssetLibrary` owns the
 * only `vertexColors` material in the world and there is no global to reach it
 * through. Everything else matches.
 */

export type PieceId =
  | 'counter' | 'counterL' | 'displayCase' | 'register' | 'breadRack' | 'oven'
  | 'roundTable' | 'longTable' | 'chair' | 'stool' | 'booth' | 'shelf' | 'bookcase'
  | 'bed' | 'hospitalBed' | 'ivStand' | 'receptionDesk' | 'schoolDesk' | 'blackboard'
  | 'lockers' | 'sofa' | 'rug' | 'pottedPlant' | 'floorLamp' | 'pendantLamp'
  | 'wallArt' | 'wallClock' | 'fridge' | 'crate' | 'barrel' | 'coatRack'
  | 'publicBench' | 'vendingMachine' | 'piano' | 'gymRack' | 'kennel';

export interface PieceSpec {
  readonly id: PieceId;
  readonly size: { readonly w: number; readonly h: number; readonly d: number };
  readonly triangles: number;
  readonly wall: 'back' | 'left' | 'right' | 'any' | 'island';
  readonly priority: number;
  readonly minCount: number;
  readonly maxCount: number;
  readonly topAnchor: boolean;
  readonly interactAnchor: AnchorPoint['kind'] | null;
  /** Extension: where the piece attaches. Wall art does not stand on the floor. */
  readonly mount: 'floor' | 'wall' | 'ceiling';
}

export interface Placement {
  readonly piece: PieceId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly color: PaletteName;
}

export interface RoomSpec {
  readonly venue: VenueId;
  readonly roomIndex: number;
  readonly width: number;
  readonly depth: number;
  /** ALWAYS 2.70 (§1.6). */
  readonly clearHeight: number;
  readonly doorApron: { readonly t: number; readonly width: number };
  readonly set: string;
}

export interface InteriorBuild {
  readonly venue: VenueId;
  readonly furniture: THREE.Mesh;
  readonly ceiling: THREE.Mesh;
  readonly colliders: readonly Collider[];
  readonly anchors: readonly AnchorPoint[];
  readonly placements: readonly Placement[];
  readonly triangles: number;
}

export interface InteriorSystem {
  update(playerX: number, playerZ: number): void;
  forceBuild(venue: VenueId): InteriorBuild | null;
  readonly diagnostics: {
    resident: number;
    triangles: number;
    drawCalls: number;
    builtTotal: number;
    evicted: number;
  };
  dispose(): void;
}

// --- Piece table -------------------------------------------------------------

function piece(
  id: PieceId,
  w: number,
  h: number,
  d: number,
  wall: PieceSpec['wall'],
  options: Partial<Omit<PieceSpec, 'id' | 'size' | 'wall'>> = {},
): PieceSpec {
  return {
    id,
    size: { w, h, d },
    triangles: options.triangles ?? 240,
    wall,
    priority: options.priority ?? 5,
    minCount: options.minCount ?? 1,
    maxCount: options.maxCount ?? 4,
    topAnchor: options.topAnchor ?? false,
    interactAnchor: options.interactAnchor ?? null,
    mount: options.mount ?? 'floor',
  };
}

export const PIECES: Readonly<Record<PieceId, PieceSpec>> = {
  counter: piece('counter', 2.4, 1.05, 0.7, 'any', { interactAnchor: 'counter', topAnchor: true, priority: 9 }),
  counterL: piece('counterL', 2.4, 1.05, 2.0, 'left', { interactAnchor: 'counter', priority: 8 }),
  displayCase: piece('displayCase', 1.6, 1.45, 0.7, 'any', { interactAnchor: 'counter', priority: 9 }),
  register: piece('register', 0.5, 0.45, 0.4, 'island', { priority: 3 }),
  breadRack: piece('breadRack', 1.4, 1.8, 0.5, 'back', { priority: 7 }),
  oven: piece('oven', 1.3, 1.7, 0.8, 'back', { priority: 7 }),
  roundTable: piece('roundTable', 1.1, 0.78, 1.1, 'island', { interactAnchor: 'bench', priority: 6 }),
  longTable: piece('longTable', 2.2, 0.78, 0.95, 'island', { interactAnchor: 'bench', priority: 6 }),
  chair: piece('chair', 0.5, 0.92, 0.5, 'island', { priority: 4, maxCount: 8 }),
  stool: piece('stool', 0.44, 0.72, 0.44, 'island', { priority: 3, maxCount: 6 }),
  booth: piece('booth', 1.8, 1.35, 0.85, 'right', { interactAnchor: 'bench', priority: 6 }),
  shelf: piece('shelf', 1.6, 2.0, 0.42, 'any', { priority: 6 }),
  bookcase: piece('bookcase', 1.5, 2.2, 0.42, 'any', { priority: 7 }),
  bed: piece('bed', 1.2, 0.85, 2.0, 'left', { priority: 6 }),
  hospitalBed: piece('hospitalBed', 1.1, 1.0, 2.1, 'left', { interactAnchor: 'bench', priority: 8 }),
  ivStand: piece('ivStand', 0.4, 1.9, 0.4, 'island', { priority: 3 }),
  receptionDesk: piece('receptionDesk', 2.6, 1.1, 1.0, 'any', { interactAnchor: 'desk', priority: 9 }),
  schoolDesk: piece('schoolDesk', 1.1, 0.78, 1.05, 'island', { interactAnchor: 'desk', priority: 7, maxCount: 8 }),
  blackboard: piece('blackboard', 2.4, 1.55, 0.16, 'back', { mount: 'wall', priority: 9 }),
  lockers: piece('lockers', 1.8, 1.85, 0.5, 'any', { priority: 5 }),
  sofa: piece('sofa', 2.0, 0.88, 0.9, 'any', { interactAnchor: 'bench', priority: 6 }),
  rug: piece('rug', 2.4, 0.05, 1.7, 'island', { priority: 2 }),
  pottedPlant: piece('pottedPlant', 0.62, 1.15, 0.62, 'island', { priority: 3, maxCount: 5 }),
  floorLamp: piece('floorLamp', 0.5, 1.75, 0.5, 'island', { priority: 3 }),
  pendantLamp: piece('pendantLamp', 0.55, 0.75, 0.55, 'island', { mount: 'ceiling', priority: 4, maxCount: 4 }),
  wallArt: piece('wallArt', 0.95, 0.72, 0.1, 'any', { mount: 'wall', priority: 3 }),
  wallClock: piece('wallClock', 0.52, 0.52, 0.1, 'back', { mount: 'wall', priority: 2 }),
  fridge: piece('fridge', 0.95, 1.9, 0.75, 'any', { priority: 6 }),
  crate: piece('crate', 0.75, 0.62, 0.75, 'island', { priority: 3, maxCount: 6 }),
  barrel: piece('barrel', 0.62, 0.92, 0.62, 'island', { priority: 3, maxCount: 4 }),
  coatRack: piece('coatRack', 0.55, 1.8, 0.55, 'island', { priority: 3 }),
  publicBench: piece('publicBench', 1.8, 0.9, 0.6, 'any', { interactAnchor: 'bench', priority: 5 }),
  vendingMachine: piece('vendingMachine', 0.95, 1.9, 0.7, 'any', { priority: 5 }),
  piano: piece('piano', 1.55, 1.2, 0.75, 'back', { priority: 8 }),
  gymRack: piece('gymRack', 1.9, 1.25, 0.65, 'any', { priority: 7 }),
  kennel: piece('kennel', 0.95, 0.85, 0.95, 'island', { priority: 5, maxCount: 4 }),
};

// --- Geometry ----------------------------------------------------------------

const DARK = PALETTE.espresso;
const CREAM = PALETTE.cloudCream;
const GLASS = PALETTE.horizon;

/** Four tapered legs — never boxes (§7.1). */
function legs(parts: PartBuilder, w: number, d: number, h: number, color: number): void {
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.add(post(0.075, 0.055, h, 6), color, at(sx * (w / 2 - 0.13), 0, sz * (d / 2 - 0.13)));
    }
  }
}

function shelves(parts: PartBuilder, w: number, h: number, d: number, color: number, count: number): void {
  parts.add(chamferBox(0.12, h, d), color, at(-w / 2 + 0.06, 0, 0));
  parts.add(chamferBox(0.12, h, d), color, at(w / 2 - 0.06, 0, 0));
  for (let i = 0; i < count; i += 1) {
    parts.add(chamferBox(w - 0.16, 0.09, d), color, at(0, 0.28 + (i * (h - 0.4)) / count, 0));
  }
}

/**
 * Builds one piece, base on y = 0, facing +Z.
 *
 * `color` is the piece's body; `accent` is used for the parts a real object would
 * have made from a different material — a counter top, a mattress, a lampshade.
 */
export function buildPiece(id: PieceId, color: number, accent: number, rng: Rng): PartBuilder {
  const parts = new PartBuilder(`piece-${id}`);
  const s = PIECES[id].size;

  switch (id) {
    case 'counter':
    case 'counterL': {
      const runs: readonly [number, number, number, number][] =
        id === 'counter'
          ? [[s.w, s.d, 0, 0]]
          : [[s.w, 0.7, 0, -s.d / 2 + 0.35], [0.7, s.d - 0.7, -s.w / 2 + 0.35, 0.35]];
      for (const [w, d, x, z] of runs) {
        parts.add(chamferBox(w, 0.92, d, { corner: 0.1 }), color, at(x, 0, z));
        parts.add(chamferBox(w + 0.12, 0.11, d + 0.12, { corner: 0.12 }), accent, at(x, 0.92, z));
        parts.add(chamferBox(w - 0.3, 0.35, 0.06), CREAM, at(x, 0.3, z + d / 2 + 0.02));
      }
      break;
    }
    case 'displayCase': {
      parts.add(chamferBox(s.w, 0.72, s.d, { corner: 0.1 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w + 0.1, 0.09, s.d + 0.1), accent, at(0, 0.72, 0));
      parts.add(roundedBox(s.w - 0.08, 0.62, s.d - 0.08, 0.06), GLASS, at(0, 0.81, 0));
      for (let i = 0; i < 4; i += 1) {
        const x = -s.w / 2 + 0.28 + (i * (s.w - 0.56)) / 3;
        parts.add(cylinder(0.13, 0.1, 8), accent, at(x, 0.85, 0));
        parts.add(dome(0.13, 0.14, 8), i % 2 === 0 ? PALETTE.strawberry : PALETTE.butter, at(x, 0.95, 0));
      }
      parts.add(chamferBox(s.w - 0.1, 0.08, s.d - 0.1), CREAM, at(0, 1.36, 0));
      break;
    }
    case 'register': {
      parts.add(chamferBox(s.w, 0.28, s.d, { corner: 0.06 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.1, 0.22, 0.1), DARK, at(0, 0.28, -0.1));
      parts.add(chamferBox(s.w - 0.16, 0.16, 0.06), GLASS, at(0, 0.32, -0.05));
      break;
    }
    case 'breadRack': {
      shelves(parts, s.w, s.h, s.d, color, 4);
      for (let i = 0; i < 4; i += 1) {
        const y = 0.37 + (i * (s.h - 0.4)) / 4;
        for (let j = 0; j < 3; j += 1) {
          parts.add(
            dome(0.16, 0.13, 6),
            j % 2 === 0 ? PALETTE.biscuitTan : PALETTE.honeyBlush,
            at(-s.w / 2 + 0.35 + j * 0.35, y, 0),
          );
        }
      }
      break;
    }
    case 'oven': {
      parts.add(chamferBox(s.w, 1.15, s.d, { corner: 0.12 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.24, 0.62, 0.1), DARK, at(0, 0.32, s.d / 2 + 0.02));
      parts.add(chamferBox(s.w - 0.42, 0.42, 0.06), GLASS, at(0, 0.42, s.d / 2 + 0.06));
      parts.add(chamferBox(s.w - 0.24, 0.1, 0.12), accent, at(0, 0.98, s.d / 2 + 0.04));
      for (const side of [-1, 1]) {
        parts.add(cylinder(0.07, 0.09, 8), accent, at(side * 0.3, 1.05, s.d / 2 + 0.04));
      }
      parts.add(chamferBox(s.w + 0.2, 0.24, s.d + 0.16, { corner: 0.1 }), accent, at(0, 1.15, 0));
      parts.add(cylinder(0.16, 0.45, 8), DARK, at(0, 1.39, -0.12));
      break;
    }
    case 'roundTable': {
      parts.add(cylinder(s.w / 2, 0.1, 12), accent, at(0, 0.68, 0));
      parts.add(post(0.12, 0.09, 0.68, 8), color, at(0, 0, 0));
      parts.add(cylinder(0.3, 0.07, 10), color, at(0, 0, 0));
      break;
    }
    case 'longTable': {
      parts.add(chamferBox(s.w, 0.11, s.d, { corner: 0.08 }), accent, at(0, 0.67, 0));
      legs(parts, s.w, s.d, 0.67, color);
      break;
    }
    case 'chair': {
      parts.add(chamferBox(s.w, 0.1, s.d, { corner: 0.07 }), accent, at(0, 0.42, 0));
      parts.add(roundedBox(s.w, 0.48, 0.1, 0.07), color, at(0, 0.52, -s.d / 2 + 0.05));
      legs(parts, s.w, s.d, 0.42, color);
      break;
    }
    case 'stool': {
      parts.add(cylinder(s.w / 2, 0.11, 10), accent, at(0, 0.6, 0));
      for (let i = 0; i < 3; i += 1) {
        const a = (i / 3) * Math.PI * 2;
        parts.add(post(0.05, 0.04, 0.6, 6), color, at(Math.cos(a) * 0.14, 0, Math.sin(a) * 0.14));
      }
      break;
    }
    case 'booth': {
      parts.add(chamferBox(s.w, 0.42, s.d, { corner: 0.12 }), color, at(0, 0, 0));
      parts.add(roundedBox(s.w, 0.16, s.d - 0.08, 0.07), accent, at(0, 0.42, 0));
      parts.add(roundedBox(s.w, 0.95, 0.18, 0.09), color, at(0, 0.42, -s.d / 2 + 0.09));
      for (const side of [-1, 1]) {
        parts.add(roundedBox(0.16, 0.32, s.d - 0.1, 0.07), accent, at(side * (s.w / 2 - 0.08), 0.42, 0));
      }
      break;
    }
    case 'shelf':
    case 'bookcase': {
      shelves(parts, s.w, s.h, s.d, color, id === 'shelf' ? 4 : 5);
      const rows = id === 'shelf' ? 4 : 5;
      const hues = [PALETTE.strawberry, PALETTE.butter, PALETTE.mint, PALETTE.lilac, PALETTE.zenith];
      for (let i = 0; i < rows; i += 1) {
        const y = 0.37 + (i * (s.h - 0.4)) / rows;
        for (let j = 0; j < 4; j += 1) {
          const w = 0.12 + rng() * 0.1;
          parts.add(
            chamferBox(w, 0.32, s.d - 0.12),
            hues[(i + j) % hues.length],
            at(-s.w / 2 + 0.24 + j * 0.34, y, 0),
          );
        }
      }
      break;
    }
    case 'bed':
    case 'hospitalBed': {
      parts.add(chamferBox(s.w, 0.36, s.d, { corner: 0.1 }), color, at(0, 0.12, 0));
      parts.add(roundedBox(s.w - 0.1, 0.24, s.d - 0.2, 0.08), CREAM, at(0, 0.48, 0));
      parts.add(roundedBox(s.w - 0.3, 0.16, 0.5, 0.07), accent, at(0, 0.7, -s.d / 2 + 0.42));
      parts.add(roundedBox(s.w - 0.06, 0.1, s.d * 0.5, 0.06), accent, at(0, 0.7, s.d * 0.2));
      parts.add(roundedBox(s.w, 0.55, 0.12, 0.08), color, at(0, 0.36, -s.d / 2 + 0.06));
      if (id === 'hospitalBed') {
        for (const side of [-1, 1]) {
          parts.add(chamferBox(0.08, 0.42, s.d * 0.5), CREAM, at(side * (s.w / 2 - 0.04), 0.48, 0));
        }
        parts.add(cylinder(0.06, 0.34, 6), PALETTE.warmSlate, at(0, 0, s.d / 2 - 0.1));
      } else {
        legs(parts, s.w, s.d, 0.12, DARK);
      }
      break;
    }
    case 'ivStand': {
      parts.add(post(0.05, 0.04, 1.6, 6), PALETTE.warmSlate, at(0, 0, 0));
      parts.add(cylinder(0.16, 0.05, 8), PALETTE.warmSlate, at(0, 0, 0));
      parts.add(chamferBox(0.28, 0.05, 0.06), PALETTE.warmSlate, at(0.1, 1.6, 0));
      parts.add(roundedBox(0.2, 0.32, 0.1, 0.05), PALETTE.mint, at(0.2, 1.26, 0));
      break;
    }
    case 'receptionDesk': {
      const segments: readonly [number, number, number, number][] = [
        [1.2, 0, -0.1, 0],
        [1.0, -0.95, 0.22, 0.42],
        [1.0, 0.95, 0.22, -0.42],
      ];
      for (const [w, x, z, yaw] of segments) {
        parts.add(chamferBox(w, 0.95, 0.6, { corner: 0.1 }), color, at(x, 0, z, yaw));
        parts.add(chamferBox(w + 0.14, 0.12, 0.74, { corner: 0.12 }), accent, at(x, 0.95, z, yaw));
      }
      parts.add(chamferBox(0.5, 0.3, 0.4, { corner: 0.08 }), CREAM, at(0, 1.07, -0.1));
      break;
    }
    case 'schoolDesk': {
      parts.add(chamferBox(s.w, 0.09, 0.6, { corner: 0.06 }), accent, at(0, 0.66, -0.15));
      parts.add(chamferBox(s.w - 0.1, 0.14, 0.5), color, at(0, 0.52, -0.15));
      for (const side of [-1, 1]) {
        parts.add(post(0.06, 0.05, 0.52, 6), PALETTE.warmSlate, at(side * (s.w / 2 - 0.12), 0, -0.15));
      }
      parts.add(chamferBox(0.44, 0.08, 0.42, { corner: 0.06 }), color, at(0, 0.4, 0.32));
      parts.add(roundedBox(0.44, 0.4, 0.08, 0.06), color, at(0, 0.48, 0.52));
      for (const side of [-1, 1]) {
        parts.add(post(0.05, 0.04, 0.4, 6), PALETTE.warmSlate, at(side * 0.16, 0, 0.32));
      }
      break;
    }
    case 'blackboard': {
      parts.add(chamferBox(s.w, s.h, 0.1, { corner: 0.08 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.22, s.h - 0.24, 0.06), PALETTE.deepLeaf, at(0, 0.12, 0.06));
      parts.add(chamferBox(s.w - 0.3, 0.1, 0.16), accent, at(0, 0.08, 0.1));
      for (let i = 0; i < 3; i += 1) {
        parts.add(chamferBox(0.5, 0.07, 0.03), CREAM, at(-0.5 + i * 0.5, 0.6 + i * 0.28, 0.1));
      }
      break;
    }
    case 'lockers': {
      for (let i = 0; i < 3; i += 1) {
        const x = -s.w / 2 + 0.3 + (i * (s.w - 0.6)) / 2;
        parts.add(chamferBox(s.w / 3 - 0.05, s.h, s.d, { corner: 0.08 }), color, at(x, 0, 0));
        parts.add(chamferBox(s.w / 3 - 0.22, 0.1, 0.06), accent, at(x, 1.5, s.d / 2 + 0.02));
        parts.add(cylinder(0.05, 0.08, 6), accent, at(x + 0.16, 1.0, s.d / 2 + 0.04));
      }
      break;
    }
    case 'sofa': {
      parts.add(chamferBox(s.w, 0.4, s.d, { corner: 0.14 }), color, at(0, 0, 0));
      parts.add(roundedBox(s.w - 0.3, 0.2, s.d - 0.16, 0.09), accent, at(0, 0.4, 0.04));
      parts.add(roundedBox(s.w, 0.5, 0.22, 0.1), color, at(0, 0.4, -s.d / 2 + 0.11));
      for (const side of [-1, 1]) {
        parts.add(roundedBox(0.24, 0.32, s.d, 0.1), color, at(side * (s.w / 2 - 0.12), 0.4, 0));
      }
      parts.add(roundedBox(0.42, 0.14, 0.4, 0.06), CREAM, at(-0.4, 0.6, 0.02));
      break;
    }
    case 'rug': {
      parts.add(roundedBox(s.w, 0.04, s.d, 0.12), color, at(0, 0.005, 0));
      parts.add(roundedBox(s.w - 0.5, 0.03, s.d - 0.4, 0.1), accent, at(0, 0.03, 0));
      break;
    }
    case 'pottedPlant': {
      parts.add(lathe([[0.0, 0], [0.26, 0], [0.3, 0.4], [0.26, 0.46], [0.0, 0.46]], 8), color, at(0, 0, 0));
      parts.add(dome(0.32, 0.44, 8), PALETTE.deepLeaf, at(0, 0.42, 0));
      parts.add(dome(0.22, 0.3, 8), PALETTE.cuteGrass, at(0.1, 0.66, -0.05));
      break;
    }
    case 'floorLamp': {
      parts.add(cylinder(0.22, 0.06, 10), DARK, at(0, 0, 0));
      parts.add(post(0.05, 0.04, 1.35, 6), DARK, at(0, 0.06, 0));
      parts.add(cone(0.3, 0.38, 10), accent, at(0, 1.72, 0));
      parts.add(dome(0.17, 0.16, 8), PALETTE.butter, at(0, 1.4, 0));
      break;
    }
    case 'pendantLamp': {
      parts.add(cylinder(0.03, 0.42, 6), DARK, at(0, 0.33, 0));
      parts.add(cone(0.27, 0.3, 10), accent, at(0, 0.33, 0));
      parts.add(dome(0.16, 0.14, 8), PALETTE.butter, at(0, 0.24, 0));
      break;
    }
    case 'wallArt': {
      parts.add(chamferBox(s.w, s.h, 0.08, { corner: 0.05 }), accent, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.14, s.h - 0.14, 0.05), color, at(0, 0.07, 0.05));
      parts.add(dome(0.16, 0.12, 8), PALETTE.butter, at(-0.16, 0.34, 0.08));
      break;
    }
    case 'wallClock': {
      // Octagonal plates, not cylinders: `at` only carries yaw, so a lathe disc
      // would lie on the floor like a dropped coin instead of facing the room.
      parts.add(chamferBox(s.w, s.h, 0.07, { corner: s.w * 0.3 }), accent, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.1, s.h - 0.1, 0.05, { corner: s.w * 0.28 }), CREAM, at(0, 0.05, 0.05));
      parts.add(chamferBox(0.04, 0.17, 0.03), DARK, at(0, 0.24, 0.09));
      parts.add(chamferBox(0.13, 0.04, 0.03), DARK, at(0.06, 0.25, 0.09));
      break;
    }
    case 'fridge': {
      parts.add(chamferBox(s.w, s.h, s.d, { corner: 0.1 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.12, 0.06, 0.06), accent, at(0, 1.2, s.d / 2 + 0.01));
      parts.add(chamferBox(0.08, 0.5, 0.1), accent, at(s.w / 2 - 0.18, 1.3, s.d / 2 + 0.04));
      parts.add(chamferBox(0.08, 0.5, 0.1), accent, at(s.w / 2 - 0.18, 0.5, s.d / 2 + 0.04));
      parts.add(chamferBox(s.w - 0.3, 0.9, 0.05), GLASS, at(0, 0.2, s.d / 2 + 0.03));
      break;
    }
    case 'crate': {
      parts.add(chamferBox(s.w, s.h, s.d, { corner: 0.07 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w + 0.03, 0.09, s.d + 0.03), accent, at(0, 0.12, 0));
      parts.add(chamferBox(s.w + 0.03, 0.09, s.d + 0.03), accent, at(0, 0.42, 0));
      break;
    }
    case 'barrel': {
      parts.add(
        lathe([[0.0, 0], [0.24, 0], [0.31, 0.3], [0.31, 0.62], [0.24, 0.9], [0.0, 0.9]], 10),
        color,
        at(0, 0, 0),
      );
      parts.add(cylinder(0.32, 0.07, 10), accent, at(0, 0.24, 0));
      parts.add(cylinder(0.32, 0.07, 10), accent, at(0, 0.6, 0));
      break;
    }
    case 'coatRack': {
      parts.add(cylinder(0.24, 0.06, 10), DARK, at(0, 0, 0));
      parts.add(post(0.06, 0.045, 1.7, 6), color, at(0, 0.06, 0));
      for (let i = 0; i < 4; i += 1) {
        const a = (i / 4) * Math.PI * 2;
        parts.add(chamferBox(0.24, 0.05, 0.05), accent, at(Math.cos(a) * 0.12, 1.6, Math.sin(a) * 0.12, a));
      }
      break;
    }
    case 'publicBench': {
      parts.add(chamferBox(s.w, 0.12, s.d - 0.1, { corner: 0.08 }), color, at(0, 0.44, 0));
      parts.add(roundedBox(s.w, 0.42, 0.12, 0.06), color, at(0, 0.56, -s.d / 2 + 0.08));
      for (const side of [-1, 1]) {
        parts.add(post(0.09, 0.07, 0.44, 6), accent, at(side * (s.w / 2 - 0.2), 0, -0.14));
        parts.add(post(0.09, 0.07, 0.44, 6), accent, at(side * (s.w / 2 - 0.2), 0, 0.16));
      }
      break;
    }
    case 'vendingMachine': {
      parts.add(chamferBox(s.w, s.h, s.d, { corner: 0.09 }), color, at(0, 0, 0));
      parts.add(chamferBox(s.w - 0.2, 1.15, 0.06), GLASS, at(0, 0.6, s.d / 2 + 0.02));
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          parts.add(
            chamferBox(0.17, 0.22, 0.05),
            [PALETTE.strawberry, PALETTE.butter, PALETTE.mint][(row + col) % 3],
            at(-0.24 + col * 0.24, 0.72 + row * 0.32, s.d / 2 + 0.05),
          );
        }
      }
      parts.add(chamferBox(s.w - 0.3, 0.28, 0.08), accent, at(0, 0.2, s.d / 2 + 0.02));
      break;
    }
    case 'piano': {
      parts.add(chamferBox(s.w, 0.85, s.d, { corner: 0.1 }), color, at(0, 0.24, 0));
      parts.add(chamferBox(s.w + 0.1, 0.12, s.d + 0.12, { corner: 0.1 }), accent, at(0, 1.09, 0));
      parts.add(chamferBox(s.w - 0.2, 0.09, 0.3), CREAM, at(0, 0.72, s.d / 2 - 0.02));
      for (let i = 0; i < 7; i += 1) {
        parts.add(chamferBox(0.06, 0.05, 0.18), DARK, at(-0.6 + i * 0.2, 0.79, s.d / 2 - 0.06));
      }
      for (const side of [-1, 1]) {
        parts.add(post(0.09, 0.07, 0.24, 6), DARK, at(side * (s.w / 2 - 0.14), 0, 0));
      }
      parts.add(chamferBox(0.7, 0.1, 0.34, { corner: 0.06 }), accent, at(0, 0.5, s.d / 2 + 0.5));
      break;
    }
    case 'gymRack': {
      for (const side of [-1, 1]) {
        parts.add(chamferBox(0.16, s.h, s.d, { corner: 0.06 }), color, at(side * (s.w / 2 - 0.08), 0, 0));
      }
      for (const y of [0.5, 1.05]) {
        parts.add(chamferBox(s.w - 0.2, 0.1, 0.14), color, at(0, y, 0));
        for (let i = 0; i < 3; i += 1) {
          const x = -0.55 + i * 0.55;
          // Weight plates stand on their rims — octagonal boxes, for the same
          // yaw-only reason as the clock.
          parts.add(chamferBox(0.36, 0.36, 0.1, { corner: 0.11 }), accent, at(x, y + 0.1, 0));
          parts.add(chamferBox(0.36, 0.36, 0.1, { corner: 0.11 }), accent, at(x + 0.15, y + 0.1, 0));
        }
      }
      break;
    }
    case 'kennel': {
      parts.add(chamferBox(s.w, 0.62, s.d, { corner: 0.1 }), color, at(0, 0, 0));
      parts.add(chamferBox(0.4, 0.46, 0.1), DARK, at(0, 0, s.d / 2 + 0.01));
      parts.add(
        chamferBox(s.w + 0.16, 0.28, s.d + 0.16, { corner: 0.18 }),
        accent,
        at(0, 0.62, 0),
      );
      parts.add(roundedBox(s.w - 0.3, 0.12, s.d - 0.3, 0.08), CREAM, at(0, 0.06, 0));
      break;
    }
    default:
      parts.add(chamferBox(s.w, s.h, s.d), color, at(0, 0, 0));
      break;
  }
  return parts;
}

// --- Venue sets --------------------------------------------------------------

type SetEntry = {
  readonly piece: PieceId;
  readonly count?: number;
  readonly color?: PaletteName;
  readonly wall?: PieceSpec['wall'];
};

/**
 * What each venue actually contains.
 *
 * Read these as a shopping list, not a decoration scheme: if you can look at a
 * set and not name the shop, the set is wrong.
 */
export const sets: Readonly<Record<string, readonly SetEntry[]>> = {
  bakery: [
    { piece: 'displayCase', count: 2, color: 'biscuitTan', wall: 'any' },
    { piece: 'counter', color: 'biscuitTan', wall: 'left' },
    { piece: 'register', color: 'cloudCream' },
    { piece: 'oven', color: 'warmSlate' },
    { piece: 'breadRack', count: 2, color: 'toffee' },
    { piece: 'roundTable', count: 2, color: 'cloudCream' },
    { piece: 'chair', count: 3, color: 'warmBlush' },
    { piece: 'pendantLamp', count: 2, color: 'strawberry' },
    { piece: 'rug', color: 'warmBlush' },
    { piece: 'pottedPlant' },
  ],
  cafe: [
    { piece: 'counter', color: 'toffee', wall: 'any' },
    { piece: 'register', color: 'cloudCream' },
    { piece: 'shelf', color: 'toffee', wall: 'back' },
    { piece: 'booth', color: 'berry' },
    { piece: 'roundTable', count: 3, color: 'cloudCream' },
    { piece: 'chair', count: 4, color: 'honeyBlush' },
    { piece: 'stool', count: 2, color: 'toffee' },
    { piece: 'pendantLamp', count: 3, color: 'butter' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'wallArt', color: 'mint', wall: 'left' },
  ],
  icecream: [
    { piece: 'displayCase', count: 2, color: 'horizon', wall: 'any' },
    { piece: 'counter', color: 'warmBlush', wall: 'left' },
    { piece: 'fridge', color: 'cloudCream', wall: 'back' },
    { piece: 'stool', count: 4, color: 'strawberry' },
    { piece: 'roundTable', count: 2, color: 'cloudCream' },
    { piece: 'pendantLamp', count: 2, color: 'warmBlush' },
    { piece: 'wallArt', color: 'berry', wall: 'right' },
    { piece: 'pottedPlant' },
  ],
  florist: [
    { piece: 'counter', color: 'sageStone', wall: 'right' },
    { piece: 'shelf', count: 2, color: 'sageStone', wall: 'back' },
    { piece: 'crate', count: 4, color: 'toffee' },
    { piece: 'barrel', count: 3, color: 'biscuitTan' },
    { piece: 'pottedPlant', count: 5 },
    { piece: 'pendantLamp', color: 'mint' },
    { piece: 'register', color: 'cloudCream' },
  ],
  grocer: [
    { piece: 'counter', color: 'meadowGold', wall: 'right' },
    { piece: 'register', color: 'cloudCream' },
    { piece: 'shelf', count: 3, color: 'warmSand', wall: 'any' },
    { piece: 'fridge', count: 1, color: 'horizon', wall: 'left' },
    { piece: 'crate', count: 5, color: 'toffee' },
    { piece: 'barrel', count: 2, color: 'biscuitTan' },
    { piece: 'pendantLamp', count: 3, color: 'butter' },
  ],
  toys: [
    { piece: 'shelf', count: 3, color: 'zenith', wall: 'any' },
    { piece: 'counter', color: 'berry', wall: 'right' },
    { piece: 'register', color: 'cloudCream' },
    { piece: 'crate', count: 4, color: 'strawberry' },
    { piece: 'rug', color: 'mint' },
    { piece: 'kennel', count: 2, color: 'butter' },
    { piece: 'pendantLamp', count: 2, color: 'zenith' },
    { piece: 'wallArt', count: 2, color: 'butter', wall: 'back' },
  ],
  petshop: [
    { piece: 'counter', color: 'lilac', wall: 'right' },
    { piece: 'kennel', count: 4, color: 'mint' },
    { piece: 'shelf', count: 2, color: 'toffee', wall: 'back' },
    { piece: 'crate', count: 2, color: 'biscuitTan' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'pendantLamp', count: 2, color: 'lilac' },
  ],
  music: [
    { piece: 'piano', color: 'espresso' },
    { piece: 'shelf', count: 2, color: 'shadowViolet', wall: 'any' },
    { piece: 'counter', color: 'shadowViolet', wall: 'right' },
    { piece: 'stool', count: 2, color: 'butter' },
    { piece: 'wallArt', count: 2, color: 'butter', wall: 'left' },
    { piece: 'floorLamp', color: 'butter' },
    { piece: 'rug', color: 'shadowViolet' },
  ],
  salon: [
    { piece: 'counter', color: 'warmBlush', wall: 'back' },
    { piece: 'chair', count: 4, color: 'berry' },
    { piece: 'wallArt', count: 3, color: 'cloudCream', wall: 'any' },
    { piece: 'shelf', color: 'cloudCream', wall: 'right' },
    { piece: 'sofa', color: 'warmBlush', wall: 'left' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'pendantLamp', count: 2, color: 'berry' },
  ],
  arcade: [
    { piece: 'vendingMachine', count: 4, color: 'shadowViolet', wall: 'any' },
    { piece: 'stool', count: 4, color: 'butter' },
    { piece: 'counter', color: 'zenith', wall: 'back' },
    { piece: 'rug', color: 'shadowViolet' },
    { piece: 'pendantLamp', count: 3, color: 'zenith' },
  ],
  post: [
    { piece: 'receptionDesk', color: 'sageStone', wall: 'back' },
    { piece: 'shelf', count: 2, color: 'warmSand', wall: 'any' },
    { piece: 'crate', count: 4, color: 'toffee' },
    { piece: 'publicBench', count: 2, color: 'biscuitTan' },
    { piece: 'wallClock', color: 'strawberry' },
    { piece: 'pendantLamp', count: 2, color: 'butter' },
  ],
  station: [
    { piece: 'receptionDesk', color: 'butter', wall: 'back' },
    { piece: 'publicBench', count: 3, color: 'mint' },
    { piece: 'vendingMachine', count: 2, color: 'zenith', wall: 'right' },
    { piece: 'wallClock', color: 'strawberry' },
    { piece: 'wallArt', count: 2, color: 'zenith', wall: 'left' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'pendantLamp', count: 3, color: 'butter' },
  ],
  clinic: [
    { piece: 'receptionDesk', color: 'cloudCream', wall: 'back' },
    { piece: 'hospitalBed', count: 3, color: 'cloudCream' },
    { piece: 'ivStand', count: 2 },
    { piece: 'publicBench', count: 2, color: 'mint' },
    { piece: 'shelf', color: 'cloudCream', wall: 'right' },
    { piece: 'wallClock', color: 'mint' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'pendantLamp', count: 3, color: 'mint' },
  ],
  library: [
    { piece: 'bookcase', count: 5, color: 'toffee', wall: 'any' },
    { piece: 'longTable', count: 2, color: 'biscuitTan' },
    { piece: 'chair', count: 4, color: 'deepLeaf' },
    { piece: 'sofa', color: 'butter', wall: 'right' },
    { piece: 'rug', color: 'deepLeaf' },
    { piece: 'floorLamp', count: 2, color: 'butter' },
    { piece: 'pottedPlant', count: 2 },
  ],
  school: [
    { piece: 'blackboard', color: 'toffee' },
    { piece: 'schoolDesk', count: 6, color: 'butter' },
    { piece: 'lockers', count: 2, color: 'zenith', wall: 'any' },
    { piece: 'bookcase', color: 'toffee', wall: 'right' },
    { piece: 'wallArt', count: 2, color: 'strawberry', wall: 'left' },
    { piece: 'wallClock', color: 'strawberry' },
    { piece: 'pendantLamp', count: 3, color: 'butter' },
  ],
  bank: [
    { piece: 'counterL', color: 'toffee', wall: 'left' },
    { piece: 'receptionDesk', color: 'warmSand', wall: 'back' },
    { piece: 'publicBench', count: 2, color: 'biscuitTan' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'wallClock', color: 'butter' },
    { piece: 'pendantLamp', count: 3, color: 'butter' },
    { piece: 'rug', color: 'warmSand' },
  ],
  gym: [
    { piece: 'gymRack', count: 3, color: 'warmSlate', wall: 'any' },
    { piece: 'lockers', count: 2, color: 'zenith', wall: 'left' },
    { piece: 'publicBench', count: 2, color: 'mint' },
    { piece: 'rug', count: 2, color: 'strawberry' },
    { piece: 'vendingMachine', color: 'zenith', wall: 'right' },
    { piece: 'pendantLamp', count: 3, color: 'mint' },
  ],
  fire: [
    { piece: 'lockers', count: 3, color: 'strawberry', wall: 'any' },
    { piece: 'longTable', color: 'toffee' },
    { piece: 'chair', count: 4, color: 'butter' },
    { piece: 'shelf', count: 2, color: 'warmSlate', wall: 'back' },
    { piece: 'crate', count: 3, color: 'strawberry' },
    { piece: 'pendantLamp', count: 2, color: 'butter' },
  ],
  police: [
    { piece: 'receptionDesk', color: 'zenith', wall: 'back' },
    { piece: 'publicBench', count: 2, color: 'cloudCream' },
    { piece: 'shelf', color: 'warmSlate', wall: 'right' },
    { piece: 'wallClock', color: 'cloudCream' },
    { piece: 'pendantLamp', count: 2, color: 'cloudCream' },
    { piece: 'pottedPlant' },
  ],
  townhall: [
    { piece: 'receptionDesk', color: 'cloudCream', wall: 'back' },
    { piece: 'longTable', count: 2, color: 'toffee' },
    { piece: 'chair', count: 6, color: 'zenith' },
    { piece: 'bookcase', count: 2, color: 'toffee', wall: 'any' },
    { piece: 'publicBench', count: 2, color: 'biscuitTan' },
    { piece: 'rug', color: 'zenith' },
    { piece: 'pendantLamp', count: 4, color: 'butter' },
    { piece: 'pottedPlant', count: 2 },
  ],
  pavilion: [
    { piece: 'publicBench', count: 4, color: 'toffee' },
    { piece: 'pottedPlant', count: 4 },
    { piece: 'pendantLamp', count: 2, color: 'mint' },
  ],
  generic: [
    { piece: 'counter', color: 'toffee', wall: 'back' },
    { piece: 'shelf', count: 2, color: 'toffee', wall: 'any' },
    { piece: 'roundTable', count: 2, color: 'cloudCream' },
    { piece: 'chair', count: 3, color: 'honeyBlush' },
    { piece: 'pottedPlant', count: 2 },
    { piece: 'pendantLamp', count: 2, color: 'butter' },
  ],
};

// --- Layout ------------------------------------------------------------------

type Rect = { x0: number; z0: number; x1: number; z1: number };

function overlaps(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
}

const WALLS = ['back', 'left', 'right'] as const;
type WallName = (typeof WALLS)[number];

const WALL_YAW: Record<WallName, number> = {
  back: 0,
  left: Math.PI / 2,
  right: -Math.PI / 2,
};

/**
 * Places a venue's set inside its room. PURE: same room + same seed -> same shop.
 *
 * Three passes, in the order a real shop is arranged:
 *
 * 1. **Hero row** — the tallest, most identifying pieces (display cases, a
 *    blackboard, a gym rack) go where they can be seen through the shopfront:
 *    facing the street, 1.6 back from the glazing.
 * 2. **Wall runs** — everything else that wants a wall is walked along the back,
 *    left and right walls in priority order, skipping the door corridor.
 * 3. **Islands** — tables, rugs, plants and stools drop into the middle, tested
 *    against everything already placed so nothing ever intersects.
 */
export function layoutRoom(spec: RoomSpec, rng: Rng): Placement[] {
  const entries = sets[spec.set] ?? sets.generic;
  const placements: Placement[] = [];
  const occupied: Rect[] = [];

  const halfW = spec.width / 2;
  const halfD = spec.depth / 2;
  const doorX = -halfW + spec.doorApron.t * spec.width;
  // The walkway from the door to the middle of the room is sacred.
  const corridor: Rect = {
    x0: doorX - spec.doorApron.width / 2 - 0.35,
    x1: doorX + spec.doorApron.width / 2 + 0.35,
    z0: -0.2,
    z1: halfD,
  };
  occupied.push(corridor);

  type Instance = { piece: PieceId; color: PaletteName; wall: PieceSpec['wall'] };
  const instances: Instance[] = [];
  for (const entry of entries) {
    const spec2 = PIECES[entry.piece];
    const count = Math.max(1, Math.min(entry.count ?? spec2.minCount, spec2.maxCount));
    for (let i = 0; i < count; i += 1) {
      instances.push({
        piece: entry.piece,
        color: entry.color ?? 'toffee',
        wall: entry.wall ?? spec2.wall,
      });
    }
  }
  instances.sort((a, b) => PIECES[b.piece].priority - PIECES[a.piece].priority);

  const tryPlace = (instance: Instance, x: number, z: number, yaw: number): boolean => {
    const size = PIECES[instance.piece].size;
    const swap = Math.abs(Math.sin(yaw)) > 0.5;
    const ex = (swap ? size.d : size.w) / 2 + 0.12;
    const ez = (swap ? size.w : size.d) / 2 + 0.12;
    const rect: Rect = { x0: x - ex, z0: z - ez, x1: x + ex, z1: z + ez };
    if (rect.x0 < -halfW || rect.x1 > halfW || rect.z0 < -halfD || rect.z1 > halfD) return false;
    for (const other of occupied) if (overlaps(rect, other)) return false;
    occupied.push(rect);
    const mount = PIECES[instance.piece].mount;
    const y = mount === 'ceiling' ? spec.clearHeight - size.h : mount === 'wall' ? 1.15 : 0;
    placements.push({ piece: instance.piece, x, y, z, yaw, color: instance.color });
    return true;
  };

  // Pass 1: hero row facing the street.
  const heroLine = halfD - 1.7;
  let heroCursor = -halfW + 0.5;
  const remaining: Instance[] = [];
  for (const instance of instances) {
    const info = PIECES[instance.piece];
    const wantsHero =
      info.priority >= 8 && info.mount === 'floor' && instance.wall !== 'island' && heroLine > -halfD;
    if (!wantsHero) {
      remaining.push(instance);
      continue;
    }
    const width = info.size.w;
    let x = heroCursor + width / 2;
    if (Math.abs(x - doorX) < spec.doorApron.width / 2 + width / 2 + 0.4) {
      x = doorX + spec.doorApron.width / 2 + width / 2 + 0.5;
    }
    if (x + width / 2 > halfW - 0.4 || !tryPlace(instance, x, heroLine, 0)) {
      remaining.push(instance);
      continue;
    }
    heroCursor = x + width / 2 + 0.3;
  }

  // Pass 2: wall runs.
  const cursors: Record<WallName, number> = { back: 0.4, left: 0.4, right: 0.4 };
  const islands: Instance[] = [];
  for (const instance of remaining) {
    const info = PIECES[instance.piece];
    if (instance.wall === 'island') {
      islands.push(instance);
      continue;
    }
    const candidates: WallName[] =
      instance.wall === 'any' ? ['back', 'left', 'right'] : [instance.wall as WallName];
    let placed = false;
    for (const wall of candidates) {
      const along = wall === 'back' ? spec.width : spec.depth;
      const cursor = cursors[wall];
      const width = info.size.w;
      if (cursor + width > along - 0.4) continue;
      const centre = -along / 2 + cursor + width / 2;
      const inset = info.mount === 'wall' ? 0.16 : info.size.d / 2 + 0.14;
      const [x, z] =
        wall === 'back'
          ? [centre, -halfD + inset]
          : wall === 'left'
            ? [-halfW + inset, centre]
            : [halfW - inset, centre];
      if (!tryPlace(instance, x, z, WALL_YAW[wall])) continue;
      cursors[wall] = cursor + width + 0.35;
      placed = true;
      break;
    }
    if (!placed) islands.push(instance);
  }

  // Pass 3: islands on a jittered grid, nearest the middle first.
  const columns = Math.max(2, Math.floor(spec.width / 1.5));
  const rows = Math.max(2, Math.floor(spec.depth / 1.5));
  const slots: { x: number; z: number }[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < columns; c += 1) {
      slots.push({
        x: -halfW + ((c + 0.5) * spec.width) / columns + (rng() - 0.5) * 0.3,
        z: -halfD + ((r + 0.5) * spec.depth) / rows + (rng() - 0.5) * 0.3,
      });
    }
  }
  slots.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  for (const instance of islands) {
    const yaw = PIECES[instance.piece].mount === 'ceiling' ? 0 : (rng() - 0.5) * 0.5;
    for (const slot of slots) {
      if (tryPlace(instance, slot.x, slot.z, yaw)) break;
    }
  }

  return placements;
}

// --- Build -------------------------------------------------------------------

function accentFor(color: PaletteName): number {
  switch (color) {
    case 'cloudCream':
    case 'warmSand':
    case 'horizon':
      return PALETTE.toffee;
    case 'espresso':
    case 'warmSlate':
      return PALETTE.butter;
    default:
      return PALETTE.cloudCream;
  }
}

function buildInterior(
  venue: PlacedVenue,
  material: THREE.Material,
  seed: number,
  groundAt: (x: number, z: number) => number,
): InteriorBuild | null {
  const bounds = venue.roomBounds;
  const width = bounds.max.x - bounds.min.x;
  const depth = bounds.max.z - bounds.min.z;
  const room: RoomSpec = {
    venue: venue.spec.id,
    roomIndex: 0,
    width,
    depth,
    clearHeight: CLEAR_HEIGHT,
    doorApron: { t: 0.5, width: 2.2 },
    set: venue.spec.interiorSet,
  };

  const rng = mulberry(seed);
  const placements = layoutRoom(room, rng);
  const parts = new PartBuilder(`interior-${venue.spec.id}`);
  const colliders: Collider[] = [];
  const anchors: AnchorPoint[] = [];

  const cos = Math.cos(venue.yaw);
  const sin = Math.sin(venue.yaw);
  const toWorld = (x: number, z: number): { x: number; z: number } => ({
    x: venue.origin.x + x * cos + z * sin,
    z: venue.origin.z - x * sin + z * cos,
  });

  for (const placement of placements) {
    const colorHex = PALETTE[placement.color];
    const built = buildPiece(placement.piece, colorHex, accentFor(placement.color), rng);
    parts.merge(built, at(placement.x, placement.y, placement.z, placement.yaw));

    const info = PIECES[placement.piece];
    if (info.mount === 'floor' && info.size.h > 0.5) {
      const world = toWorld(placement.x, placement.z);
      colliders.push({
        x: world.x,
        z: world.z,
        radius: Math.max(0.35, Math.min(info.size.w, info.size.d) * 0.5),
      });
    }
    if (info.interactAnchor) {
      const front = toWorld(placement.x, placement.z + info.size.d / 2 + 0.6);
      anchors.push({
        id: `${venue.spec.id}:${placement.piece}:${anchors.length}`,
        kind: info.interactAnchor,
        x: front.x,
        y: 0,
        z: front.z,
        yaw: venue.yaw + placement.yaw + Math.PI,
        capacity: 1,
      });
    }
  }

  const asset = bakeParts(`interior-${venue.spec.id}`, parts.parts);
  if (!asset) return null;

  const batch = new GeometryBatch('color');
  batch.add(asset, new THREE.Matrix4());
  const geometry = batch.build();
  if (!geometry) return null;

  const baseY = groundAt(venue.origin.x, venue.origin.z);
  const furniture = new THREE.Mesh(geometry, material);
  furniture.name = `interior-${venue.spec.id}`;
  furniture.castShadow = false;
  furniture.receiveShadow = true;
  furniture.position.set(venue.origin.x, baseY, venue.origin.z);
  furniture.rotation.set(0, venue.yaw, 0);
  furniture.matrixAutoUpdate = false;
  furniture.updateMatrix();

  const ceilingParts = new PartBuilder(`ceiling-${venue.spec.id}`);
  ceilingParts.add(
    chamferBox(width, 0.14, depth, { chamfer: 0.04 }),
    PALETTE.cloudCream,
    at(0, CLEAR_HEIGHT, 0),
  );
  const ceilingAsset = bakeParts(`ceiling-${venue.spec.id}`, ceilingParts.parts);
  const ceilingBatch = new GeometryBatch('color');
  if (ceilingAsset) ceilingBatch.add(ceilingAsset, new THREE.Matrix4());
  const ceilingGeometry = ceilingBatch.build() ?? new THREE.BufferGeometry();
  const ceiling = new THREE.Mesh(ceilingGeometry, material);
  ceiling.name = `interior-ceiling-${venue.spec.id}`;
  ceiling.position.copy(furniture.position);
  ceiling.rotation.copy(furniture.rotation);
  ceiling.matrixAutoUpdate = false;
  ceiling.updateMatrix();
  // Ships hidden: a lid over the room turns a lit interior into a black hole when
  // you look in from the pavement, and an invisible mesh costs no draw call.
  ceiling.visible = false;

  return {
    venue: venue.spec.id,
    furniture,
    ceiling,
    colliders,
    anchors,
    placements,
    triangles: parts.triangles,
  };
}

function mulberry(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** §4.4 residency: build at 14.00 from the door, release at 20.00, cap 3. */
export const INTERIOR_BUILD_RANGE = 14;
export const INTERIOR_RELEASE_RANGE = 20;
export const INTERIOR_CAP = 3;

export function createInteriorSystem(
  scene: THREE.Group,
  venues: readonly PlacedVenue[],
  material: THREE.Material,
  seed = 0,
  groundAt: (x: number, z: number) => number = () => 0,
): InteriorSystem {
  const resident = new Map<VenueId, InteriorBuild>();
  const byId = new Map<VenueId, PlacedVenue>();
  venues.forEach((venue) => byId.set(venue.spec.id, venue));
  const diagnostics = { resident: 0, triangles: 0, drawCalls: 0, builtTotal: 0, evicted: 0 };

  const refresh = (): void => {
    diagnostics.resident = resident.size;
    diagnostics.triangles = 0;
    for (const build of resident.values()) diagnostics.triangles += build.triangles;
    // Ceilings ship hidden, so a resident interior is one visible mesh.
    diagnostics.drawCalls = resident.size;
  };

  const release = (id: VenueId): void => {
    const build = resident.get(id);
    if (!build) return;
    scene.remove(build.furniture, build.ceiling);
    build.furniture.geometry.dispose();
    build.ceiling.geometry.dispose();
    resident.delete(id);
    diagnostics.evicted += 1;
    refresh();
  };

  const build = (venue: PlacedVenue): InteriorBuild | null => {
    const existing = resident.get(venue.spec.id);
    if (existing) return existing;
    const made = buildInterior(venue, material, seed + hash(venue.spec.id), groundAt);
    if (!made) return null;
    scene.add(made.furniture, made.ceiling);
    resident.set(venue.spec.id, made);
    diagnostics.builtTotal += 1;
    refresh();
    return made;
  };

  return {
    update(playerX: number, playerZ: number): void {
      const ranked = venues
        .map((venue) => ({
          venue,
          distance: Math.hypot(venue.doorApron.x - playerX, venue.doorApron.z - playerZ),
        }))
        .sort((a, b) => a.distance - b.distance);

      for (const { venue, distance } of ranked) {
        if (distance > INTERIOR_RELEASE_RANGE) release(venue.spec.id);
      }
      for (const { venue, distance } of ranked) {
        if (distance <= INTERIOR_BUILD_RANGE && resident.size < INTERIOR_CAP) build(venue);
      }
    },
    forceBuild(id: VenueId): InteriorBuild | null {
      const venue = byId.get(id);
      if (!venue) return null;
      if (resident.size >= INTERIOR_CAP && !resident.has(id)) {
        const oldest = resident.keys().next().value;
        if (oldest !== undefined) release(oldest);
      }
      return build(venue);
    },
    diagnostics,
    dispose(): void {
      for (const id of [...resident.keys()]) release(id);
    },
  };
}

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
