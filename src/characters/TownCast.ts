/**
 * The eight who live here.
 *
 * ART_BIBLE §9.2 asks for a named cast on a day loop; `NpcAppearance.ts` gives
 * the town ninety strangers. This file is the other half: eight residents who
 * are AUTHORED, not generated — each one parked at her own venue, with a day
 * shape and a face that never changes between runs.
 *
 * Two rules make that safe:
 *
 *   1. Nothing here calls `makeAppearance`. Every appearance is a literal. If the
 *      cast drew from the generator it would re-phase the crowd's rng stream and
 *      `auditPalette` would be auditing a different town, so the eight of them
 *      cost the procedural population exactly zero.
 *   2. Nothing here is displayed as text. `name` and `title` are data the test
 *      hooks read back; no nameplate ships in this PR (GAME_DESIGN §12.1, and
 *      §0 — no free text anywhere near the player).
 *
 * Silhouettes are separated on purpose, because "who is that up ahead" has to be
 * answerable at 30 gu from shape alone: Goro is the tallest at 0.95 with a
 * scarf, Tuk the shortest at 0.85 under a cap, Momo reads wide behind her apron,
 * Pip is the tiny one with the satchel. The 0.85..0.95 band is ART_BIBLE §10.2
 * rule 6 — the heroes stay the tallest figures on the street — and it is
 * asserted at module load below rather than left to review.
 *
 * The species field may now say `bear` and `panda` (CLAUDE.md owner override,
 * 2026-08-13). Only this file may say it: `ROLE_PROFILE` still cannot roll one.
 */

import type { NpcSpec, ScheduleEntry } from '../entities/Npc';
import { NPC_BASE_HEIGHT, NPC_BASE_RADIUS } from '../entities/Npc';
import type { VenueKind, VenueRegistry } from '../world/VenueCatalogue';
import type {
  AccessoryKind,
  NpcAppearance,
  NpcRole,
  Socket,
  Species,
} from './NpcAppearance';
import { earMorphOf, ESPRESSO_LINE, speciesShapeOf } from './NpcAppearance';

/**
 * One authored townsperson.
 *
 * `venue` is a KIND, not a venue id: the district generator decides which plots
 * exist on a given seed, and a resident whose shop never got built still has to
 * stand somewhere sensible (`World.populateInhabitants` falls her back to a high
 * street sidewalk node) rather than throw a whole world away.
 */
export interface TownResident {
  /** Stable slug. Used for seeds and test lookups, never shown. */
  readonly id: string;
  readonly name: string;
  /** What she does, one noun phrase. Authored data; not rendered. */
  readonly title: string;
  /** Who she is, one line. Authored data; not rendered. */
  readonly personality: string;
  readonly venue: VenueKind;
  readonly appearance: NpcAppearance;
  /** Her day: a morning mark, an afternoon one and an evening one, all distinct. */
  readonly schedule: readonly ScheduleEntry[];
  /** §7.3 walk band, 1.4..2.2. Slower than the crowd — residents are not commuters. */
  readonly walkSpeed: number;
}

/**
 * Appearance seeds live in their own range so they can never collide with a
 * generated agent's (`createNpcSpec` derives its seed from the agent id through
 * a hash). Nothing re-rolls off these; they exist so `appearance.seed` is a real
 * identity a diagnostic can print.
 */
const RESIDENT_SEED_BASE = 0x7e5d0000;

interface AuthoredLook {
  readonly species: Species;
  readonly fur: string;
  /** Muzzle / inner-ear value step. Authored, not derived — these are portraits. */
  readonly accent: string;
  readonly blush: string;
  readonly accessory: AccessoryKind;
  readonly accessorySocket: Socket;
  readonly accessoryColor: string;
  /** 0.85..0.95 (ART_BIBLE §10.2 rule 6). Asserted at module load. */
  readonly sizeScale: number;
  /** Stride multiplier. Nobody in the cast walks on the same cadence. */
  readonly gait: number;
}

/**
 * Assemble the literal. Ear/muzzle/eye/tail and the ear morph come from the same
 * species tables the renderer uses, because the alternative — restating four
 * floats per resident — rots the first time `EAR_MORPH` is retuned and rots
 * silently, as eight townsfolk whose ears no longer match anyone else's.
 */
function authored(
  index: number,
  name: string,
  role: NpcRole,
  look: AuthoredLook,
): NpcAppearance {
  const shape = speciesShapeOf(look.species);
  return {
    seed: (RESIDENT_SEED_BASE + index) >>> 0,
    name,
    role,
    species: look.species,
    earShape: shape.ear,
    muzzle: shape.muzzle,
    eye: shape.eye,
    tail: shape.tail,
    accessory: {
      kind: look.accessory,
      socket: look.accessorySocket,
      color: look.accessoryColor,
    },
    colors: {
      fur: look.fur,
      accent: look.accent,
      blush: look.blush,
      line: ESPRESSO_LINE,
    },
    sizeScale: look.sizeScale,
    earMorph: earMorphOf(shape.ear),
    gait: look.gait,
    // Authored, so the reserved-palette guard never ran and never had to.
    rerolls: 0,
  };
}

// ---------------------------------------------------------------------------
// Day shapes
//
// Three marks each — morning, afternoon, evening — with the destinations kept
// deliberately different, so walking the same street at 10:00 and at 17:00 is
// not the same street. The leading midnight entry is the wrap-around the
// `scheduledActivity` search needs; without it 03:00 falls through to the
// evening row and the whole cast is out at 3 a.m.
// ---------------------------------------------------------------------------

const SHOPKEEPER_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 7, activity: 'idle', destination: 'work' },
  { hour: 14, activity: 'browse', destination: 'social' },
  { hour: 19, activity: 'walk', destination: 'home' },
];

const COUNTER_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 9, activity: 'idle', destination: 'work' },
  { hour: 15, activity: 'chat', destination: 'social' },
  { hour: 20, activity: 'walk', destination: 'home' },
];

const ROUNDS_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 7, activity: 'walk', destination: 'roam' },
  { hour: 13, activity: 'idle', destination: 'work' },
  { hour: 18, activity: 'chat', destination: 'social' },
  { hour: 21, activity: 'walk', destination: 'home' },
];

const SLOW_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 8, activity: 'browse', destination: 'work' },
  { hour: 13, activity: 'sit', destination: 'social' },
  { hour: 18, activity: 'idle', destination: 'home' },
];

const SCHOOL_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 8, activity: 'idle', destination: 'work' },
  { hour: 15, activity: 'walk', destination: 'roam' },
  { hour: 19, activity: 'sit', destination: 'home' },
];

const BUSKING_DAY: readonly ScheduleEntry[] = [
  { hour: 0, activity: 'sit', destination: 'home' },
  { hour: 9, activity: 'chat', destination: 'work' },
  { hour: 14, activity: 'idle', destination: 'social' },
  { hour: 19, activity: 'walk', destination: 'home' },
];

// ---------------------------------------------------------------------------
// The cast
// ---------------------------------------------------------------------------

export const TOWN_CAST: readonly TownResident[] = [
  {
    id: 'momo',
    name: 'Momo',
    title: 'baker at Honeycrumb',
    personality: 'Warm and unhurried; dusts flour off her apron before she waves.',
    venue: 'bakery',
    walkSpeed: 1.5,
    schedule: SHOPKEEPER_DAY,
    appearance: authored(0, 'Momo', 'baker', {
      species: 'bear',
      fur: '#a87a5c', // Toffee Shade — bear-brown, allowed since the override.
      accent: '#d8ab84',
      blush: '#f7b2c1',
      accessory: 'apron',
      accessorySocket: 'front',
      accessoryColor: '#ffd866',
      sizeScale: 0.93,
      gait: 0.88,
    }),
  },
  {
    id: 'pip',
    name: 'Pip',
    title: 'postie on her round',
    personality: 'Always mid-delivery; stops so fast the satchel swings past her.',
    venue: 'post',
    walkSpeed: 2.1,
    schedule: ROUNDS_DAY,
    appearance: authored(1, 'Pip', 'postmaster', {
      species: 'sparrow',
      fur: '#8fcbf0', // Sky Blue
      accent: '#bfe2f7',
      blush: '#f2b77e',
      accessory: 'satchel',
      accessorySocket: 'front',
      accessoryColor: '#f1738c',
      sizeScale: 0.86,
      gait: 1.13,
    }),
  },
  {
    id: 'nana',
    name: 'Nana',
    title: 'elder at Petalpop Flowers',
    personality: 'Talks to the buckets of tulips; remembers everybody twice.',
    venue: 'florist',
    walkSpeed: 1.4,
    schedule: SLOW_DAY,
    appearance: authored(2, 'Nana', 'elder', {
      species: 'sheep',
      fur: '#ede0c6', // Warm Sand
      accent: '#f7efdd',
      blush: '#ee6b8e',
      accessory: 'beret',
      accessorySocket: 'head',
      accessoryColor: '#c6b6f0',
      sizeScale: 0.9,
      gait: 0.86,
    }),
  },
  {
    id: 'tuk',
    name: 'Tuk',
    title: 'kid at Little Acorn',
    personality: 'Small, fast, upside-down cap; waves with both mittens at once.',
    venue: 'school',
    walkSpeed: 1.9,
    schedule: SCHOOL_DAY,
    appearance: authored(3, 'Tuk', 'child', {
      species: 'panda',
      fur: '#f0e6da', // Soft off-cream; deliberately not Bubu's #fff8f0.
      accent: '#cbbdae',
      blush: '#f7b2c1',
      accessory: 'cap',
      accessorySocket: 'head',
      accessoryColor: '#8cd264',
      sizeScale: 0.85,
      gait: 1.11,
    }),
  },
  {
    id: 'coco',
    name: 'Coco',
    title: 'scoops at Snowtail',
    personality: 'Sunny, sticky-pawed, offers you a taste of whatever is new.',
    venue: 'icecream',
    walkSpeed: 1.7,
    schedule: COUNTER_DAY,
    appearance: authored(4, 'Coco', 'vendor', {
      species: 'otter',
      fur: '#f2b77e', // Honey Blush
      accent: '#ffd8a8',
      blush: '#ee6b8e',
      accessory: 'visor',
      accessorySocket: 'head',
      accessoryColor: '#a6e3cb',
      sizeScale: 0.88,
      gait: 1.02,
    }),
  },
  {
    id: 'goro',
    name: 'Goro',
    title: 'keeps Whisperwood Library',
    personality: 'Tall, soft-spoken, has already found the book you wanted.',
    venue: 'library',
    walkSpeed: 1.45,
    schedule: SHOPKEEPER_DAY,
    appearance: authored(5, 'Goro', 'shopkeep', {
      species: 'deer',
      fur: '#ffbfa0', // Sherbet Peach
      accent: '#ffdcc8',
      blush: '#f2b77e',
      accessory: 'scarf',
      accessorySocket: 'neck',
      accessoryColor: '#8fcbf0',
      sizeScale: 0.95,
      gait: 0.9,
    }),
  },
  {
    id: 'lulu',
    name: 'Lulu',
    title: 'busks at Sunhat Pavilion',
    personality: 'Hums more than she talks; her whole song is four notes long.',
    venue: 'pavilion',
    walkSpeed: 1.6,
    schedule: BUSKING_DAY,
    appearance: authored(6, 'Lulu', 'busker', {
      species: 'frog',
      fur: '#8cd264', // Cute Grass
      accent: '#c2e8a4',
      blush: '#ee6b8e',
      accessory: 'satchel',
      accessorySocket: 'back',
      accessoryColor: '#ffd866',
      sizeScale: 0.87,
      gait: 0.98,
    }),
  },
  {
    id: 'bibi',
    name: 'Bibi',
    title: 'minds Fuzzy Friends',
    personality: 'Sleepy until a customer arrives, then the most awake cat alive.',
    venue: 'petshop',
    walkSpeed: 1.55,
    schedule: COUNTER_DAY,
    appearance: authored(7, 'Bibi', 'shopkeep', {
      species: 'cat',
      fur: '#c6b6f0', // Lilac
      accent: '#ded4f7',
      blush: '#f7b2c1',
      accessory: 'apron',
      accessorySocket: 'front',
      accessoryColor: '#a6e3cb',
      sizeScale: 0.89,
      gait: 1.05,
    }),
  },
];

/**
 * The cast is hand-written, so the invariants a generator would enforce have to
 * be enforced here instead — at module load, where a bad edit is a blank page in
 * dev rather than a townsperson who is quietly taller than Bubu in a baseline.
 */
function assertCast(): void {
  const ids = new Set<string>();
  const venues = new Set<VenueKind>();
  for (const resident of TOWN_CAST) {
    const { sizeScale, gait } = resident.appearance;
    if (ids.has(resident.id)) throw new Error(`TownCast: duplicate id "${resident.id}"`);
    ids.add(resident.id);
    if (venues.has(resident.venue)) {
      throw new Error(`TownCast: two residents claim the ${resident.venue}`);
    }
    venues.add(resident.venue);
    if (sizeScale < 0.85 || sizeScale > 0.95) {
      throw new Error(`TownCast: ${resident.name} sizeScale ${sizeScale} outside 0.85..0.95`);
    }
    if (gait < 0.86 || gait > 1.14) {
      throw new Error(`TownCast: ${resident.name} gait ${gait} outside 0.86..1.14`);
    }
    // A schedule with fewer than three marks is a resident who does the same
    // thing all day, which is the thing this file exists to stop.
    if (resident.schedule.length < 3) {
      throw new Error(`TownCast: ${resident.name} has no day shape`);
    }
  }
}

assertCast();

/**
 * Clear of the crowd's 0..89: `populate` seeds a brain stream and gait phase
 * from the id, and a shared id would sync a resident to the stranger who drew
 * the same number.
 */
const RESIDENT_ID_BASE = 1000;

/**
 * Materialise the cast as director-ready specs.
 *
 * This is the half `World.populateInhabitants` owns and hands over: a venue
 * KIND becomes a world point here, because only the built city knows which
 * plots exist on this seed. A resident whose venue never got built gets no
 * `seat`, and the director parks her on the sidewalk graph instead of throwing
 * the whole world away (see the `TownResident.venue` doc above).
 */
export function residentNpcSpecs(venues: Pick<VenueRegistry, 'nearest'> | null): NpcSpec[] {
  return TOWN_CAST.map((resident, index) => {
    const venue = venues?.nearest(0, 0, resident.venue) ?? null;
    let seat: NpcSpec['seat'];
    if (venue) {
      const work =
        venue.anchors.find((a) => a.kind === 'counter') ??
        venue.anchors.find((a) => a.kind === 'desk') ??
        venue.anchors.find((a) => a.kind === 'easel');
      const social =
        venue.anchors.find((a) => a.kind === 'bench') ?? venue.anchors.find((a) => a.kind === 'queue');
      seat = {
        door: { x: venue.doorApron.x, z: venue.doorApron.z },
        face: venue.doorApron.yaw,
        ...(work ? { work: { x: work.x, z: work.z } } : {}),
        ...(social ? { social: { x: social.x, z: social.z } } : {}),
      };
    }
    return {
      id: RESIDENT_ID_BASE + index,
      appearance: resident.appearance,
      walkSpeed: resident.walkSpeed,
      schedule: resident.schedule,
      homeNode: -1,
      workNode: -1,
      radius: NPC_BASE_RADIUS * resident.appearance.sizeScale,
      height: NPC_BASE_HEIGHT * resident.appearance.sizeScale,
      resident: { name: resident.name, title: resident.title, venue: resident.venue },
      ...(seat ? { seat } : {}),
    };
  });
}
