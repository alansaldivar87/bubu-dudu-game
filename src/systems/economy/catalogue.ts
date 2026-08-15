/**
 * The costume catalogue — PURE DATA.
 *
 * No THREE import, no side effects, no classes: this file is a table, the way
 * [VenueCatalogue.ts](../../world/VenueCatalogue.ts) is a table. One shared
 * builder ([CostumeBuilder.ts](../../characters/CostumeBuilder.ts)) turns every
 * row into geometry, which is the rule that keeps costumes out of the
 * bespoke-mesh-per-item hole `VehicleCatalog.ts` lives in.
 *
 * Normative spec: [WARDROBE.md](../../../docs/WARDROBE.md) §2 and §3.
 *
 * Units: rig-local, where the character's **head width is exactly 1.0**. That is
 * the same unit `ChibiSpec` is written in, so Dudu's `group.scale = 1.09` scales
 * every costume for free and no per-character table exists anywhere.
 */
import type { PaletteName } from '../../world/interior/primitives';

export type CostumeSocket = 'head' | 'face' | 'neck' | 'front' | 'back' | 'hand' | 'feet';

/** Display order for the rack — top of the character downward. */
export const SOCKET_ORDER: readonly CostumeSocket[] = [
  'head',
  'face',
  'neck',
  'front',
  'back',
  'hand',
  'feet',
];

/**
 * The nine shape verbs. Every piece is 2–4 of these and nothing else; a piece
 * that needs a tenth verb is a spec change, not a one-off mesh.
 */
export type PartKind =
  | 'dome'
  | 'disc'
  | 'cone'
  | 'band'
  | 'ring'
  | 'box'
  | 'sheet'
  | 'blob'
  | 'star';

/** Colour is a swatch slot, never a hex — so a piece recolours without new data. */
export type SwatchSlot = 'main' | 'trim' | 'line';
export type Colourway = readonly [main: PaletteName, trim: PaletteName];
export type Vec3 = readonly [number, number, number];
export type GrantSource = `job:${string}`;

export interface CostumePart {
  readonly kind: PartKind;
  readonly color: SwatchSlot;
  /** Radius / half-width, rig-local units (head width = 1.0). */
  readonly r: number;
  /** Height / length / thickness. 0 where the kind does not use it. */
  readonly h: number;
  /** Second radius: cone top, ring tube, box half-depth, star inner ratio, sheet bend. */
  readonly r2?: number;
  readonly at?: Vec3;
  /** Euler in DEGREES — a spec a human can read and edit. */
  readonly rot?: Vec3;
  /** Also emit a copy mirrored across x. */
  readonly mirror?: boolean;
  /** Default true when r >= 0.05 (specks need no outline hull). */
  readonly outline?: boolean;
}

export type Unlock =
  | { readonly kind: 'free' }
  | { readonly kind: 'buy' }
  | { readonly kind: 'granted'; readonly by: GrantSource }
  | { readonly kind: 'sticker'; readonly by: string };

export type CostumeSetId =
  | 'sunny-day'
  | 'unicorn'
  | 'fiesta'
  | 'duty'
  | 'explorer'
  | 'splash'
  | 'cosy';

export interface CostumePiece {
  readonly id: string;
  /** Two words max — read aloud in one breath by a nine-year-old. Never player-authored. */
  readonly name: string;
  /** The icon-first label. The pre-reader navigates by this, not by `name`. */
  readonly icon: string;
  readonly socket: CostumeSocket;
  readonly set: CostumeSetId;
  readonly unlock: Unlock;
  /** Petals. 0 for free/granted. For `sticker`, the fallback price (§5). */
  readonly price: number;
  /** Always >= 4. All of them unlock together with the piece — recolours are free. */
  readonly colourways: readonly Colourway[];
  readonly parts: readonly CostumePart[];
  /** Sockets auto-cleared while this is worn. Used by exactly two pieces. */
  readonly blocks?: readonly CostumeSocket[];
}

export type ColourwayBookId = 'CANDY' | 'NATURE' | 'SUNSET' | 'COSY' | 'SPARKLE' | 'DUTY';

/**
 * Shared colourway books. Every colour is a `PaletteName` already in use by the
 * world, so the catalogue cannot invent a colour or clash with a district.
 * Index 0 is canonical (for a job uniform, the duty colour you are granted).
 */
export const COLOURWAYS: Readonly<Record<ColourwayBookId, readonly Colourway[]>> = {
  CANDY: [
    ['warmBlush', 'cloudCream'],
    ['mint', 'cloudCream'],
    ['butter', 'strawberry'],
    ['lilac', 'cloudCream'],
    ['sky', 'cloudCream'],
  ],
  NATURE: [
    ['meadowGold', 'cocoaSoil'],
    ['cuteGrass', 'cloudCream'],
    ['warmSand', 'toffee'],
    ['deepLeaf', 'butter'],
  ],
  SUNSET: [
    ['peach', 'berry'],
    ['strawberry', 'butter'],
    ['butter', 'peach'],
    ['berry', 'cloudCream'],
  ],
  COSY: [
    ['biscuitTan', 'cloudCream'],
    ['toffee', 'warmSand'],
    ['sageStone', 'cloudCream'],
    ['warmSand', 'berry'],
  ],
  SPARKLE: [
    ['cloudCream', 'butter'],
    ['lilac', 'cloudCream'],
    ['mint', 'butter'],
    ['warmBlush', 'butter'],
    ['sky', 'cloudCream'],
  ],
  DUTY: [
    ['strawberry', 'cloudCream'],
    ['mint', 'cloudCream'],
    ['zenith', 'butter'],
    ['warmSand', 'toffee'],
  ],
};

export interface CostumeSet {
  readonly id: CostumeSetId;
  readonly name: string;
  readonly icon: string;
}

export const COSTUME_SETS: readonly CostumeSet[] = [
  { id: 'sunny-day', name: 'Sunny Day', icon: '🌤️' },
  { id: 'unicorn', name: 'Unicorn Dream', icon: '🦄' },
  { id: 'fiesta', name: 'Fiesta Verde', icon: '🌮' },
  { id: 'duty', name: 'On Duty', icon: '⛑️' },
  { id: 'explorer', name: 'Explorer', icon: '🔍' },
  { id: 'splash', name: 'Splash', icon: '🌊' },
  { id: 'cosy', name: 'Cosy', icon: '🧸' },
];

// r/h/r2 in rig-local units (head width = 1.0). at = offset, rot = Euler degrees.
const p = (
  kind: PartKind,
  color: SwatchSlot,
  r: number,
  h = 0,
  o: Partial<Omit<CostumePart, 'kind' | 'color' | 'r' | 'h'>> = {},
): CostumePart => ({ kind, color, r, h, ...o });

const free = (): Unlock => ({ kind: 'free' });
const buy = (price: number): [Unlock, number] => [{ kind: 'buy' }, price];
const granted = (by: GrantSource): [Unlock, number] => [{ kind: 'granted', by }, 0];
/** `price` is the fallback used until a Sticker provider is registered (§5). */
const sticker = (by: string, price: number): [Unlock, number] => [{ kind: 'sticker', by }, price];

const piece = (
  id: string,
  name: string,
  icon: string,
  socket: CostumeSocket,
  set: CostumeSetId,
  unlock: Unlock | [Unlock, number],
  book: ColourwayBookId,
  parts: readonly CostumePart[],
  o: { readonly blocks?: readonly CostumeSocket[] } = {},
): CostumePiece => {
  const [u, price] = Array.isArray(unlock) ? unlock : [unlock, 0];
  return { id, name, icon, socket, set, unlock: u, price, colourways: COLOURWAYS[book], parts, ...o };
};

export const COSTUMES: readonly CostumePiece[] = [
  // --- Sunny Day (free starter, owned at first launch) ----------------------
  piece('sun-hat', 'Sun Hat', '👒', 'head', 'sunny-day', free(), 'NATURE', [
    p('disc', 'main', 0.66, 0.045, { at: [0, 0.02, 0] }),
    p('dome', 'main', 0.42, 0.3, { at: [0, 0.03, 0] }),
    p('band', 'trim', 0.43, 0.07, { at: [0, 0.07, 0] }),
  ]),
  piece('petal-scarf', 'Petal Scarf', '🧣', 'neck', 'sunny-day', free(), 'CANDY', [
    p('band', 'main', 0.4, 0.14, { at: [0, 0, 0.02], rot: [8, 0, 0] }),
    p('sheet', 'main', 0.14, 0.34, { at: [-0.1, -0.16, -0.06], rot: [12, 0, -10] }),
    p('blob', 'trim', 0.05, 0, { at: [-0.1, -0.34, -0.08] }),
  ]),
  piece('little-backpack', 'Little Backpack', '🎒', 'back', 'sunny-day', free(), 'CANDY', [
    p('box', 'main', 0.22, 0.26, { r2: 0.12, at: [0, 0.02, 0.06] }),
    p('box', 'trim', 0.21, 0.07, { r2: 0.02, at: [0, 0.15, 0.05] }),
    p('blob', 'trim', 0.05, 0, { at: [0, -0.02, 0.19] }),
    p('sheet', 'trim', 0.05, 0.3, { at: [0.16, 0.02, -0.04], rot: [10, 0, 0], mirror: true }),
  ]),
  piece('jelly-boots', 'Jelly Boots', '👢', 'feet', 'sunny-day', free(), 'CANDY', [
    p('dome', 'main', 0.12, 0.14, { at: [0, 0.02, 0] }),
    p('disc', 'trim', 0.13, 0.03, { at: [0, -0.04, 0] }),
    p('band', 'trim', 0.115, 0.04, { at: [0, 0.1, 0] }),
  ]),

  // --- Unicorn Dream --------------------------------------------------------
  piece('rainbow-horn', 'Rainbow Horn', '🦄', 'head', 'unicorn', buy(24), 'SPARKLE', [
    p('cone', 'main', 0.1, 0.34, { at: [0, 0.02, -0.1], rot: [-14, 0, 0] }),
    p('band', 'trim', 0.085, 0.035, { at: [0, 0.1, -0.125], rot: [-14, 0, 0] }),
    p('band', 'trim', 0.065, 0.035, { at: [0, 0.19, -0.145], rot: [-14, 0, 0] }),
    p('blob', 'trim', 0.035, 0, { at: [0, 0.36, -0.17] }),
  ]),
  piece('cloud-wings', 'Cloud Wings', '☁️', 'back', 'unicorn', buy(60), 'SPARKLE', [
    // Half-width 0.17 at x=0.25, not 0.24 at 0.16: the mirrored pair used to
    // overlap through x=0 and merge into one plank across her whole back. They
    // have to clear the spine to read as two wings.
    p('sheet', 'main', 0.17, 0.3, { at: [0.25, 0.12, 0.1], rot: [0, 0, -24], mirror: true }),
    p('blob', 'main', 0.09, 0, { at: [0.3, 0.26, 0.12], mirror: true }),
    p('blob', 'trim', 0.06, 0, { at: [0.12, 0.02, 0.1], mirror: true }),
  ]),
  piece('star-wand', 'Star Wand', '✨', 'hand', 'unicorn', buy(12), 'SPARKLE', [
    p('band', 'main', 0.022, 0.34, { at: [0, 0.14, 0] }),
    p('star', 'trim', 0.12, 0.035, { at: [0, 0.36, 0] }),
  ]),
  piece(
    'star-cape',
    'Star Cape',
    '🌟',
    'back',
    'unicorn',
    sticker('heart-star:unicornland', 60),
    'SPARKLE',
    [
      p('sheet', 'main', 0.34, 0.62, { at: [0, 0.1, 0.06], rot: [6, 0, 0] }),
      p('band', 'trim', 0.3, 0.06, { at: [0, 0.34, 0.02] }),
      p('star', 'trim', 0.09, 0.02, { at: [0.14, 0.0, 0.12], mirror: true }),
    ],
  ),
  piece('sparkle-boots', 'Sparkle Boots', '👟', 'feet', 'unicorn', buy(12), 'SPARKLE', [
    p('dome', 'main', 0.12, 0.16, { at: [0, 0.02, 0] }),
    p('disc', 'trim', 0.13, 0.03, { at: [0, -0.04, 0] }),
    p('star', 'trim', 0.055, 0.02, { at: [0, 0.06, -0.11], rot: [90, 0, 0] }),
  ]),

  // --- Fiesta Verde ---------------------------------------------------------
  piece('chef-hat', 'Chef Hat', '🧑‍🍳', 'head', 'fiesta', buy(24), 'CANDY', [
    p('band', 'trim', 0.44, 0.1, { at: [0, 0.02, 0] }),
    p('dome', 'main', 0.46, 0.4, { at: [0, 0.12, 0] }),
    p('blob', 'main', 0.14, 0, { at: [0.22, 0.4, 0], mirror: true }),
  ]),
  piece('cooks-apron', 'Cook Apron', '🥘', 'front', 'fiesta', granted('job:cocinera'), 'DUTY', [
    p('sheet', 'main', 0.3, 0.44, { at: [0, -0.06, -0.02] }),
    p('band', 'trim', 0.3, 0.05, { at: [0, 0.16, -0.02] }),
    p('band', 'trim', 0.03, 0.3, { at: [0.14, 0.28, -0.02], rot: [0, 0, 10], mirror: true }),
    p('box', 'trim', 0.1, 0.1, { r2: 0.02, at: [0, -0.12, -0.05] }),
  ]),
  piece('flower-crown', 'Flower Crown', '🌺', 'head', 'fiesta', buy(12), 'CANDY', [
    p('band', 'main', 0.47, 0.05, { at: [0, -0.02, 0] }),
    p('blob', 'trim', 0.07, 0, { at: [0, 0.0, -0.46] }),
    p('blob', 'trim', 0.06, 0, { at: [0.33, 0.0, -0.33], mirror: true }),
    p('blob', 'trim', 0.06, 0, { at: [0.46, 0.0, 0.0], mirror: true }),
  ]),
  piece('fiesta-sash', 'Party Ribbon', '🎀', 'front', 'fiesta', buy(12), 'SUNSET', [
    p('sheet', 'main', 0.1, 0.52, { at: [0, 0.0, -0.04], rot: [0, 0, 32] }),
    p('blob', 'trim', 0.06, 0, { at: [-0.14, -0.18, -0.06] }),
    p('blob', 'trim', 0.04, 0, { at: [0.16, 0.2, -0.06] }),
  ]),

  // --- Duty (granted by jobs, never sold) -----------------------------------
  piece(
    'fire-helmet',
    'Fire Helmet',
    '⛑️',
    'head',
    'duty',
    granted('job:firefighter'),
    'DUTY',
    [
      p('dome', 'main', 0.46, 0.32, { at: [0, 0.02, 0] }),
      p('disc', 'main', 0.6, 0.05, { at: [0, 0.0, 0.1], rot: [-8, 0, 0] }),
      p('box', 'trim', 0.16, 0.18, { r2: 0.02, at: [0, 0.16, -0.42], rot: [16, 0, 0] }),
    ],
    { blocks: ['face'] },
  ),
  piece('rescue-coat', 'Rescue Coat', '🧥', 'front', 'duty', granted('job:firefighter'), 'DUTY', [
    p('sheet', 'main', 0.34, 0.46, { at: [0, -0.02, -0.02] }),
    p('band', 'trim', 0.34, 0.06, { at: [0, 0.1, -0.02] }),
    p('band', 'trim', 0.34, 0.06, { at: [0, -0.1, -0.02] }),
  ]),
  piece('nurse-cap', 'Nurse Cap', '🩹', 'head', 'duty', granted('job:nurse'), 'DUTY', [
    p('disc', 'main', 0.34, 0.05, { at: [0, 0.02, -0.06], rot: [-10, 0, 0] }),
    p('box', 'trim', 0.08, 0.02, { r2: 0.03, at: [0, 0.05, -0.28] }),
    p('box', 'trim', 0.03, 0.02, { r2: 0.08, at: [0, 0.05, -0.28] }),
  ]),
  piece('duty-satchel', 'Post Bag', '📮', 'back', 'duty', granted('job:postie'), 'DUTY', [
    p('box', 'main', 0.24, 0.2, { r2: 0.1, at: [0, 0.0, 0.08] }),
    p('sheet', 'trim', 0.06, 0.34, { at: [0.18, 0.06, 0.0], rot: [12, 0, 0], mirror: true }),
    p('disc', 'trim', 0.06, 0.03, { at: [0, -0.04, 0.19], rot: [90, 0, 0] }),
  ]),

  // --- Curio Explorer -------------------------------------------------------
  piece(
    'explorer-hat',
    'Explorer Hat',
    '🎩',
    'head',
    'explorer',
    sticker('sticker:curio-first', 24),
    'NATURE',
    [
      p('disc', 'main', 0.72, 0.05, { at: [0, 0.0, 0], rot: [0, 0, 4] }),
      p('dome', 'main', 0.4, 0.22, { at: [0, 0.02, 0] }),
      p('band', 'trim', 0.41, 0.08, { at: [0, 0.05, 0] }),
    ],
  ),
  piece('round-specs', 'Round Glasses', '👓', 'face', 'explorer', buy(12), 'COSY', [
    p('ring', 'main', 0.11, 0, { r2: 0.018, at: [0.16, 0, -0.02], mirror: true }),
    p('band', 'main', 0.012, 0.12, { at: [0, 0, -0.02], rot: [0, 0, 90] }),
    p('band', 'main', 0.012, 0.22, { at: [0.26, 0.01, 0.1], rot: [90, 0, 0], mirror: true }),
  ]),
  piece('bug-net', 'Bug Net', '🐛', 'hand', 'explorer', buy(12), 'NATURE', [
    p('band', 'main', 0.02, 0.4, { at: [0, 0.16, 0] }),
    p('ring', 'trim', 0.14, 0, { r2: 0.02, at: [0, 0.4, 0], rot: [90, 0, 0] }),
    p('dome', 'trim', 0.13, 0.14, { at: [0, 0.46, 0], rot: [180, 0, 0] }),
  ]),
  piece(
    'camera',
    'Camera',
    '📷',
    'hand',
    'explorer',
    sticker('sticker:blossom-first', 24),
    'COSY',
    [
      p('box', 'main', 0.13, 0.1, { r2: 0.07, at: [0, 0.06, 0] }),
      p('ring', 'trim', 0.06, 0, { r2: 0.02, at: [0, 0.06, -0.08], rot: [90, 0, 0] }),
      p('blob', 'trim', 0.03, 0, { at: [0.07, 0.12, 0] }),
    ],
  ),

  // --- Splash ---------------------------------------------------------------
  piece('duck-float', 'Duck Float', '🦆', 'front', 'splash', buy(24), 'SUNSET', [
    p('ring', 'main', 0.42, 0, { r2: 0.13, at: [0, -0.02, 0.02], rot: [90, 0, 0] }),
    p('blob', 'trim', 0.13, 0, { at: [0, 0.06, -0.42] }),
    p('cone', 'trim', 0.05, 0.09, { at: [0, 0.04, -0.54], rot: [-90, 0, 0] }),
  ]),
  piece('snorkel-mask', 'Snorkel Mask', '🤿', 'face', 'splash', buy(12), 'SUNSET', [
    p('ring', 'main', 0.22, 0, { r2: 0.035, at: [0, 0.02, -0.02] }),
    p('disc', 'trim', 0.2, 0.015, { at: [0, 0.02, 0.0], rot: [90, 0, 0] }),
    p('band', 'main', 0.025, 0.26, { at: [0.2, 0.16, 0.02], rot: [0, 0, -14] }),
  ]),
  piece('sailor-collar', 'Sailor Collar', '⚓', 'neck', 'splash', buy(12), 'COSY', [
    p('sheet', 'main', 0.3, 0.26, { at: [0, 0.02, 0.1], rot: [-16, 0, 0] }),
    p('band', 'trim', 0.3, 0.04, { at: [0, 0.06, 0.06] }),
    p('blob', 'trim', 0.05, 0, { at: [0, -0.06, -0.06] }),
  ]),
  piece('beach-sandals', 'Beach Sandals', '🩴', 'feet', 'splash', buy(12), 'SUNSET', [
    p('disc', 'main', 0.13, 0.035, { at: [0, -0.04, 0] }),
    p('band', 'trim', 0.02, 0.16, { at: [0, 0.02, 0], rot: [0, 0, 60] }),
  ]),

  // --- Cosy -----------------------------------------------------------------
  piece('bunny-band', 'Bunny Ear Band', '🐰', 'head', 'cosy', buy(12), 'CANDY', [
    p('band', 'main', 0.46, 0.05, { at: [0, -0.02, 0] }),
    p('dome', 'trim', 0.1, 0.3, { at: [0.2, 0.02, 0], rot: [0, 0, 14], mirror: true }),
  ]),
  piece(
    'bear-hood',
    'Bear Ear Hood',
    '🐻',
    'head',
    'cosy',
    buy(24),
    'COSY',
    [
      p('dome', 'main', 0.52, 0.4, { at: [0, -0.04, 0] }),
      p('blob', 'main', 0.14, 0, { at: [0.3, 0.24, 0], mirror: true }),
      p('blob', 'trim', 0.08, 0, { at: [0.3, 0.26, -0.06], mirror: true }),
      p('band', 'trim', 0.4, 0.06, { at: [0, -0.16, 0] }),
    ],
    { blocks: ['face'] },
  ),
  piece('picnic-basket', 'Picnic Basket', '🧺', 'hand', 'cosy', buy(24), 'NATURE', [
    p('box', 'main', 0.14, 0.12, { r2: 0.1, at: [0, 0.06, 0] }),
    p('ring', 'trim', 0.1, 0, { r2: 0.018, at: [0, 0.16, 0], rot: [0, 90, 0] }),
    p('sheet', 'trim', 0.11, 0.1, { at: [0, 0.13, 0], rot: [90, 0, 0] }),
  ]),
  piece('bumble-wings', 'Bee Wings', '🐝', 'back', 'cosy', buy(60), 'SUNSET', [
    p('sheet', 'main', 0.18, 0.24, { at: [0.14, 0.14, 0.08], rot: [0, 0, -30], mirror: true }),
    p('sheet', 'main', 0.14, 0.18, { at: [0.2, 0.02, 0.08], rot: [0, 0, -52], mirror: true }),
  ]),
];

/** Lookup by id. Built once; the catalogue is frozen data. */
export const COSTUMES_BY_ID: ReadonlyMap<string, CostumePiece> = new Map(
  COSTUMES.map((c) => [c.id, c]),
);
