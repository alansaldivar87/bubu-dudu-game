import * as THREE from 'three';
import type { ModelAsset } from './AssetLibrary';
import {
  DOOR_HEAD,
  DOOR_LEAF_DOUBLE,
  GROUND_STOREY,
  MIN_PASSABLE_GAP,
  SHOPFRONT_WIDTH,
  STOREY_PITCH,
} from './BuildingCatalog';
import {
  PALETTE,
  PartBuilder,
  at,
  bakeParts,
  chamferBox,
  cone,
  cylinder,
  dome,
  gableRoof,
  lathe,
  parapetRoof,
  post,
  profileBox,
  roundedBox,
  type PaletteName,
} from './interior/primitives';
import { VENUE_ZONES, type Zone } from './Zoning';

/**
 * Named places, and the exterior signature that makes each one legible.
 *
 * ART_BIBLE §7.5 sets the rule this file exists to satisfy: **you must be able to
 * tell what a shop sells from across the street.** That is four signals working
 * together, and every venue here carries all four —
 *
 * 1. an **awning** in the venue's own colour, so the row reads as a row of
 *    different shops rather than one repeated shop;
 * 2. a **fascia sign** with a glyph block whose letter count and rhythm are
 *    derived from the real name, so it reads as writing at 40 units;
 * 3. a **blade sign** hanging perpendicular to the facade, which is the only
 *    signal that survives an oblique view down a street;
 * 4. a **prop cluster** by the door — flower buckets, a bread crate, a bike rack —
 *    which is the signal that survives when the sign is behind a tree.
 *
 * Shells are 100% procedural (nothing new enters ASSETS.md) and are baked into a
 * single `ModelAsset` each, so a venue costs the city batcher exactly what one
 * Kenney GLB costs. The ground-floor door and shopfront are **real holes** in the
 * wall, not painted panels, which is what lets the furniture inside show from the
 * pavement.
 *
 * ### Deviations from the WORLD_STANDARDS §7.3 seam, and why
 *
 * - `Rng`, `VenueId`, `Vec2` and `Collider` are declared here. `src/core/types.ts`
 *   and `src/physics/ColliderWorld.ts` do not exist yet; when they land, delete
 *   these and import instead — the shapes are chosen to match.
 * - `buildVenueShell(spec)` takes no `AssetLibrary`: the shell is procedural, so
 *   there is nothing to look up. The signature is otherwise as declared.
 * - `placeVenues` returns `shells` (asset + matrix) instead of a `THREE.Group`,
 *   so `CityDistrict` can merge venues into its sector batches. Handing back a
 *   group would have cost one draw call per building — 20 calls against a budget
 *   row of 22.
 * - `VenueKind` gains `'salon' | 'arcade'`; Alan asked for both by name.
 */

// --- Local seam types (see the deviation note above) -------------------------

export type Rng = () => number;
export type VenueId = string;
export type Vec2 = { readonly x: number; readonly z: number };
/** Matches `CityCollider`, which is what `World.adopt` consumes today. */
export type Collider = { readonly x: number; readonly z: number; readonly radius: number };

export type VenueKind =
  | 'bakery' | 'clinic' | 'school' | 'cafe' | 'library' | 'post' | 'fire' | 'police'
  | 'grocer' | 'florist' | 'icecream' | 'toys' | 'bank' | 'station' | 'townhall'
  | 'pavilion' | 'gym' | 'music' | 'petshop' | 'salon' | 'arcade' | 'home' | 'apartment';

export type ShellSource = 'procedural' | 'kenney-dressed';

export interface Opening {
  readonly wall: 0 | 1 | 2 | 3;
  readonly t: number;
  readonly width: number;
  readonly height: number;
  readonly kind: 'door' | 'bay' | 'shopfront' | 'window';
}

export interface VenueSpec {
  readonly id: VenueId;
  readonly kind: VenueKind;
  readonly displayName: string;
  readonly shell: ShellSource;
  /** World units, snapped to the 1.50 module, min 9.00 x 7.50 (§1.6). */
  readonly footprint: { readonly width: number; readonly depth: number };
  readonly storeys: number;
  readonly roof: 'gable' | 'hip' | 'flat' | 'mansard' | 'cone';
  readonly enterable: boolean;
  readonly openings: readonly Opening[];
  readonly palette: {
    readonly body: PaletteName;
    readonly trim: PaletteName;
    readonly roof: PaletteName;
    readonly accent: PaletteName;
  };
  readonly signage: { readonly fascia: string; readonly blade: boolean; readonly awning: boolean };
  /** Key into `InteriorKit` sets. */
  readonly interiorSet: string;
  readonly npcRoles: readonly string[];
}

export interface AnchorPoint {
  readonly id: string;
  readonly kind: 'bench' | 'counter' | 'desk' | 'queue' | 'easel' | 'door' | 'npcSpawn';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly capacity: number;
}

export interface PlacedVenue {
  readonly spec: VenueSpec;
  readonly origin: Vec2;
  readonly yaw: number;
  readonly doorApron: { readonly x: number; readonly z: number; readonly yaw: number };
  /** Local space, floor at y = 0. Consumed by `InteriorKit.layoutRoom`. */
  readonly roomBounds: THREE.Box3;
  readonly anchors: readonly AnchorPoint[];
  readonly colliders: readonly Collider[];
}

/** Emitted by `CityDistrict` for EVERY building, enterable or not. */
export interface PlacedBuilding {
  readonly id: string;
  readonly kit: 'suburban' | 'commercial' | 'procedural';
  readonly modelId: string | null;
  readonly kind: VenueKind | 'filler';
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** 7.50 for every kit model. A different number here is a bug, not a variation. */
  readonly scale: number;
  readonly size: THREE.Vector3;
  readonly door: { x: number; z: number; yaw: number; width: number } | null;
  readonly venue: VenueId | null;
  readonly storeys: number;
}

export interface VenueRegistry {
  all(): readonly PlacedVenue[];
  byId(id: VenueId): PlacedVenue | null;
  nearest(x: number, z: number, kind?: VenueKind): PlacedVenue | null;
  anchors(id: VenueId): readonly AnchorPoint[];
  /**
   * The venue whose SHOP FLOOR contains this point, or null out on the street.
   *
   * Plan-only: the room is a box and the venues never overlap in plan, so a
   * point is on at most one shop floor. Callers that also care about height
   * (the camera does) re-test with `isInsideRoom`.
   */
  containing(x: number, z: number): PlacedVenue | null;
}

export interface VenueShellOutput {
  readonly exterior: ModelAsset;
  /** Inner wall wash + floor slab, kept separate so an interior can be lit apart. */
  readonly interiorShell: ModelAsset;
  /** Separate so it can be hidden when the camera is outside. */
  readonly ceiling: ModelAsset | null;
  readonly colliders: readonly Collider[];
  readonly anchors: readonly AnchorPoint[];
  readonly triangles: number;
}

// --- Constants ---------------------------------------------------------------

const WALL = 0.3;
/** §1.6: interior clear height is always 2.70. */
export const CLEAR_HEIGHT = 2.7;
const PLINTH = 0.3;
const SHOPFRONT_SILL = 1.0;
const SHOPFRONT_HEAD = 2.6;
/** Colliders are laid as overlapping circles along each wall run. */
const COLLIDER_RADIUS = 0.7;
const COLLIDER_STEP = 1.0;

function door(width = DOOR_LEAF_DOUBLE): Opening {
  return { wall: 0, t: 0.5, width, height: DOOR_HEAD, kind: 'door' };
}

function shopfront(width = SHOPFRONT_WIDTH): Opening {
  return { wall: 0, t: 0.5, width, height: SHOPFRONT_HEAD, kind: 'shopfront' };
}

// --- The catalogue -----------------------------------------------------------

function venue(
  id: VenueId,
  kind: VenueKind,
  displayName: string,
  width: number,
  depth: number,
  storeys: number,
  roof: VenueSpec['roof'],
  body: PaletteName,
  roofColor: PaletteName,
  accent: PaletteName,
  interiorSet: string,
  npcRoles: readonly string[],
  options: { trim?: PaletteName; awning?: boolean; blade?: boolean; shopWidth?: number } = {},
): VenueSpec {
  const shopWidth = options.shopWidth ?? Math.min(SHOPFRONT_WIDTH, width - DOOR_LEAF_DOUBLE - 2.4);
  return {
    id,
    kind,
    displayName,
    shell: 'procedural',
    footprint: { width, depth },
    storeys,
    roof,
    enterable: true,
    openings: shopWidth >= 2.4 ? [door(), shopfront(shopWidth)] : [door()],
    palette: { body, trim: options.trim ?? 'cloudCream', roof: roofColor, accent },
    signage: { fascia: displayName, blade: options.blade ?? true, awning: options.awning ?? true },
    interiorSet,
    npcRoles,
  };
}

/**
 * Twenty named places, in the order they claim slots outward from the district
 * centre — so the first thing the camera sees at the `city` vantage is a main
 * street of bakery, café, ice cream, flowers and toys, not a bank.
 *
 * Footprints are ART_BIBLE §7.5 snapped to the 1.50 module that WORLD_STANDARDS
 * §1.6 requires (Blueberry Police Box's 6x6 is raised to the 9.00 x 7.50 floor;
 * a 6-unit shell cannot hold a 1.80 door plus two wall runs and still leave the
 * 1.42 gap Dudu needs).
 */
export const VENUES: readonly VenueSpec[] = [
  venue('honeycrumb-bakery', 'bakery', 'Honeycrumb Bakery', 12.0, 9.0, 1, 'gable',
    'cloudCream', 'strawberry', 'berry', 'bakery', ['baker', 'customer']),
  venue('snowtail-icecream', 'icecream', 'Snowtail Ice Cream', 9.0, 7.5, 1, 'gable',
    'horizon', 'berry', 'warmBlush', 'icecream', ['scooper', 'customer']),
  venue('cloudcup-cafe', 'cafe', 'Cloudcup Cafe', 10.5, 9.0, 1, 'gable',
    'peach', 'toffee', 'berry', 'cafe', ['barista', 'customer', 'customer']),
  venue('petalpop-flowers', 'florist', 'Petalpop Flowers', 9.0, 7.5, 1, 'gable',
    'mint', 'deepLeaf', 'strawberry', 'florist', ['florist']),
  venue('tumble-and-toy', 'toys', 'Tumble & Toy', 10.5, 9.0, 1, 'gable',
    'butter', 'berry', 'zenith', 'toys', ['shopkeep', 'child']),
  venue('fullbelly-grocer', 'grocer', 'Fullbelly Grocer', 13.5, 10.5, 1, 'gable',
    'warmSand', 'deepLeaf', 'meadowGold', 'grocer', ['grocer', 'customer']),
  venue('fuzzy-friends-pets', 'petshop', 'Fuzzy Friends', 9.0, 7.5, 1, 'gable',
    'lilac', 'toffee', 'mint', 'petshop', ['keeper']),
  venue('jellybean-music', 'music', 'Jellybean Music', 9.0, 7.5, 1, 'gable',
    'shadowViolet', 'espresso', 'butter', 'music', ['tuner']),
  venue('sugarcurl-salon', 'salon', 'Sugarcurl Salon', 9.0, 7.5, 1, 'gable',
    'warmBlush', 'berry', 'cloudCream', 'salon', ['stylist', 'customer']),
  venue('pixelpaws-arcade', 'arcade', 'Pixelpaws Arcade', 10.5, 9.0, 1, 'flat',
    'zenith', 'shadowViolet', 'butter', 'arcade', ['attendant', 'child']),
  venue('pawmark-post', 'post', 'Pawmark Post', 10.5, 9.0, 1, 'hip',
    'sageStone', 'zenith', 'strawberry', 'post', ['clerk']),
  venue('warm-paws-clinic', 'clinic', 'Warm Paws Clinic', 13.5, 10.5, 2, 'flat',
    'cloudCream', 'mint', 'strawberry', 'clinic', ['nurse', 'patient'],
    { awning: false }),
  venue('whisperwood-library', 'library', 'Whisperwood Library', 13.5, 12.0, 2, 'hip',
    'biscuitTan', 'deepLeaf', 'butter', 'library', ['librarian', 'reader'],
    { awning: false }),
  venue('little-acorn-school', 'school', 'Little Acorn School', 15.0, 12.0, 2, 'gable',
    'butter', 'strawberry', 'zenith', 'school', ['teacher', 'child', 'child'],
    { awning: false }),
  venue('honeypot-bank', 'bank', 'Honeypot Bank', 12.0, 12.0, 2, 'flat',
    'warmSand', 'toffee', 'butter', 'bank', ['teller'], { awning: false }),
  venue('stretch-and-stomp', 'gym', 'Stretch & Stomp', 15.0, 12.0, 1, 'flat',
    'mint', 'zenith', 'strawberry', 'gym', ['coach'], { awning: false }),
  venue('ember-paw-fire', 'fire', 'Ember Paw Fire', 13.5, 12.0, 2, 'flat',
    'strawberry', 'espresso', 'butter', 'fire', ['firefighter'],
    { awning: false, shopWidth: 6.0 }),
  venue('blueberry-police', 'police', 'Blueberry Police', 9.0, 7.5, 1, 'cone',
    'zenith', 'shadowViolet', 'cloudCream', 'police', ['officer'], { awning: false }),
  // The rainbow microbus's home base. The wide shopfront is the "departures
  // hall" window; the kerb outside is ordinary street, so whichever bus stop the
  // plan puts nearest (TransitStops.ts) reads as the station's own stand.
  venue('sunny-side-station', 'station', 'Sunny Side Station', 15.0, 10.5, 1, 'hip',
    'butter', 'zenith', 'strawberry', 'station', ['conductor', 'commuter'],
    { awning: false, shopWidth: 6.0 }),
  // 15.00 is the widest footprint any venue may take: at the *current* lattice
  // (blockSize 32) a block interior is 14.00 and the plot allowance is 16.40, so
  // anything wider is unplaceable until R lands the §1.7 pitch-48 grid. Height,
  // not width, is what makes the town hall the grandest thing in town — three
  // storeys puts its ridge around 12 units, eight Dudus.
  venue('bubu-town-hall', 'townhall', 'Town Hall', 15.0, 13.5, 3, 'hip',
    'cloudCream', 'zenith', 'butter', 'townhall', ['clerk', 'visitor'],
    { awning: false, shopWidth: 6.0 }),
  venue('sunhat-pavilion', 'pavilion', 'Sunhat Pavilion', 10.5, 10.5, 1, 'cone',
    'warmSand', 'strawberry', 'mint', 'pavilion', ['busker'],
    { awning: false, blade: false }),
];

// --- Shell construction ------------------------------------------------------

/** Stable small hash so signage rhythm is deterministic without an rng. */
function hashString(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function wallHeight(spec: VenueSpec): number {
  return GROUND_STOREY + Math.max(0, spec.storeys - 1) * STOREY_PITCH;
}

type FrontLayout = {
  readonly doorWidth: number;
  readonly doorCentre: number;
  readonly shopWidth: number;
  readonly shopCentre: number;
};

/**
 * Splits the front elevation into door, shopfront and piers.
 *
 * The door is pushed off-centre so the shopfront gets the wider half — a
 * symmetric facade reads as an office, an asymmetric one reads as a shop.
 */
function frontLayout(spec: VenueSpec): FrontLayout {
  const width = spec.footprint.width;
  const doorWidth = spec.openings.find((o) => o.kind === 'door')?.width ?? DOOR_LEAF_DOUBLE;
  const shop = spec.openings.find((o) => o.kind === 'shopfront');
  const pierMin = 0.75;
  if (!shop) {
    return { doorWidth, doorCentre: 0, shopWidth: 0, shopCentre: 0 };
  }
  const shopWidth = Math.min(shop.width, width - doorWidth - pierMin * 3);
  const spare = width - doorWidth - shopWidth;
  const outer = spare * 0.3;
  const middle = spare * 0.4;
  const doorCentre = -width / 2 + outer + doorWidth / 2;
  const shopCentre = doorCentre + doorWidth / 2 + middle + shopWidth / 2;
  return { doorWidth, doorCentre, shopWidth, shopCentre };
}

function addFront(
  parts: PartBuilder,
  spec: VenueSpec,
  layout: FrontLayout,
  body: number,
  trim: number,
  accent: number,
): void {
  const { width, depth } = spec.footprint;
  const zFront = depth / 2 - WALL / 2;
  const hw = width / 2;

  if (layout.shopWidth <= 0) {
    // No shopfront: door plus two solid piers, punched with a bay window each side.
    const doorLeft = -layout.doorWidth / 2;
    const doorRight = layout.doorWidth / 2;
    const leftWidth = doorLeft + hw;
    const rightWidth = hw - doorRight;
    parts.add(chamferBox(leftWidth, GROUND_STOREY, WALL), body, at(-hw + leftWidth / 2, 0, zFront));
    parts.add(chamferBox(rightWidth, GROUND_STOREY, WALL), body, at(hw - rightWidth / 2, 0, zFront));
    parts.add(
      chamferBox(layout.doorWidth, GROUND_STOREY - DOOR_HEAD, WALL),
      trim,
      at(0, DOOR_HEAD, zFront),
    );
    for (const side of [-1, 1]) {
      const x = side * (layout.doorWidth / 2 + Math.max(leftWidth, rightWidth) / 2);
      parts.add(chamferBox(1.5, 1.5, 0.12), PALETTE.horizon, at(x, 1.2, depth / 2 + 0.02));
      parts.add(chamferBox(1.74, 0.18, 0.2), trim, at(x, 1.1, depth / 2 + 0.04));
    }
    return;
  }

  const doorLeft = layout.doorCentre - layout.doorWidth / 2;
  const doorRight = layout.doorCentre + layout.doorWidth / 2;
  const shopLeft = layout.shopCentre - layout.shopWidth / 2;
  const shopRight = layout.shopCentre + layout.shopWidth / 2;

  const pier = (x0: number, x1: number): void => {
    const w = x1 - x0;
    if (w <= 0.02) return;
    parts.add(chamferBox(w, GROUND_STOREY, WALL), body, at((x0 + x1) / 2, 0, zFront));
  };
  pier(-hw, doorLeft);
  pier(doorRight, shopLeft);
  pier(shopRight, hw);

  // Lintel over the door and the head + sill around the glazing: real openings.
  parts.add(
    chamferBox(layout.doorWidth, GROUND_STOREY - DOOR_HEAD, WALL),
    trim,
    at(layout.doorCentre, DOOR_HEAD, zFront),
  );
  parts.add(
    chamferBox(layout.shopWidth, SHOPFRONT_SILL, WALL),
    trim,
    at(layout.shopCentre, 0, zFront),
  );
  parts.add(
    chamferBox(layout.shopWidth, GROUND_STOREY - SHOPFRONT_HEAD, WALL),
    body,
    at(layout.shopCentre, SHOPFRONT_HEAD, zFront),
  );

  // Glazing bars: two slim mullions so the opening still reads as a window.
  for (const t of [0.34, 0.66]) {
    parts.add(
      chamferBox(0.12, SHOPFRONT_HEAD - SHOPFRONT_SILL, 0.16),
      trim,
      at(shopLeft + layout.shopWidth * t, SHOPFRONT_SILL, depth / 2 - 0.08),
    );
  }
  // Window box on the sill — the cheapest possible "someone lives here" signal.
  parts.add(
    chamferBox(layout.shopWidth * 0.55, 0.34, 0.4),
    accent,
    at(layout.shopCentre, SHOPFRONT_SILL, depth / 2 + 0.12),
  );
  parts.add(
    chamferBox(layout.shopWidth * 0.46, 0.22, 0.28),
    PALETTE.deepLeaf,
    at(layout.shopCentre, SHOPFRONT_SILL + 0.3, depth / 2 + 0.12),
  );

  // Door leaf, hinged open FLAT AGAINST THE PIER — beside the hole, not across it.
  //
  // It used to sit at `doorLeft + doorWidth * 0.24`, which covered the left half of
  // the aperture. That was invisible from the street and fatal from inside: the
  // interior camera's arm leaves through this hole (systems/InteriorCamera.ts), so
  // a leaf parked in it becomes a pink slab across half the frame the moment a
  // five-year-old stands in her own doorway. Clamped at the building corner for the
  // rare venue whose outer pier is narrower than the leaf.
  const leafWidth = layout.doorWidth * 0.5;
  const leafCentre = Math.max(-hw + leafWidth / 2, doorLeft - leafWidth / 2);
  parts.add(chamferBox(leafWidth, DOOR_HEAD - 0.08, 0.1), accent, at(leafCentre, 0, depth / 2 + 0.08));
  parts.add(cylinder(0.07, 0.24, 6), trim, at(leafCentre + leafWidth * 0.38, 1.0, depth / 2 + 0.14));
}

function addSidesAndBack(parts: PartBuilder, spec: VenueSpec, body: number, trim: number): void {
  const { width, depth } = spec.footprint;
  const height = wallHeight(spec);
  parts.add(chamferBox(width, height, WALL), body, at(0, 0, -depth / 2 + WALL / 2));
  for (const side of [-1, 1]) {
    parts.add(
      chamferBox(WALL, height, depth - WALL * 2),
      body,
      at(side * (width / 2 - WALL / 2), 0, 0),
    );
  }
  // Upper storeys are solid across the front; the openings are ground-floor only.
  if (spec.storeys > 1) {
    parts.add(
      chamferBox(width, height - GROUND_STOREY, WALL),
      body,
      at(0, GROUND_STOREY, depth / 2 - WALL / 2),
    );
    // A storey band ties the two floors together and gives the eye a scale cue.
    parts.add(
      chamferBox(width + 0.24, 0.26, depth + 0.24),
      trim,
      at(0, GROUND_STOREY - 0.13, 0),
    );
  }
}

function addWindows(parts: PartBuilder, spec: VenueSpec, trim: number): void {
  const { width, depth } = spec.footprint;
  const glass = PALETTE.horizon;
  for (let storey = 1; storey < spec.storeys; storey += 1) {
    const y = GROUND_STOREY + (storey - 1) * STOREY_PITCH + 0.9;
    const columns = Math.max(2, Math.floor(width / 3.0));
    for (let i = 0; i < columns; i += 1) {
      const x = -width / 2 + ((i + 0.5) * width) / columns;
      parts.add(chamferBox(1.2, 1.4, 0.12), glass, at(x, y, depth / 2 + 0.02));
      parts.add(chamferBox(1.44, 0.16, 0.2), trim, at(x, y - 0.16, depth / 2 + 0.05));
      parts.add(chamferBox(1.2, 1.4, 0.12), glass, at(x, y, -depth / 2 - 0.02));
    }
  }
  // Ground-floor side windows, so the building is not blank in profile.
  const rows = Math.max(1, Math.floor(depth / 4.0));
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < rows; i += 1) {
      const z = -depth / 2 + ((i + 0.5) * depth) / rows;
      parts.add(
        chamferBox(1.2, 1.4, 0.12),
        glass,
        at(side * (width / 2 + 0.02), 1.5, z, side > 0 ? Math.PI / 2 : -Math.PI / 2),
      );
      parts.add(
        chamferBox(1.44, 0.16, 0.2),
        trim,
        at(side * (width / 2 + 0.05), 1.34, z, side > 0 ? Math.PI / 2 : -Math.PI / 2),
      );
    }
  }
}

function addRoof(parts: PartBuilder, spec: VenueSpec, roofColor: number, trim: number): void {
  const { width, depth } = spec.footprint;
  const y = wallHeight(spec);
  switch (spec.roof) {
    case 'gable':
      parts.add(gableRoof(width, depth, 1.9), roofColor, at(0, y, 0));
      // Ridge cap: a slim contrasting run so the roof has a drawn edge.
      parts.add(chamferBox(0.5, 0.22, depth + 0.9), trim, at(0, y + 1.78, 0));
      break;
    case 'hip':
      parts.add(
        profileBox([
          { y: 0, hx: width / 2 + 0.34, hz: depth / 2 + 0.34, corner: 0.3 },
          { y: 0.18, hx: width / 2 + 0.4, hz: depth / 2 + 0.4, corner: 0.3 },
          { y: 2.1, hx: width * 0.16, hz: depth * 0.16, corner: 0.2 },
        ]),
        roofColor,
        at(0, y, 0),
      );
      parts.add(dome(0.42, 0.5, 8), trim, at(0, y + 2.08, 0));
      break;
    case 'cone':
      parts.add(
        cone(Math.max(width, depth) / 2 + 0.45, 2.6, 10),
        roofColor,
        at(0, y, 0),
      );
      parts.add(dome(0.34, 0.6, 8), trim, at(0, y + 2.5, 0));
      break;
    case 'flat':
    case 'mansard':
    default:
      parts.add(parapetRoof(width, depth, 0.85), roofColor, at(0, y, 0));
      parts.add(chamferBox(width + 0.5, 0.16, depth + 0.5), trim, at(0, y + 0.95, 0));
      break;
  }
}

function addAwning(parts: PartBuilder, spec: VenueSpec, layout: FrontLayout, accent: number): void {
  if (!spec.signage.awning || layout.shopWidth <= 0) return;
  const depth = spec.footprint.depth;
  const width = layout.shopWidth + 0.9;
  const stripe = PALETTE.cloudCream;
  // A sloped canopy assembled from three stepped slabs — no rotation needed, and
  // the steps read as fabric folds rather than as a wedge.
  // Heights are pinned under the fascia board (which starts at 2.66) and above a
  // 1.49-unit Dudu's head: the front lip bottoms out at 1.84, so you can walk
  // under your own shop awning.
  const steps: readonly [number, number][] = [
    [2.36, 0.24],
    [2.14, 0.56],
    [1.92, 0.88],
  ];
  steps.forEach(([y, out], index) => {
    parts.add(
      chamferBox(width, 0.22, 0.42),
      index % 2 === 0 ? accent : stripe,
      at(layout.shopCentre, y, depth / 2 + out),
    );
  });
  // Scalloped lip: the single most "cute shop" detail in the whole kit.
  const scallops = Math.max(3, Math.round(width / 0.85));
  for (let i = 0; i < scallops; i += 1) {
    const x = layout.shopCentre - width / 2 + ((i + 0.5) * width) / scallops;
    parts.add(
      chamferBox(width / scallops - 0.08, 0.3, 0.3, { corner: 0.14 }),
      i % 2 === 0 ? stripe : accent,
      at(x, 1.84, depth / 2 + 1.02),
    );
  }
}

function addSignage(
  parts: PartBuilder,
  spec: VenueSpec,
  layout: FrontLayout,
  accent: number,
  trim: number,
): void {
  const { width, depth } = spec.footprint;
  const hash = hashString(spec.id);

  // Fascia board across the sign band between the shopfront head and the eaves.
  const boardWidth = Math.min(width - 1.2, Math.max(4.5, layout.shopWidth + 2.4));
  const boardY = GROUND_STOREY - 0.94;
  const boardCentre = layout.shopWidth > 0 ? layout.shopCentre * 0.55 : 0;
  parts.add(
    roundedBox(boardWidth, 0.86, 0.26),
    accent,
    at(boardCentre, boardY, depth / 2 + 0.14),
  );
  // Glyph blocks: word count and rhythm come from the real name, so two shops
  // never carry the same mark and the band reads as lettering at 40 units.
  const words = spec.displayName.split(/\s+/).filter((w) => w.length > 1);
  const glyphs = Math.min(7, Math.max(3, words.length + 2));
  const inner = boardWidth - 0.7;
  for (let i = 0; i < glyphs; i += 1) {
    const tall = ((hash >> i) & 1) === 1;
    parts.add(
      chamferBox(inner / glyphs - 0.14, tall ? 0.42 : 0.3, 0.12),
      trim,
      at(boardCentre - inner / 2 + ((i + 0.5) * inner) / glyphs, boardY + (tall ? 0.2 : 0.28), depth / 2 + 0.3),
    );
  }

  if (!spec.signage.blade) return;
  // Blade sign: the only signal that survives an oblique view down the street.
  const bladeX = width / 2 - 0.9;
  const bladeY = GROUND_STOREY - 0.2;
  parts.add(cylinder(0.07, 0.9, 6), trim, at(bladeX, bladeY, depth / 2 + 0.08, 0));
  parts.add(chamferBox(0.9, 0.1, 0.14), trim, at(bladeX + 0.45, bladeY + 0.86, depth / 2 + 0.08));
  parts.add(
    roundedBox(0.22, 1.15, 1.6),
    accent,
    at(bladeX + 0.86, bladeY - 0.34, depth / 2 + 0.08),
  );
  parts.add(
    chamferBox(0.1, 0.5, 0.9),
    trim,
    at(bladeX + 1.0, bladeY - 0.02, depth / 2 + 0.08),
  );
}

/**
 * The prop cluster by the door.
 *
 * ART_BIBLE §7.5 calls for a hand-placed group per venue; these are the six
 * archetypes that between them cover all twenty, keyed by kind so a florist gets
 * flower buckets and a grocer gets crates. Everything sits inside the building's
 * own footprint plus 1.2, so no prop ever ends up in the street.
 */
function addDoorProps(
  parts: PartBuilder,
  spec: VenueSpec,
  layout: FrontLayout,
  accent: number,
  trim: number,
): void {
  const { width, depth } = spec.footprint;
  const zFront = depth / 2 + 0.75;
  const left = layout.doorCentre - layout.doorWidth / 2 - 0.9;
  const right = Math.min(width / 2 - 0.6, layout.doorCentre + layout.doorWidth / 2 + 0.9);

  const flowerBucket = (x: number, hue: number): void => {
    parts.add(lathe([[0.0, 0], [0.3, 0], [0.34, 0.5], [0.3, 0.56], [0.0, 0.56]], 8), trim, at(x, 0, zFront));
    parts.add(dome(0.34, 0.44, 8), hue, at(x, 0.5, zFront));
  };
  const crate = (x: number, y: number, hue: number): void => {
    parts.add(chamferBox(0.85, 0.5, 0.7), hue, at(x, y, zFront));
  };
  const aBoard = (x: number): void => {
    parts.add(chamferBox(0.9, 1.05, 0.16), trim, at(x, 0, zFront, 0.22));
    parts.add(chamferBox(0.9, 1.05, 0.16), trim, at(x, 0, zFront + 0.34, -0.22));
    parts.add(chamferBox(0.68, 0.4, 0.08), accent, at(x, 0.45, zFront - 0.04, 0.22));
  };
  const bench = (x: number): void => {
    parts.add(chamferBox(1.7, 0.14, 0.5), PALETTE.toffee, at(x, 0.44, zFront));
    parts.add(chamferBox(1.7, 0.36, 0.12), PALETTE.toffee, at(x, 0.58, zFront - 0.2));
    for (const side of [-0.7, 0.7]) {
      parts.add(post(0.09, 0.07, 0.44, 6), trim, at(x + side, 0, zFront - 0.16));
      parts.add(post(0.09, 0.07, 0.44, 6), trim, at(x + side, 0, zFront + 0.18));
    }
  };
  const lamp = (x: number): void => {
    parts.add(post(0.16, 0.1, 3.1, 8), PALETTE.espresso, at(x, 0, zFront));
    parts.add(cone(0.36, 0.42, 8), accent, at(x, 3.05, zFront));
    parts.add(dome(0.2, 0.22, 8), PALETTE.butter, at(x, 2.94, zFront));
  };
  const planter = (x: number): void => {
    parts.add(chamferBox(1.1, 0.5, 0.7, { corner: 0.18 }), PALETTE.warmSand, at(x, 0, zFront));
    parts.add(dome(0.42, 0.5, 8), PALETTE.deepLeaf, at(x - 0.24, 0.46, zFront));
    parts.add(dome(0.3, 0.36, 8), PALETTE.cuteGrass, at(x + 0.26, 0.46, zFront));
  };

  switch (spec.kind) {
    case 'florist':
      flowerBucket(left, PALETTE.strawberry);
      flowerBucket(left - 0.8, PALETTE.butter);
      flowerBucket(right, PALETTE.lilac);
      break;
    case 'grocer':
      crate(left, 0, PALETTE.toffee);
      crate(left, 0.52, PALETTE.meadowGold);
      crate(left - 0.95, 0, PALETTE.toffee);
      aBoard(right);
      break;
    case 'bakery':
    case 'cafe':
      aBoard(left);
      bench(right - 0.4);
      planter(left - 1.3);
      break;
    case 'icecream':
      aBoard(left);
      parts.add(post(0.12, 0.1, 2.2, 8), trim, at(right, 0, zFront));
      parts.add(cone(1.05, 0.9, 10), accent, at(right, 2.05, zFront));
      break;
    case 'school':
    case 'library':
      bench(left);
      planter(right);
      lamp(right + 1.4);
      break;
    case 'clinic':
    case 'fire':
    case 'police':
      lamp(left);
      planter(right);
      break;
    case 'station':
      // Waiting benches flanking the doors and a lamp for the early service.
      bench(left);
      bench(right - 0.4);
      lamp(right + 1.4);
      break;
    case 'pavilion':
      bench(left);
      bench(right);
      break;
    default:
      planter(left);
      aBoard(right);
      break;
  }
}

function addPlinth(parts: PartBuilder, spec: VenueSpec, trim: number): void {
  const { width, depth } = spec.footprint;
  parts.add(
    chamferBox(width + 0.6, PLINTH, depth + 0.6, { corner: 0.25 }),
    trim,
    at(0, -PLINTH + 0.02, 0),
  );
  // Doorstep, so the entrance has a threshold instead of a floating hole.
  parts.add(chamferBox(2.6, 0.16, 1.1, { corner: 0.2 }), trim, at(0, 0, depth / 2 + 0.55));
}

/** Wall-run colliders with a genuine gap at the door. */
function shellColliders(spec: VenueSpec, layout: FrontLayout): Collider[] {
  const { width, depth } = spec.footprint;
  const colliders: Collider[] = [];
  const hw = width / 2 - WALL / 2;
  const hd = depth / 2 - WALL / 2;
  const doorCentre = layout.shopWidth > 0 ? layout.doorCentre : 0;
  // Skipping every circle whose centre is inside this radius leaves a clear gap
  // of exactly `doorWidth`, which is 1.80 -- comfortably past Dudu's 1.42.
  const doorKeepOut = layout.doorWidth / 2 + COLLIDER_RADIUS;

  const run = (x0: number, z0: number, x1: number, z1: number, isFront: boolean): void => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.round(length / COLLIDER_STEP));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = x0 + (x1 - x0) * t;
      const z = z0 + (z1 - z0) * t;
      if (isFront && Math.abs(x - doorCentre) < doorKeepOut) continue;
      colliders.push({ x, z, radius: COLLIDER_RADIUS });
    }
  };

  run(-hw, -hd, hw, -hd, false);
  run(-hw, hd, hw, hd, true);
  run(-hw, -hd, -hw, hd, false);
  run(hw, -hd, hw, hd, false);
  return colliders;
}

function shellAnchors(spec: VenueSpec, layout: FrontLayout): AnchorPoint[] {
  const { width, depth } = spec.footprint;
  const doorCentre = layout.shopWidth > 0 ? layout.doorCentre : 0;
  const anchors: AnchorPoint[] = [
    { id: `${spec.id}:door`, kind: 'door', x: doorCentre, y: 0, z: depth / 2 + 1.4, yaw: Math.PI, capacity: 1 },
    { id: `${spec.id}:queue`, kind: 'queue', x: doorCentre, y: 0, z: depth / 2 + 2.6, yaw: Math.PI, capacity: 3 },
  ];
  if (spec.signage.awning) {
    anchors.push({
      id: `${spec.id}:window`,
      kind: 'easel',
      x: layout.shopCentre,
      y: 0,
      z: depth / 2 + 1.2,
      yaw: Math.PI,
      capacity: 2,
    });
  }
  anchors.push({
    id: `${spec.id}:npc`,
    kind: 'npcSpawn',
    x: -width / 2 + 1.2,
    y: 0,
    z: depth / 2 + 1.6,
    yaw: Math.PI,
    capacity: spec.npcRoles.length,
  });
  return anchors;
}

/**
 * Builds one venue shell in local space: floor centre at the origin, front wall
 * facing **+Z**, floor at y = 0.
 */
export function buildVenueShell(spec: VenueSpec): VenueShellOutput {
  const body = PALETTE[spec.palette.body];
  const trim = PALETTE[spec.palette.trim];
  const roofColor = PALETTE[spec.palette.roof];
  const accent = PALETTE[spec.palette.accent];
  const layout = frontLayout(spec);

  const exterior = new PartBuilder(`venue-${spec.id}`);
  addPlinth(exterior, spec, trim);
  addSidesAndBack(exterior, spec, body, trim);
  addFront(exterior, spec, layout, body, trim, accent);
  addWindows(exterior, spec, trim);
  addRoof(exterior, spec, roofColor, trim);
  addAwning(exterior, spec, layout, accent);
  addSignage(exterior, spec, layout, accent, trim);
  addDoorProps(exterior, spec, layout, accent, trim);

  // Interior shell: a bright floor and a skirting wash, kept separate from the
  // exterior so a future lighting pass can treat inside and outside differently.
  const { width, depth } = spec.footprint;
  const innerW = width - WALL * 2;
  const innerD = depth - WALL * 2;
  const inner = new PartBuilder(`venue-${spec.id}-inner`);
  inner.add(chamferBox(innerW, 0.12, innerD, { chamfer: 0.04 }), PALETTE.warmSand, at(0, 0.01, 0));
  inner.add(chamferBox(innerW - 0.5, 0.06, innerD - 0.5, { chamfer: 0.03 }), trim, at(0, 0.13, 0));
  for (const [w, d, x, z] of [
    [innerW, 0.1, 0, -innerD / 2 + 0.05],
    [0.1, innerD, -innerW / 2 + 0.05, 0],
    [0.1, innerD, innerW / 2 - 0.05, 0],
  ] as const) {
    inner.add(chamferBox(w, 0.22, d, { chamfer: 0.04 }), PALETTE.cloudCream, at(x, 0.12, z));
  }

  const ceilingParts = new PartBuilder(`venue-${spec.id}-ceiling`);
  ceilingParts.add(
    chamferBox(innerW, 0.14, innerD, { chamfer: 0.04 }),
    PALETTE.cloudCream,
    at(0, CLEAR_HEIGHT, 0),
  );

  const exteriorAsset = bakeParts(`venue-${spec.id}`, exterior.parts);
  const interiorAsset = bakeParts(`venue-${spec.id}-inner`, inner.parts);
  const ceilingAsset = bakeParts(`venue-${spec.id}-ceiling`, ceilingParts.parts);
  if (!exteriorAsset || !interiorAsset) {
    throw new Error(`Venue "${spec.id}" produced no geometry`);
  }

  return {
    exterior: exteriorAsset,
    interiorShell: interiorAsset,
    ceiling: ceilingAsset,
    colliders: shellColliders(spec, layout),
    anchors: shellAnchors(spec, layout),
    triangles: exterior.triangles + inner.triangles + ceilingParts.triangles,
  };
}

// --- Placement ---------------------------------------------------------------

/** A candidate building plot handed over by `CityDistrict`. */
export type VenueSlot = {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** Widest footprint the plot can take along the street. */
  readonly frontage: number;
  /** Deepest footprint the plot can take street-to-rear. */
  readonly depth: number;
  /** Zoning verdict for this plot; a venue may only claim a zone it belongs in. */
  readonly zone: Zone;
  /** Distance from the district centre; venues claim the nearest plots first. */
  readonly rank: number;
};

export type VenuePlacement = {
  readonly venue: PlacedVenue;
  readonly slot: VenueSlot;
  readonly shell: VenueShellOutput;
  readonly matrix: THREE.Matrix4;
};

function rotate(x: number, z: number, yaw: number): Vec2 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return { x: x * c + z * s, z: -x * s + z * c };
}

class Registry implements VenueRegistry {
  private readonly byIdMap = new Map<VenueId, PlacedVenue>();

  constructor(private readonly list: readonly PlacedVenue[]) {
    for (const item of list) this.byIdMap.set(item.spec.id, item);
  }

  all(): readonly PlacedVenue[] {
    return this.list;
  }

  byId(id: VenueId): PlacedVenue | null {
    return this.byIdMap.get(id) ?? null;
  }

  nearest(x: number, z: number, kind?: VenueKind): PlacedVenue | null {
    let best: PlacedVenue | null = null;
    let bestDistance = Infinity;
    for (const item of this.list) {
      if (kind && item.spec.kind !== kind) continue;
      const distance = Math.hypot(item.doorApron.x - x, item.doorApron.z - z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = item;
      }
    }
    return best;
  }

  anchors(id: VenueId): readonly AnchorPoint[] {
    return this.byIdMap.get(id)?.anchors ?? [];
  }

  containing(x: number, z: number): PlacedVenue | null {
    for (const item of this.list) {
      // Rotate the point into the venue's own frame — `rotate` is the local ->
      // world direction map, so the inverse is the same map at -yaw.
      const local = rotate(x - item.origin.x, z - item.origin.z, -item.yaw);
      if (
        Math.abs(local.x) <= item.roomBounds.max.x &&
        Math.abs(local.z) <= item.roomBounds.max.z
      ) {
        return item;
      }
    }
    return null;
  }
}

/**
 * Assigns venues to plots, nearest plot first.
 *
 * `VENUES` is ordered by how much a passer-by wants to see the place, so the
 * centre of town ends up bakery / ice cream / café / flowers and the civic slabs
 * settle on the ring. A venue that cannot fit its nearest free plot keeps looking
 * outward rather than being shrunk — the same pick-to-fit discipline the kit
 * models get, for the same reason.
 *
 * Zoning (§D.6) narrows "fit" from a size test to a size-and-zone test. Without
 * it, rank ordering alone put the town hall on whichever plot happened to be
 * nearest the centre, which after §D.3 is a 13.25 x 11.00 shopfront strip — the
 * civic core would have gone to a bakery and the town hall to a back lane. Each
 * venue now declares the zones it belongs in and skips past everything else.
 */
export function placeVenues(
  slots: readonly VenueSlot[],
  rng: Rng,
): { registry: VenueRegistry; placements: VenuePlacement[]; triangles: number; unplaced: string[] } {
  const ordered = [...slots].sort((a, b) => a.rank - b.rank);
  const taken = new Set<number>();
  const placements: VenuePlacement[] = [];
  const venues: PlacedVenue[] = [];
  const unplaced: string[] = [];
  let triangles = 0;

  for (const spec of VENUES) {
    const zones = VENUE_ZONES[spec.kind];
    // The zone list is a PREFERENCE ORDER, not a set. Read as a set, the police
    // station (`commercial | civic`) took whichever plot was nearest, and since
    // the civic ring is nearest the centre it ate one of the four civic plots —
    // leaving the town hall and the school homeless with commercial frontage to
    // spare. Walking the list in order means a venue only reaches its fallback
    // zone once its home zone is genuinely full.
    let index = -1;
    for (const zone of zones) {
      index = ordered.findIndex(
        (slot, i) =>
          !taken.has(i) &&
          slot.zone === zone &&
          slot.frontage >= spec.footprint.width &&
          slot.depth >= spec.footprint.depth,
      );
      if (index >= 0) break;
    }
    if (index < 0) {
      unplaced.push(
        `${spec.id} (needs ${spec.footprint.width.toFixed(2)} x ` +
          `${spec.footprint.depth.toFixed(2)} in ${zones.join('|')})`,
      );
      continue;
    }
    taken.add(index);
    const slot = ordered[index];
    const shell = buildVenueShell(spec);
    triangles += shell.triangles;

    // A little deterministic wobble so the row is not machine-perfect. Drawn from
    // the seeded stream, never Math.random.
    const wobble = (rng() - 0.5) * 0.16;
    const yaw = slot.yaw + wobble;

    const toWorld = (lx: number, lz: number): Vec2 => {
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      return { x: slot.x + lx * c + lz * s, z: slot.z - lx * s + lz * c };
    };

    const doorAnchor = shell.anchors.find((a) => a.kind === 'door');
    const doorWorld = toWorld(doorAnchor?.x ?? 0, doorAnchor?.z ?? spec.footprint.depth / 2 + 1.4);
    const innerHalfX = spec.footprint.width / 2 - WALL - 0.05;
    const innerHalfZ = spec.footprint.depth / 2 - WALL - 0.05;

    const placed: PlacedVenue = {
      spec,
      origin: { x: slot.x, z: slot.z },
      yaw,
      doorApron: { x: doorWorld.x, z: doorWorld.z, yaw: yaw + Math.PI },
      roomBounds: new THREE.Box3(
        new THREE.Vector3(-innerHalfX, 0, -innerHalfZ),
        new THREE.Vector3(innerHalfX, CLEAR_HEIGHT, innerHalfZ),
      ),
      anchors: shell.anchors.map((anchor) => {
        const world = toWorld(anchor.x, anchor.z);
        return { ...anchor, x: world.x, z: world.z, yaw: anchor.yaw + yaw };
      }),
      colliders: shell.colliders.map((collider) => {
        const world = toWorld(collider.x, collider.z);
        return { x: world.x, z: world.z, radius: collider.radius };
      }),
    };

    venues.push(placed);
    placements.push({
      venue: placed,
      slot,
      shell,
      matrix: new THREE.Matrix4().compose(
        new THREE.Vector3(slot.x, 0, slot.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)),
        new THREE.Vector3(1, 1, 1),
      ),
    });
  }

  return { registry: new Registry(venues), placements, triangles, unplaced };
}

/** Sanity check used by the district report: no venue may pinch its own doorway. */
export function doorGap(spec: VenueSpec): number {
  return frontLayout(spec).doorWidth;
}

/**
 * The doorway as a hole rather than as a width: local-X span and head height.
 *
 * The interior camera needs the hole, not the leaf — its whole trick is knowing
 * whether the arm behind the player leaves through the door or through a wall,
 * and `doorGap` cannot answer that because the door is pushed off-centre
 * (`frontLayout`) so the shopfront gets the wider half.
 */
export function doorSpan(spec: VenueSpec): { min: number; max: number; head: number } {
  const layout = frontLayout(spec);
  return {
    min: layout.doorCentre - layout.doorWidth / 2,
    max: layout.doorCentre + layout.doorWidth / 2,
    head: DOOR_HEAD,
  };
}

export { MIN_PASSABLE_GAP, rotate as rotateLocalToWorld };
