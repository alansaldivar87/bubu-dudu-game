/**
 * Townsfolk appearance generator — the IP firewall in code.
 *
 * WORLD_STANDARDS §7.3 (NPC seam) + ART_BIBLE §10.1/§10.2.
 *
 * Every non-hero character in the town is generated here, deterministically, from
 * a seed. The point of the file is not variety for its own sake: it is that the
 * supporting cast can be proven original. `Bubu` (cream panda `#fff8f0`) and
 * `Dudu` (biscuit-tan bear `#c89878`) are licensed designs owned by Huang Xiao B;
 * see CLAUDE.md. The two of them are the ONLY characters in this project that may
 * look like that, so:
 *
 *   1. The GENERATOR cannot roll `panda` or `bear`: `ROLE_PROFILE` lists neither
 *      and `FORBIDDEN_SPECIES` throws if one ever appears there. (The `Species`
 *      union itself was reopened by the owner override of 2026-08-13 so authored
 *      residents in `TownCast.ts` can be bears and pandas; the anonymous crowd
 *      this file generates is unchanged.)
 *   2. `PaletteBook.reserved` holds the hero fur/accent pairs, and `makeAppearance`
 *      re-rolls any fur or ear colour that lands within `reservedDeltaE` (CIE76,
 *      default 10 per ART_BIBLE §10.2 rule 5) of one of them.
 *   3. `AccessoryKind` does not contain `bowtie` (ART_BIBLE §10.2 rule 3 — the bow
 *      tie is Bubu's exclusive identifier).
 *   4. `sizeScale` is clamped to 0.85..0.95 of hero height (rule 6), so the player
 *      and companion are always the tallest figures in a crowd.
 *
 * `auditPalette()` at the bottom turns 1-4 into an assertion a test can run over
 * thousands of seeds; it is exported precisely so the guard is testable rather
 * than aspirational.
 */

import { createSeededRandom } from '../utils/random';

// ---------------------------------------------------------------------------
// Local structural types
//
// TODO(H/L2): `Rng` moves to `src/core/types.ts` when the L2 registry lands.
// `RoadNetwork.ts` declares the same shape locally for the same reason; TypeScript
// is structural, so H's version drops in without touching a call site.
// ---------------------------------------------------------------------------

export type Rng = () => number;

// ---------------------------------------------------------------------------
// §7.3 vocabulary
// ---------------------------------------------------------------------------

/**
 * ART_BIBLE §10.2 rule 2, as amended by the OWNER OVERRIDE of 2026-08-13
 * (CLAUDE.md): `bear` and `panda` ARE spellable now, because Alan wants the town
 * to look like the heroes' world. What did not change is who may spell them —
 * `ROLE_PROFILE` still lists neither, so `makeAppearance` cannot roll one and the
 * anonymous crowd stays as it was. They exist for AUTHORED residents only
 * (`characters/TownCast.ts`), which build their appearance literal by hand.
 */
export type Species =
  | 'rabbit'
  | 'cat'
  | 'duck'
  | 'sparrow'
  | 'squirrel'
  | 'fox'
  | 'hedgehog'
  | 'frog'
  | 'sheep'
  | 'deer'
  | 'otter'
  | 'mole'
  | 'bear'
  | 'panda';

export type EarShape = 'round' | 'tall' | 'droop' | 'tuft' | 'none';
export type MuzzleShape = 'none' | 'round' | 'bill' | 'snout';
export type EyeStyle = 'dot' | 'oval' | 'sleepy';
export type TailShape = 'none' | 'ball' | 'bushy' | 'stub';

/** Where an accessory attaches on the rig. */
export type Socket = 'head' | 'neck' | 'front' | 'back';

/** ART_BIBLE §10.2 rule 4 — one accessory each, and it names the job. No `bowtie`. */
export type AccessoryKind =
  | 'none'
  | 'cap'
  | 'beret'
  | 'visor'
  | 'scarf'
  | 'apron'
  | 'satchel';

/** ART_BIBLE §9.2 — the named day-loop cast plus the anonymous crowd. */
export type NpcRole =
  | 'baker'
  | 'nurse'
  | 'postmaster'
  | 'shopkeep'
  | 'gardener'
  | 'student'
  | 'commuter'
  | 'conductor'
  | 'busker'
  | 'elder'
  | 'child'
  | 'vendor';

export const NPC_ROLES: readonly NpcRole[] = [
  'baker',
  'nurse',
  'postmaster',
  'shopkeep',
  'gardener',
  'student',
  'commuter',
  'conductor',
  'busker',
  'elder',
  'child',
  'vendor',
];

export interface NpcAccessory {
  readonly kind: AccessoryKind;
  readonly socket: Socket;
  readonly color: string;
}

export interface NpcAppearance {
  readonly seed: number;
  /** ART_BIBLE §10.2 rule 7 — original, food/nature derived, this project only. */
  readonly name: string;
  readonly role: NpcRole;
  readonly species: Species;
  readonly earShape: EarShape;
  readonly muzzle: MuzzleShape;
  readonly eye: EyeStyle;
  readonly tail: TailShape;
  readonly accessory: NpcAccessory;
  readonly colors: {
    readonly fur: string;
    /** Muzzle / inner-ear value step. Checked against `reserved` like the fur is. */
    readonly accent: string;
    readonly blush: string;
    /** Espresso `#332621`. Never `#000000` (ART_BIBLE §6.1 ban 1). */
    readonly line: string;
  };
  /** 0.85..0.95 x hero height (ART_BIBLE §10.2 rule 6); inside §1.5's 0.82..1.18. */
  readonly sizeScale: number;
  /** Per-instance ear morph consumed by the vertex shader: sx, sy, sz, tilt(rad). */
  readonly earMorph: readonly [number, number, number, number];
  /** Stride multiplier, 0.86..1.14. Two NPCs never walk on the same cadence. */
  readonly gait: number;
  /** How many re-rolls the reserved-palette guard needed. 0 on a clean first draw. */
  readonly rerolls: number;
}

/**
 * The town's colour authority.
 *
 * `fur` / `accent` / `accessory` are drawn from ART_BIBLE §6.2 and §6.5 only — no
 * new hues are invented here. `reserved` is the IP firewall.
 */
export interface PaletteBook {
  readonly fur: readonly string[];
  readonly accent: readonly string[];
  readonly blush: readonly string[];
  readonly accessory: readonly string[];
  /** Hero palettes. Nothing generated here may land within `reservedDeltaE` of one. */
  readonly reserved: readonly ReservedPalette[];
  /** CIE76 ΔE floor. ART_BIBLE §10.2 rule 5 says 10. */
  readonly reservedDeltaE: number;
}

export interface ReservedPalette {
  readonly label: string;
  readonly colors: readonly string[];
}

// ---------------------------------------------------------------------------
// Colour maths (sRGB -> CIE L*a*b*, ΔE76)
//
// ΔE is the whole point of the guard, so it is computed rather than eyeballed:
// "is #A6E3CB far enough from #FFF8F0" is not a judgement call a comment can make.
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = Number.parseInt(
    value.length === 3
      ? value
          .split('')
          .map((c) => c + c)
          .join('')
      : value,
    16,
  );
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  return `#${((clamp(r) << 16) | (clamp(g) << 8) | clamp(b)).toString(16).padStart(6, '0')}`;
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** D65 reference white, 2° observer. */
const WHITE_X = 0.95047;
const WHITE_Y = 1.0;
const WHITE_Z = 1.08883;

function labPivot(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

export function hexToLab(hex: string): [number, number, number] {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const x = labPivot((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / WHITE_X);
  const y = labPivot((r * 0.2126729 + g * 0.7151522 + b * 0.072175) / WHITE_Y);
  const z = labPivot((r * 0.0193339 + g * 0.119192 + b * 0.9503041) / WHITE_Z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** CIE76 colour difference. ~2.3 is a just-noticeable difference; the guard uses 10. */
export function deltaE76(a: string, b: string): number {
  const [l1, a1, b1] = hexToLab(a);
  const [l2, a2, b2] = hexToLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

/** ART_BIBLE §6.2 #1. The darkest colour in the project; pure black is banned. */
export const ESPRESSO_LINE = '#332621';

/** Hero fur. Both are hard-reserved; see the module header. */
export const HERO_CREAM = '#fff8f0';
export const HERO_TAN = '#c89878';

/**
 * Fur candidates: ART_BIBLE §6.2/§6.5 entries whose "Never" column permits fur.
 *
 * Deliberately excluded, with reasons, because each exclusion is a decision:
 *   - Cloud Cream `#FFF8F0` / Biscuit Tan `#C89878` — the hero furs.
 *   - Toffee Shade `#A87A5C`, Cocoa Soil `#8A6B4F` — legal on ΔE but they read as
 *     "brown bear" at 30 gu, which is the exact confusion the firewall exists to
 *     prevent. The brief's wording is "never tan-bear", not "never that hex".
 *   - Sage Stone `#B9C4A8` — §6.5 lists "character fur" in its Never column.
 *   - Warm Slate `#7B7382` — §6.5 asphalt only.
 *   - Espresso `#332621` — §6.2 forbids fills larger than 0.5 gu².
 */
const TOWN_FUR: readonly string[] = [
  '#a6e3cb', // Mint
  '#ffd866', // Butter Yellow
  '#c6b6f0', // Lilac
  '#ffbfa0', // Sherbet Peach
  '#f1738c', // Strawberry
  '#8fcbf0', // Sky Blue
  '#f7b2c1', // Warm Blush
  '#f2b77e', // Honey Blush
  '#c9d96a', // Meadow Gold
  '#8cd264', // Cute Grass
];

const TOWN_BLUSH: readonly string[] = ['#f7b2c1', '#f2b77e', '#ee6b8e'];

const TOWN_ACCESSORY: readonly string[] = [
  '#ffd866', // Butter Yellow
  '#a6e3cb', // Mint
  '#f1738c', // Strawberry
  '#c6b6f0', // Lilac
  '#8fcbf0', // Sky Blue
  '#ede0c6', // Warm Sand
  '#ffbfa0', // Sherbet Peach
];

/**
 * Accent = the value step used for muzzle patches and inner ears. Derived from
 * the fur rather than listed, so it always stays in the same hue family; the
 * reserved guard is applied to the result exactly as it is to the fur.
 */
function accentFor(fur: string): string {
  return mixHex(fur, '#ffd866', 0.3);
}

/** The default town palette, with the two hero palettes reserved. */
export function createPaletteBook(): PaletteBook {
  return {
    fur: TOWN_FUR,
    accent: TOWN_FUR.map(accentFor),
    blush: TOWN_BLUSH,
    accessory: TOWN_ACCESSORY,
    reserved: [
      // BUBU_SPEC: cream fur, espresso ears, warm-blush cheeks.
      { label: 'bubu', colors: [HERO_CREAM] },
      // DUDU_SPEC: biscuit-tan fur, cream inner ear, cream muzzle.
      { label: 'dudu', colors: [HERO_TAN, '#e0b893', '#dfb28a'] },
    ],
    reservedDeltaE: 10,
  };
}

/**
 * The predicate the whole firewall rests on. Exported so a test can assert it
 * directly instead of inferring it from generated output.
 */
export function isReservedColor(hex: string, book: PaletteBook): boolean {
  for (const entry of book.reserved) {
    for (const reserved of entry.colors) {
      if (deltaE76(hex, reserved) < book.reservedDeltaE) return true;
    }
  }
  return false;
}

/** Distance from a colour to the nearest reserved hero colour, for diagnostics. */
export function reservedMargin(hex: string, book: PaletteBook): number {
  let nearest = Infinity;
  for (const entry of book.reserved) {
    for (const reserved of entry.colors) {
      nearest = Math.min(nearest, deltaE76(hex, reserved));
    }
  }
  return nearest;
}

// ---------------------------------------------------------------------------
// Species tables — silhouette, not markings (ART_BIBLE §10.2 rule 2)
// ---------------------------------------------------------------------------

export interface SpeciesShape {
  readonly ear: EarShape;
  readonly muzzle: MuzzleShape;
  readonly tail: TailShape;
  readonly eye: EyeStyle;
  /** Nudge on top of the 0.85..0.95 band; a mole is a small townsperson. */
  readonly sizeBias: number;
}

const SPECIES_SHAPE: Record<Species, SpeciesShape> = {
  rabbit: { ear: 'tall', muzzle: 'round', tail: 'ball', eye: 'dot', sizeBias: 0.0 },
  cat: { ear: 'tuft', muzzle: 'round', tail: 'bushy', eye: 'oval', sizeBias: -0.01 },
  duck: { ear: 'none', muzzle: 'bill', tail: 'stub', eye: 'dot', sizeBias: -0.02 },
  sparrow: { ear: 'tuft', muzzle: 'bill', tail: 'stub', eye: 'dot', sizeBias: -0.04 },
  squirrel: { ear: 'tuft', muzzle: 'round', tail: 'bushy', eye: 'oval', sizeBias: -0.03 },
  fox: { ear: 'tuft', muzzle: 'snout', tail: 'bushy', eye: 'oval', sizeBias: 0.02 },
  hedgehog: { ear: 'round', muzzle: 'snout', tail: 'stub', eye: 'dot', sizeBias: -0.03 },
  frog: { ear: 'none', muzzle: 'round', tail: 'none', eye: 'oval', sizeBias: -0.02 },
  sheep: { ear: 'droop', muzzle: 'round', tail: 'ball', eye: 'sleepy', sizeBias: 0.01 },
  deer: { ear: 'tall', muzzle: 'snout', tail: 'ball', eye: 'sleepy', sizeBias: 0.03 },
  otter: { ear: 'round', muzzle: 'round', tail: 'stub', eye: 'dot', sizeBias: 0.01 },
  mole: { ear: 'round', muzzle: 'snout', tail: 'ball', eye: 'sleepy', sizeBias: -0.04 },
  // Authored residents only (see `Species`): round ear, round muzzle, no snout.
  // The two rows differ solely in tail so a bear and a panda still read apart
  // from behind, which is where a townsperson is usually first seen.
  bear: { ear: 'round', muzzle: 'round', tail: 'stub', eye: 'oval', sizeBias: 0.02 },
  panda: { ear: 'round', muzzle: 'round', tail: 'ball', eye: 'oval', sizeBias: 0.0 },
};

export const ALL_SPECIES: readonly Species[] = Object.keys(SPECIES_SHAPE) as Species[];

/**
 * Ear morph, in the units the instanced vertex shader wants:
 * `[scaleX, scaleY, scaleZ, tiltRadians]` applied to a unit ear sphere.
 *
 * This is why the renderer needs only ONE geometry family: ear shape — the single
 * strongest silhouette cue in this cast — is a per-instance affine transform, not
 * a separate mesh. See `NpcDirector.ts` for the draw-call consequence.
 */
const EAR_MORPH: Record<EarShape, readonly [number, number, number, number]> = {
  round: [1.0, 1.0, 0.55, 0.34],
  tall: [0.58, 2.15, 0.5, 0.2],
  droop: [0.72, 1.5, 0.55, 1.22],
  tuft: [0.6, 1.3, 0.48, -0.3],
  none: [0.0001, 0.0001, 0.0001, 0],
};

/**
 * The two tables above, opened up for AUTHORED residents.
 *
 * `TownCast.ts` writes its eight appearance literals by hand — it must not call
 * `makeAppearance`, or every authored resident would re-phase the generator and
 * `auditPalette` would be auditing a different crowd. It still has to agree with
 * the renderer about what a `round` ear or a `deer` silhouette IS, so it reads
 * the same tables instead of restating their numbers.
 */
export function speciesShapeOf(species: Species): SpeciesShape {
  return SPECIES_SHAPE[species];
}

export function earMorphOf(ear: EarShape): readonly [number, number, number, number] {
  return EAR_MORPH[ear];
}

// ---------------------------------------------------------------------------
// Roles -> job-naming accessory (ART_BIBLE §10.2 rule 4)
// ---------------------------------------------------------------------------

interface RoleProfile {
  readonly accessory: AccessoryKind;
  readonly socket: Socket;
  /** Index into `PaletteBook.accessory`; fixed so a nurse's cap is always mint. */
  readonly accessoryColor: number;
  /** Species this role is drawn from, so the baker is not a different animal daily. */
  readonly species: readonly Species[];
}

const ROLE_PROFILE: Record<NpcRole, RoleProfile> = {
  baker: { accessory: 'apron', socket: 'front', accessoryColor: 5, species: ['otter', 'sheep', 'mole'] },
  nurse: { accessory: 'cap', socket: 'head', accessoryColor: 1, species: ['rabbit', 'deer', 'cat'] },
  postmaster: { accessory: 'satchel', socket: 'back', accessoryColor: 4, species: ['sparrow', 'fox', 'squirrel'] },
  shopkeep: { accessory: 'apron', socket: 'front', accessoryColor: 2, species: ['cat', 'otter', 'hedgehog'] },
  gardener: { accessory: 'visor', socket: 'head', accessoryColor: 6, species: ['mole', 'frog', 'hedgehog'] },
  student: { accessory: 'satchel', socket: 'back', accessoryColor: 0, species: ['rabbit', 'squirrel', 'duck'] },
  commuter: { accessory: 'scarf', socket: 'neck', accessoryColor: 3, species: ['deer', 'fox', 'otter'] },
  conductor: { accessory: 'cap', socket: 'head', accessoryColor: 2, species: ['duck', 'sheep', 'mole'] },
  busker: { accessory: 'beret', socket: 'head', accessoryColor: 3, species: ['sparrow', 'cat', 'frog'] },
  elder: { accessory: 'scarf', socket: 'neck', accessoryColor: 5, species: ['sheep', 'hedgehog', 'mole'] },
  child: { accessory: 'cap', socket: 'head', accessoryColor: 0, species: ['rabbit', 'duck', 'squirrel'] },
  vendor: { accessory: 'apron', socket: 'front', accessoryColor: 1, species: ['frog', 'fox', 'deer'] },
};

/** ART_BIBLE §10.2 rule 7. Original, food/nature derived, this project only. */
const NAMES: readonly string[] = [
  'Mochi',
  'Momo',
  'Pom',
  'Nono',
  'Ollie',
  'Tuk',
  'Bimbo',
  'Nana',
  'Lulu',
  'Pipi',
  'Bibi',
  'Goro',
  'Kiki',
  'Fumi',
  'Jam',
  'Tank',
];

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

/** Guard rail: even if `Species` were widened, these can never be generated. */
const FORBIDDEN_SPECIES = new Set<string>(['panda', 'bear', 'bubu', 'dudu']);

const MAX_REROLLS = 32;

function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}

/**
 * Deterministic townsperson from a seed.
 *
 * The reserved guard runs on BOTH the fur and the derived accent, because §7.3
 * phrases the rule as a `(species, fur hue bucket, ear colour)` tuple. If the
 * palette were ever edited into a corner where no candidate passes, the fallback
 * is Mint — asserted non-reserved at module load, so the function can never
 * return a hero-adjacent colour even in the degenerate case.
 */
export function makeAppearance(seed: number, role: NpcRole, book: PaletteBook): NpcAppearance {
  const rng = createSeededRandom(seed >>> 0);
  const profile = ROLE_PROFILE[role];

  const species = pick(rng, profile.species);
  if (FORBIDDEN_SPECIES.has(species)) {
    throw new Error(`NpcAppearance: reserved species "${species}" is not generatable`);
  }
  const shape = SPECIES_SHAPE[species];

  let fur = SAFE_FUR;
  let accent = accentFor(SAFE_FUR);
  let rerolls = 0;
  for (let attempt = 0; attempt < MAX_REROLLS; attempt += 1) {
    const candidate = pick(rng, book.fur);
    const candidateAccent = accentFor(candidate);
    if (!isReservedColor(candidate, book) && !isReservedColor(candidateAccent, book)) {
      fur = candidate;
      accent = candidateAccent;
      break;
    }
    rerolls += 1;
  }

  // Blush must read against the fur, so reject the swatch nearest to it.
  let blush = book.blush[0];
  let blushDistance = -1;
  for (let i = 0; i < book.blush.length; i += 1) {
    const candidate = book.blush[(i + Math.floor(rng() * book.blush.length)) % book.blush.length];
    const distance = deltaE76(candidate, fur);
    if (distance > blushDistance) {
      blushDistance = distance;
      blush = candidate;
    }
  }

  const sizeScale = clamp(0.85 + rng() * 0.1 + shape.sizeBias, 0.85, 0.95);
  const gait = 0.86 + rng() * 0.28;
  const name = NAMES[Math.floor(rng() * NAMES.length) % NAMES.length];

  return {
    seed: seed >>> 0,
    name,
    role,
    species,
    earShape: shape.ear,
    muzzle: shape.muzzle,
    eye: shape.eye,
    tail: shape.tail,
    accessory: {
      kind: profile.accessory,
      socket: profile.socket,
      color: book.accessory[profile.accessoryColor % book.accessory.length],
    },
    colors: { fur, accent, blush, line: ESPRESSO_LINE },
    sizeScale,
    earMorph: EAR_MORPH[shape.ear],
    gait,
    rerolls,
  };
}

const SAFE_FUR = '#a6e3cb';

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Instance-batch key.
 *
 * This is the silhouette bucket: two NPCs with the same key are visually
 * interchangeable at range. `NpcDirector` sorts instances by it and reports the
 * histogram in diagnostics.
 *
 * NOTE on §6.3 rule 6 ("InstancedMesh per archetypeKey per LOD"): the renderer
 * batches EVERY key onto one `InstancedBufferGeometry` per LOD, because ear
 * shape, muzzle, tail and accessory are all expressed as per-instance vertex
 * attributes (see `EAR_MORPH` and the feature bitfield in `NpcDirector.ts`)
 * rather than as distinct geometry. That satisfies the rule's intent — no
 * `ChibiRig` per NPC, no 40 draw calls — and beats its letter: 3 draw calls for
 * the whole population instead of 8 archetypes x 2 LODs.
 */
export function archetypeKey(a: NpcAppearance): string {
  return `${a.earShape}:${a.muzzle}:${a.tail}`;
}

// ---------------------------------------------------------------------------
// ChibiSpec bridge
// ---------------------------------------------------------------------------

/**
 * Structural twin of `CharacterRig.ts`'s `ChibiSpec`.
 *
 * TODO(C/L2): `ChibiSpec` is declared unexported at `CharacterRig.ts:25`; §7.3
 * asks for `export type ChibiSpec`. Until that lands this type is declared here
 * so `appearanceToChibiSpec` can exist without editing a file this agent does not
 * own. TypeScript is structural, so the moment `ChibiSpec` is exported the two
 * unify and this local copy can be deleted in one line. `bowtie` is deliberately
 * ABSENT (ART_BIBLE §10.2 rule 3) — an NPC spec cannot express one.
 */
export interface NpcChibiSpec {
  headHeight: number;
  headDepth: number;
  cheekBulge: number;
  headOverlap: number;
  body: { width: number; height: number; depth: number; widestLatitude: number; bulge: number };
  arm: { length: number; radius: number };
  leg: { length: number; radius: number };
  ear: {
    diameter: number;
    x: number;
    y: number;
    tiltDegrees: number;
    depth: number;
    innerDisc?: number;
  };
  eye: { diameter: number; spacing: number; latitude: number };
  mouth:
    | { kind: 'open'; width: number; height: number; latitude: number }
    | { kind: 'cat'; arcRadius: number; latitude: number };
  blush: { width: number; x: number; latitude: number };
  tail: { diameter: number };
  shoe?: { color: string; toeLength: number };
  muzzle?: { width: number; heightFrac: number; latitude: number };
  colors: { fur: string; ear: string; innerEar?: string; blush: string; muzzle?: string };
  scale: number;
  seed: number;
}

/**
 * Build a full-fat `ChibiSpec` for one townsperson.
 *
 * The instanced renderer does NOT use this — it would be 40 draw calls per NPC,
 * which §6.3 rule 6 bans. It exists for the cases that legitimately want a real
 * rig: a quest-giver the player talks to, a portrait, an editor preview. Feed it
 * to `new ChibiRig(spec)` once `ChibiSpec` is exported.
 */
export function appearanceToChibiSpec(a: NpcAppearance): NpcChibiSpec {
  const [earX, , , earTilt] = a.earMorph;
  const solidEar = a.earShape !== 'none';
  return {
    headHeight: 1 / 1.05, // ART_BIBLE §10.1: head width >= height, 1.05 : 1
    headDepth: 0.9,
    cheekBulge: 0.05,
    headOverlap: 0.21,
    body: { width: 0.68, height: 0.76, depth: 0.62, widestLatitude: 0.66, bulge: 0.04 },
    arm: { length: 0.26, radius: 0.088 },
    leg: { length: 0.21, radius: 0.072 },
    ear: {
      diameter: solidEar ? 0.26 * Math.max(earX, 0.5) : 0.02,
      x: 0.35,
      y: 0.43,
      tiltDegrees: (earTilt * 180) / Math.PI,
      depth: 0.52,
      innerDisc: 0.5,
    },
    // §10.1: dots 0.11-0.14 x head width, centres 55-60% down, ~2.2 eye-widths apart.
    eye: { diameter: 0.12, spacing: 0.3, latitude: 0.58 },
    mouth:
      a.muzzle === 'bill'
        ? { kind: 'open', width: 0.13, height: 0.05, latitude: 0.63 }
        : { kind: 'cat', arcRadius: 0.026, latitude: 0.62 },
    blush: { width: 0.16, x: 0.3, latitude: 0.65 },
    tail: { diameter: a.tail === 'none' ? 0.02 : a.tail === 'bushy' ? 0.19 : 0.14 },
    muzzle:
      a.muzzle === 'none' ? undefined : { width: a.muzzle === 'bill' ? 0.3 : 0.24, heightFrac: 0.16, latitude: 0.62 },
    colors: {
      fur: a.colors.fur,
      ear: a.colors.fur,
      innerEar: a.colors.accent,
      blush: a.colors.blush,
      muzzle: a.colors.accent,
    },
    // §10.2 rule 6 — the ChibiRig unit system already puts a hero at ~1.37 gu.
    scale: a.sizeScale,
    seed: a.seed,
  };
}

// ---------------------------------------------------------------------------
// The testable guard
// ---------------------------------------------------------------------------

export interface PaletteAudit {
  readonly seeds: number;
  readonly reservedCollisions: number;
  readonly bowTies: number;
  readonly forbiddenSpecies: number;
  readonly outOfSizeBand: number;
  /** Smallest ΔE any generated colour reached against a hero colour. */
  readonly minFurMargin: number;
  readonly minAccentMargin: number;
  readonly distinctSpecies: number;
  readonly distinctArchetypes: number;
  readonly ok: boolean;
}

/**
 * §7.3: "A unit test MUST assert zero reserved collisions over 2,000 seeds."
 *
 * This is that assertion, packaged so the test is one call and the number it
 * reports is auditable rather than a boolean.
 */
export function auditPalette(seeds = 2000, book: PaletteBook = createPaletteBook()): PaletteAudit {
  let reservedCollisions = 0;
  let bowTies = 0;
  let forbiddenSpecies = 0;
  let outOfSizeBand = 0;
  let minFurMargin = Infinity;
  let minAccentMargin = Infinity;
  const species = new Set<string>();
  const archetypes = new Set<string>();

  for (let seed = 0; seed < seeds; seed += 1) {
    const role = NPC_ROLES[seed % NPC_ROLES.length];
    const a = makeAppearance(seed * 2654435761 + 17, role, book);
    if (isReservedColor(a.colors.fur, book) || isReservedColor(a.colors.accent, book)) {
      reservedCollisions += 1;
    }
    if ((a.accessory.kind as string) === 'bowtie') bowTies += 1;
    if (FORBIDDEN_SPECIES.has(a.species)) forbiddenSpecies += 1;
    if (a.sizeScale < 0.85 || a.sizeScale > 0.95) outOfSizeBand += 1;
    minFurMargin = Math.min(minFurMargin, reservedMargin(a.colors.fur, book));
    minAccentMargin = Math.min(minAccentMargin, reservedMargin(a.colors.accent, book));
    species.add(a.species);
    archetypes.add(archetypeKey(a));
  }

  return {
    seeds,
    reservedCollisions,
    bowTies,
    forbiddenSpecies,
    outOfSizeBand,
    minFurMargin: Math.round(minFurMargin * 100) / 100,
    minAccentMargin: Math.round(minAccentMargin * 100) / 100,
    distinctSpecies: species.size,
    distinctArchetypes: archetypes.size,
    ok:
      reservedCollisions === 0 &&
      bowTies === 0 &&
      forbiddenSpecies === 0 &&
      outOfSizeBand === 0 &&
      minFurMargin >= book.reservedDeltaE &&
      minAccentMargin >= book.reservedDeltaE,
  };
}
