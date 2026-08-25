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
  interiorTone,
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

/**
 * One walkable tread of a venue's entrance stoop, in WORLD space.
 *
 * Emitted beside the shell rather than folded into `colliders` because the stoop
 * is the one part of a building that has to be both drawn AND stood on, and
 * neither existing channel can express that: `Collider` above is an upright
 * blocking circle with no top face, and the room's floor slab is a streamed
 * dynamic that does not exist until you are already inside. `CityDistrict` turns
 * each of these into a `ColliderFlag.Floor` box before the broadphase bakes.
 *
 * Floor and not Solid, on purpose: a Solid tread would be a shin-high wall to
 * anyone approaching from the side, and the motor already lifts a grounded
 * capsule onto any floor top within `stepHeight`.
 */
export interface StoopTread {
  /** Centre of the tread, world XZ. */
  readonly x: number;
  readonly z: number;
  /** World Y of the top face — the height the player's feet land on. */
  readonly y: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** The venue's yaw. Note `boxCollider` takes the NEGATED value; see `CityDistrict`. */
  readonly yaw: number;
}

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
  /**
   * Metres this venue was raised above its plot-centre ground height, to clear
   * the highest terrain inside its own room. See `gradeVenue`.
   *
   * Everything that positions itself against this building's floor must add it —
   * the shell geometry, the interior furniture, the walk collider — or the room
   * and the box it sits in end up at two different heights. 0 on level ground.
   */
  readonly lift: number;
  /**
   * The floor of the entrance, door-first: threshold, then any steps down.
   *
   * Never empty. Element 0 is the threshold landing at floor level, which every
   * venue needs whatever the ground does — the room's own slab stops 0.35 short
   * of the wall plane, so without it the last stride into a doorway is taken on
   * buried terrain. Elements after it appear only on a slope: a graded building's
   * floor can sit most of a metre above the ground outside its own door
   * (`gradeVenue`), and the motor will not climb more than 0.35 at a time, so
   * without the stair the venue is shut and nothing in the game says so.
   */
  readonly stoop: readonly StoopTread[];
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
/**
 * Local y of the surface you actually stand on inside a venue.
 *
 * The interior shell lays a 0.12 slab centred on y = 0.01 and a trim inlay on
 * top of it; this is the inlay's top face. Everything that lives in a room —
 * furniture, the walkable floor collider, the pair's feet — measures from HERE,
 * not from y = 0. Before it existed the two disagreed and every chair in the
 * world stood 16 cm underground.
 */
export const FLOOR_TOP = 0.16;
const PLINTH = 0.3;
/**
 * Entrance-stoop geometry: how tall one tread is, and how far it projects.
 *
 * `STOOP_RISE` is the number that matters, and it is not a taste call — it is
 * checked against the character motor's `stepHeight` (0.35, CharacterController
 * `PLAYER_MOTOR`), which is the tallest lip a walking capsule can climb. A venue
 * whose floor sits further above the pavement than that is not "a bit awkward to
 * get into", it is **sealed**, and nothing in the game says so: you walk at the
 * door and stop. 0.26 leaves 9 cm for the ground snap to work in.
 *
 * The run is deliberately short. Projection is `drop / rise * run`, so a comfy
 * 0.60 tread would push nearly 2 m of stair across the pavement on the worst
 * plot and swallow the bench and the A-board outside the door. 0.42 keeps the
 * whole flight inside the plinth's own apron, and a steep stoop is what a shop
 * front has anyway. Physics does not care either way: `floorHeight` tests the
 * capsule's centre point, not its radius, so a narrow tread is a real step.
 */
const STOOP_RISE = 0.26;
const STOOP_RUN = 0.42;
/** 6 x 0.26 = 1.56 of descent, against a 0.68 worst case measured across town. */
const STOOP_MAX_TREADS = 6;
/**
 * How far the treads reach back UNDER the front wall, past `depth / 2`.
 *
 * The room's walkable slab stops at `innerHalfZ` — 0.35 short of the wall plane —
 * so there is a 0.35 strip of bare doorway between the floor collider and
 * anything outside, and the ground showing through it is the buried terrain under
 * the building. Step into that strip and you are standing in a hole with the
 * floor above your head; on the worst plot in town the hole was 0.52 deep against
 * a motor that climbs 0.35. Every tread reaches 0.60 back, overlapping the slab
 * by a quarter of a metre, so the handover happens on solid floor. Buried under
 * the room, so it costs nothing visually.
 */
const STOOP_UNDERLAP = 0.6;
/**
 * Projection of the threshold — tread zero, the landing at floor level.
 *
 * There has always been a threshold slab drawn outside every door. What there has
 * never been is a threshold you can stand on: it lives in the exterior batch,
 * which is scenery, and the first standable thing at a door is the room's own
 * floor slab, 0.35 back from the wall plane. So on every venue in town the last
 * 0.35 m of the doorway is bare buried terrain, and the measured climb out of that
 * hole was 0.52 m at Honeypot Bank against a 0.35 m `stepHeight` — the door of a
 * building whose stoop looked, from outside, perfectly reasonable.
 *
 * Making the threshold tread zero fixes that everywhere at once and makes the flat
 * case and the graded case the same code path: `treads` is now never empty, and
 * whatever the hill does, the doorway itself is floored at floor level.
 */
const THRESHOLD_RUN = 0.55;
/**
 * How far past a tread's outer edge the ground beneath it is sampled.
 *
 * The handover from terrain to a tread is a LINE, not a ramp: `floorHeight` gives
 * the capsule a box the instant its centre point crosses into the box's XZ rect.
 * So the ground that decides whether the last step is climbable is the ground at
 * that line, and a probe placed a comfortable half-metre further out reads the
 * hillside the stair is standing on instead. Getting this wrong is not academic —
 * cutting treads against ground 0.42 out while the step is actually taken at the
 * edge left Cloudcup Cafe with a 0.68 m drop off a stoop that had been declared
 * finished.
 *
 * Exported because `InteriorKit`'s `doorStep` diagnostic has to measure at the
 * same line the stair was cut against, or it grades the stair on a different exam.
 */
export const STOOP_LIP_PROBE = 0.02;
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
  standoff = 0,
  baseY = 0,
): void {
  const { width, depth } = spec.footprint;
  // Clear of the stoop, and standing on whatever level the stoop lands at. Both
  // are 0 on a flat plot; on a graded one, leaving them where they were put the
  // bench and the A-board inside the bottom two steps.
  const zFront = depth / 2 + 0.75 + standoff;
  const left = layout.doorCentre - layout.doorWidth / 2 - 0.9;
  const right = Math.min(width / 2 - 0.6, layout.doorCentre + layout.doorWidth / 2 + 0.9);
  /** `at`, with the stoop's landing height folded in. Props are base-anchored. */
  const on = (x: number, y: number, z: number, yaw?: number): THREE.Matrix4 =>
    at(x, baseY + y, z, yaw);

  const flowerBucket = (x: number, hue: number): void => {
    parts.add(lathe([[0.0, 0], [0.3, 0], [0.34, 0.5], [0.3, 0.56], [0.0, 0.56]], 8), trim, on(x, 0, zFront));
    parts.add(dome(0.34, 0.44, 8), hue, on(x, 0.5, zFront));
  };
  const crate = (x: number, y: number, hue: number): void => {
    parts.add(chamferBox(0.85, 0.5, 0.7), hue, on(x, y, zFront));
  };
  const aBoard = (x: number): void => {
    parts.add(chamferBox(0.9, 1.05, 0.16), trim, on(x, 0, zFront, 0.22));
    parts.add(chamferBox(0.9, 1.05, 0.16), trim, on(x, 0, zFront + 0.34, -0.22));
    parts.add(chamferBox(0.68, 0.4, 0.08), accent, on(x, 0.45, zFront - 0.04, 0.22));
  };
  const bench = (x: number): void => {
    parts.add(chamferBox(1.7, 0.14, 0.5), PALETTE.toffee, on(x, 0.44, zFront));
    parts.add(chamferBox(1.7, 0.36, 0.12), PALETTE.toffee, on(x, 0.58, zFront - 0.2));
    for (const side of [-0.7, 0.7]) {
      parts.add(post(0.09, 0.07, 0.44, 6), trim, on(x + side, 0, zFront - 0.16));
      parts.add(post(0.09, 0.07, 0.44, 6), trim, on(x + side, 0, zFront + 0.18));
    }
  };
  const lamp = (x: number): void => {
    parts.add(post(0.16, 0.1, 3.1, 8), PALETTE.espresso, on(x, 0, zFront));
    parts.add(cone(0.36, 0.42, 8), accent, on(x, 3.05, zFront));
    parts.add(dome(0.2, 0.22, 8), PALETTE.butter, on(x, 2.94, zFront));
  };
  const planter = (x: number): void => {
    parts.add(chamferBox(1.1, 0.5, 0.7, { corner: 0.18 }), PALETTE.warmSand, on(x, 0, zFront));
    parts.add(dome(0.42, 0.5, 8), PALETTE.deepLeaf, on(x - 0.24, 0.46, zFront));
    parts.add(dome(0.3, 0.36, 8), PALETTE.cuteGrass, on(x + 0.26, 0.46, zFront));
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
      parts.add(post(0.12, 0.1, 2.2, 8), trim, on(right, 0, zFront));
      parts.add(cone(1.05, 0.9, 10), accent, on(right, 2.05, zFront));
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

/**
 * The plinth, plus however much foundation this particular plot needs.
 *
 * `foundation` is extra depth added *below* the plinth, never above it, so the
 * 2 cm of plinth that shows on flat ground shows exactly the same on a slope —
 * on level plots `foundation` is 0 and this is the geometry it always was. On a
 * fall it is the difference between a building standing on a hillside and a
 * building hovering over one: lifting a venue clear of its own uphill ground
 * (see `placeVenues`) is also how far it then floats above its downhill ground,
 * and the hole that opens under the low corner is a straight view into the void.
 * Costs nothing to make a box taller.
 */
function addPlinth(
  parts: PartBuilder,
  spec: VenueSpec,
  layout: FrontLayout,
  trim: number,
  foundation = 0,
  treads: readonly number[] = [FLOOR_TOP],
): void {
  const { width, depth } = spec.footprint;
  const height = PLINTH + Math.max(0, foundation);
  parts.add(
    chamferBox(width + 0.6, height, depth + 0.6, { corner: 0.25 }),
    trim,
    at(0, -height + 0.02, 0),
  );

  // The stoop goes under the DOOR, which is not the middle of the building:
  // `frontLayout` pushes the door off-centre so the shopfront gets the wider
  // half. Pinned at x = 0 it used to land under the glazing on every venue with
  // a shopfront — a step slab in front of the window and a bare drop at the door.
  const doorCentre = stoopCentreFor(layout);

  // A stepped mass, not a flight of slabs: every tread reaches back under the
  // wall and down past the plinth's foot, so each one is a solid block with only
  // its top face showing and there is never daylight under the stair. On a flat
  // plot there is exactly one of them and it is the threshold slab that has
  // always been here — just squarer, and now something you can stand on.
  const stoopWidth = stoopWidthFor(layout);
  treads.forEach((top, index) => {
    const outer = depth / 2 + treadOuter(index);
    const run = outer + STOOP_UNDERLAP - depth / 2;
    const bottom = Math.min(-height + 0.02, top) - 0.5;
    parts.add(
      chamferBox(stoopWidth, top - bottom, run, { corner: 0.14 }),
      trim,
      at(doorCentre, bottom, outer - run / 2),
    );
  });
}

/**
 * How far tread `index` projects past the front wall plane, in metres.
 *
 * The one place the stair's plan is written down. Called by the geometry, by the
 * colliders and by the grading pass that decides how many treads there are — if
 * any two of those disagreed by so much as a centimetre the result would be a
 * step you can see and fall through, which is worse than no step at all.
 */
function treadOuter(index: number): number {
  return THRESHOLD_RUN + index * STOOP_RUN;
}

/**
 * How wide the entrance stoop is, door width plus a shoulder each side.
 *
 * Shared by the geometry and the colliders, for the same reason as `treadOuter`.
 */
function stoopWidthFor(layout: FrontLayout): number {
  return Math.max(2.6, layout.doorWidth + 0.9);
}

/** Where along the frontage the stoop sits. Centred when there is no shopfront. */
function stoopCentreFor(layout: FrontLayout): number {
  return layout.shopWidth > 0 ? layout.doorCentre : 0;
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
export function buildVenueShell(
  spec: VenueSpec,
  foundation = 0,
  treads: readonly number[] = [FLOOR_TOP],
): VenueShellOutput {
  const body = PALETTE[spec.palette.body];
  const trim = PALETTE[spec.palette.trim];
  const roofColor = PALETTE[spec.palette.roof];
  const accent = PALETTE[spec.palette.accent];
  const layout = frontLayout(spec);

  const exterior = new PartBuilder(`venue-${spec.id}`);
  addPlinth(exterior, spec, layout, trim, foundation, treads);
  addSidesAndBack(exterior, spec, body, trim);
  addFront(exterior, spec, layout, body, trim, accent);
  addWindows(exterior, spec, trim);
  addRoof(exterior, spec, roofColor, trim);
  addAwning(exterior, spec, layout, accent);
  addSignage(exterior, spec, layout, accent, trim);
  addDoorProps(
    exterior,
    spec,
    layout,
    accent,
    trim,
    // Props stand clear of the bottom tread and on the level it lands at, both
    // expressed as a DELTA from the threshold-only case — so a flat plot passes
    // (0, 0) and the bench, the A-board and the flower buckets sit exactly where
    // they always have. Only a graded venue moves them, and only outward and
    // down, which is where its pavement went.
    treadOuter(treads.length - 1) - THRESHOLD_RUN,
    (treads[treads.length - 1] ?? FLOOR_TOP) - FLOOR_TOP,
  );

  // Interior shell: the room you actually stand in.
  //
  // This used to be four surfaces within two L* of each other — warmSand floor,
  // cloudCream inlay, cloudCream skirting, and the cloudCream *exterior* body
  // seen from the inside. Under a hemisphere light, with no AO anywhere in the
  // renderer and a sun that never reaches indoors, every one of them got the
  // identical indirect term: a white void with no corner line, no contact shadow
  // and no floor.
  //
  // The fix is entirely albedo, because albedo is the only lever an interior has.
  // Every tone is pushed below `GRADE_FLATTENS_ABOVE` (see primitives.ts) so the
  // cute grade cannot clamp them all back to the same white, and the wall is
  // banded — dark skirting, mid dado, light above — so the eye gets a horizontal
  // scale cue and a fake contact shadow where the wall meets the floor.
  const { width, depth } = spec.footprint;
  const innerW = width - WALL * 2;
  const innerD = depth - WALL * 2;
  const inner = new PartBuilder(`venue-${spec.id}-inner`);

  // Four steps of value, darkest at the floor line. The accent and body are both
  // pulled toward a neutral before being darkened: `shade` alone sends butter
  // yellow to olive once the grade's 1.45 saturation boost gets hold of it.
  // The venue's accent is deliberately kept OFF the two big surfaces.
  //
  // Measured: a dado authored `#A68E5B` from butter renders `#DFDA00` — the blue
  // channel goes to literally zero and the hue swings from orange into lime. Any
  // saturated hue does this, and the accents are all saturated by design, so a
  // wall-sized field of one is a coin flip on whether the room comes out
  // fluorescent. The accent goes on the 7 cm rail instead, where lurid reads as
  // cheerful piping rather than as a broken room, and the dado takes a fixed warm
  // brown that renders the same in all twenty venues.
  const floorField = interiorTone(PALETTE.biscuitTan, 0.92, 0.16);
  const floorFieldAlt = interiorTone(PALETTE.biscuitTan, 0.83, 0.16);
  const floorBorder = interiorTone(PALETTE.toffee, 0.84, 0.16);
  const skirtTone = interiorTone(PALETTE.toffee, 0.56, 0.18);
  const dadoTone = interiorTone(PALETTE.toffee, 0.95, 0.25);
  const railTone = interiorTone(accent, 0.78, 0.45);
  const wallTone = interiorTone(body, 0.78, 0.45);

  // The slab is the BORDER and the inlay is the field, so the room reads as a
  // rug inside a frame. The inlay is also load-bearing geometry: it used to be
  // 0.06 proud, which put the walking surface at 0.19 while everything else in
  // the building measured from 0 — the step is what sank every chair. 0.03 lands
  // its top on FLOOR_TOP, which furniture and the walk collider both key off.
  inner.add(chamferBox(innerW, 0.12, innerD, { chamfer: 0.04 }), floorBorder, at(0, 0.01, 0));

  // Planks, not one slab. A single flat rectangle the size of a room has no scale
  // in it at all — the town hall floor read as a bounce castle — and the cheapest
  // way to give a floor scale is a repeating line. Laid with a 5 cm gap so the
  // darker slab underneath shows through as a grout line, which is free line work.
  //
  // Strips rather than a checker on purpose: `chamferBox` is a four-ring loft at
  // ~28 triangles whatever its chamfer, so a tiled floor is 40+ boxes a room and
  // ~22 k triangles across the twenty venues — a third of the whole district for
  // a pattern that a strip does just as well.
  const fieldW = innerW - 0.5;
  const fieldD = innerD - 0.5;
  const planks = Math.max(3, Math.min(9, Math.round(fieldW / 1.15)));
  const plankW = fieldW / planks;
  for (let i = 0; i < planks; i += 1) {
    inner.add(
      chamferBox(plankW - 0.05, 0.03, fieldD, { chamfer: 0.012 }),
      i % 2 === 0 ? floorField : floorFieldAlt,
      at(-fieldW / 2 + plankW * (i + 0.5), 0.13, 0),
    );
  }

  // Three walls get lined: back and both sides. The front is door and shopfront
  // glass, and a liner across it would brick up the opening you walk in through.
  // Each band is a plain box — no chamfer — because these are flat wall panels
  // seen edge-on, and the loft rings would triple the shell's triangle count for
  // a bevel nobody can see.
  // The rail is the thin one, and it is the point of the whole stack: two tones
  // meeting edge to edge still read as a gradient under an unoccluded hemisphere,
  // where a proud lip catches a different normal and draws an actual line.
  const bands: readonly (readonly [y: number, h: number, t: number, color: number])[] = [
    [FLOOR_TOP, 0.34, 0.11, skirtTone],
    [FLOOR_TOP + 0.34, 0.72, 0.07, dadoTone],
    [FLOOR_TOP + 1.06, 0.07, 0.12, railTone],
    [FLOOR_TOP + 1.13, CLEAR_HEIGHT - FLOOR_TOP - 1.13, 0.05, wallTone],
  ];
  for (const [y, h, t, color] of bands) {
    inner.add(chamferBox(innerW, h, t), color, at(0, y, -innerD / 2 + t / 2));
    for (const side of [-1, 1]) {
      inner.add(chamferBox(t, h, innerD), color, at(side * (innerW / 2 - t / 2), y, 0));
    }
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

/** Probe resolution per axis for `gradeVenue`. Odd, so the plot centre is sampled. */
const GRADE_PROBE = 7;

/**
 * Sits one venue on its plot: how far to lift it, and how much foundation that costs.
 *
 * Every venue used to be pinned to the ground height at the centre of its plot,
 * which is right only if the plot is level. It rarely is — the worst measured
 * footprint falls 1.08 m from its high corner to its low one — and a flat floor
 * slab pinned to the *average* of a slope has terrain standing proud of it on
 * the uphill half. That renders as a wedge of open-world grass lying across the
 * inside of the room with the near chair legs buried in it, and no amount of
 * interior lighting or palette work touches it, because the thing you are
 * looking at is the hillside, seen from inside the building.
 *
 * Physics never noticed: the floor collider carries `NoTerrain`, so the player
 * has always walked on a level floor through the middle of a hill.
 *
 * `lift` raises the building until its floor clears its own highest ground.
 * `foundation` then pays for that lift plus the plot's natural fall, so the low
 * corner still meets earth instead of hanging over a gap. Both are 0 on level
 * ground, which is what keeps flat plots byte-identical to before.
 *
 * `treads` is the bill for the other two. Raising a building to keep the hill
 * out of its front room is also exactly how far its front door then stands above
 * the pavement, and the motor climbs 0.35 — so this pass is not finished until
 * it has cut a stair back down. Measured across town the worst door was already
 * 0.51 above its own apron BEFORE any lift existed, which means Cloudcup Cafe
 * has been unenterable on foot for as long as the district has had hills on it.
 */
function gradeVenue(
  spec: VenueSpec,
  x: number,
  z: number,
  yaw: number,
  innerHalfX: number,
  innerHalfZ: number,
  groundAt: (x: number, z: number) => number,
): { lift: number; foundation: number; treads: number[]; doorCentre: number; width: number } {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const probe = (hx: number, hz: number): { high: number; low: number } => {
    let high = -Infinity;
    let low = Infinity;
    for (let j = 0; j < GRADE_PROBE; j += 1) {
      const lz = -hz + (2 * hz * j) / (GRADE_PROBE - 1);
      for (let i = 0; i < GRADE_PROBE; i += 1) {
        const lx = -hx + (2 * hx * i) / (GRADE_PROBE - 1);
        const y = groundAt(x + lx * cos + lz * sin, z - lx * sin + lz * cos);
        if (y > high) high = y;
        if (y < low) low = y;
      }
    }
    return { high, low };
  };

  const natural = groundAt(x, z);
  // The room, not the footprint: ground under the walls is hidden by the walls,
  // and probing it would lift the building for relief nobody can see.
  const room = probe(innerHalfX, innerHalfZ);
  const lift = Math.max(0, room.high - (natural + FLOOR_TOP));

  // The plinth oversails the footprint by 0.3 a side, so the foundation has to
  // reach the lowest ground under *that* rectangle, not under the walls.
  const skirt = probe(spec.footprint.width / 2 + 0.3, spec.footprint.depth / 2 + 0.3);
  const foundation = Math.max(0, natural + lift - skirt.low - PLINTH);

  // The stair down to the pavement. Local y = 0 is the shell's origin, which
  // sits at `natural + lift`, so the ground under a point of the stoop is
  // `groundAt(...) - originY`.
  //
  // Tread zero is the threshold and is unconditional — it is the landing at
  // floor level that bridges the bare strip of doorway between the room's slab
  // and the world. Everything after it is hill, cut one riser at a time, and the
  // loop stops the moment the ground at the last tread's own edge is within one
  // step of it. On a flat plot that is true on the first iteration, so `treads`
  // comes back as the single threshold and the geometry is what it always was.
  //
  // The test point is the edge of the tread you are ALREADY on, not of the one
  // being considered: that is the line the player actually steps off (see
  // `STOOP_LIP_PROBE`). Testing the next tread's edge instead asks whether the
  // ground half a metre further out is close enough, and happily stops a stair
  // one riser above a hole.
  const layout = frontLayout(spec);
  const doorCentre = stoopCentreFor(layout);
  const originY = natural + lift;
  /** Ground under the lip of tread `index`, relative to the shell's origin. */
  const lipGround = (index: number): number => {
    const outer = spec.footprint.depth / 2 + treadOuter(index) + STOOP_LIP_PROBE;
    return (
      groundAt(x + doorCentre * cos + outer * sin, z - doorCentre * sin + outer * cos) - originY
    );
  };
  const treads: number[] = [FLOOR_TOP];
  for (let i = 1; i <= STOOP_MAX_TREADS; i += 1) {
    const above = treads[i - 1];
    if (above - lipGround(i - 1) <= STOOP_RISE) break;
    // Clamped to the ground under its own lip so the last tread lands ON the
    // pavement rather than hanging one riser over it, and never above the tread
    // it hangs off — a stoop only ever goes down.
    treads.push(Math.min(above, Math.max(lipGround(i), above - STOOP_RISE)));
  }

  return { lift, foundation, treads, doorCentre, width: stoopWidthFor(layout) };
}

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
  groundAt?: (x: number, z: number) => number,
): { registry: VenueRegistry; placements: VenuePlacement[]; triangles: number; unplaced: string[] } {
  // Default to dead flat rather than importing the world's heightfield: the unit
  // tests place venues with no terrain at all, and a flat world grades to a lift
  // of 0 and a foundation of 0 — exactly the geometry this module shipped before
  // grading existed. Callers with real ground pass it in.
  const ground = groundAt ?? ((): number => 0);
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
    // A little deterministic wobble so the row is not machine-perfect. Drawn from
    // the seeded stream, never Math.random. Drawn before the shell is built
    // because the grading pass below needs the final yaw, and `buildVenueShell`
    // takes no rng — so moving the draw up leaves the stream untouched.
    const wobble = (rng() - 0.5) * 0.16;
    const yaw = slot.yaw + wobble;

    const toWorld = (lx: number, lz: number): Vec2 => {
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      return { x: slot.x + lx * c + lz * s, z: slot.z - lx * s + lz * c };
    };

    const innerHalfX = spec.footprint.width / 2 - WALL - 0.05;
    const innerHalfZ = spec.footprint.depth / 2 - WALL - 0.05;

    const grade = gradeVenue(spec, slot.x, slot.z, yaw, innerHalfX, innerHalfZ, ground);
    const shell = buildVenueShell(spec, grade.foundation, grade.treads);
    triangles += shell.triangles;

    const doorAnchor = shell.anchors.find((a) => a.kind === 'door');
    const doorWorld = toWorld(doorAnchor?.x ?? 0, doorAnchor?.z ?? spec.footprint.depth / 2 + 1.4);

    // Same numbers `addPlinth` drew the stair from, lifted into world space —
    // the boxes you stand on ARE the boxes you can see.
    const originY = ground(slot.x, slot.z) + grade.lift;
    const stoop: StoopTread[] = grade.treads.map((top, index) => {
      const outer = spec.footprint.depth / 2 + treadOuter(index);
      const run = outer + STOOP_UNDERLAP - spec.footprint.depth / 2;
      const centre = toWorld(grade.doorCentre, outer - run / 2);
      return {
        x: centre.x,
        z: centre.z,
        y: originY + top,
        halfWidth: grade.width / 2,
        halfDepth: run / 2,
        yaw,
      };
    });

    const placed: PlacedVenue = {
      spec,
      origin: { x: slot.x, z: slot.z },
      yaw,
      doorApron: { x: doorWorld.x, z: doorWorld.z, yaw: yaw + Math.PI },
      lift: grade.lift,
      stoop,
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
