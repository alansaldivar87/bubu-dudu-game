# WARDROBE.md — Costumes, Petals and the dressing-up loop

**Status: design spec, implementation-ready.** Subordinate to [CLAUDE.md](../CLAUDE.md),
[WORLD_STANDARDS.md](WORLD_STANDARDS.md) and [GAME_DESIGN.md](GAME_DESIGN.md) §6 (economy),
§5 (Sticker Book), §12 (safety charter). Colours come from [ART_BIBLE.md](ART_BIBLE.md) §6
and nowhere else.

Author: `economy-shop-designer`. Lands through owner **H** (systems) + the rig seam owner
for `CharacterRig.ts`. **This document changes no code.** Everything below is data plus one
shared builder, in the `VenueCatalogue.ts` house style: a flat `readonly Spec[]` of terse
plain-data entries and *one* procedural builder that turns any entry into geometry.

---

> **Currency naming (settled at implementation time).** This document was written
> against GAME_DESIGN §6's working name "Petals". Alan renamed the currency to
> **Bearo** on 2026-08-13 (`src/systems/Hud.ts` → `CURRENCY`), which supersedes it.
> Read every "Petals" below as "Bearo": the numbers, prices and tuning are
> unchanged, and no code hard-codes either string — `CURRENCY` is the one place
> the name and icon live, and the rack reads it. The rename is not free to
> revisit in prose only; if the name changes again, edit `CURRENCY`.

## 0. The one-paragraph version

29 costume pieces in 7 themed sets, attached to 7 rig sockets as **additive overlay meshes**.
Each piece is 2–4 procedural parts drawn from a 9-verb shape vocabulary, so one builder makes
the whole catalogue. 4 pieces are free at first launch, 5 are granted by jobs, 20 are bought
with Petals (12 / 24 / 60 — small / medium / hero). A 4-minute loop pays ~15 Petals, so one
loop buys a small item and four loops buy a hero item, exactly as §6 requires. Buying a piece
unlocks **all** its colourways for free. Selling back always returns the full price, so no
purchase is ever regrettable. Nothing here is bought with money, nothing is random, nothing
expires.

---

## 1. Sockets and the rig seam

### 1.1 Socket vocabulary

A **superset** of `NpcAppearance.Socket` (`head | neck | front | back`), so the two files can
share one type once H unifies them:

```ts
export type CostumeSocket = 'head' | 'face' | 'neck' | 'front' | 'back' | 'hand' | 'feet';
```

| Socket | Rides with | Anchors | Example |
|---|---|---|---|
| `head` | the head group (bobs, tilts, nods) | 1, at the crown | sun hat, horn, hood |
| `face` | the head group | 1, at the eye plane | specs, snorkel mask |
| `neck` | `bodyGroup` (breathes) | 1, where the bowtie sits | scarf, sailor collar |
| `front` | `bodyGroup` | 1, belly front | apron, sash, float |
| `back` | `bodyGroup` | 1, above the tail pompom | backpack, wings, cape |
| `hand` | the punch-arm pivot (swings) | 1, the existing `handAnchor` | wand, net, camera |
| `feet` | each hip pivot (swings, plants) | **2**, one per foot, with `side` | boots, sandals |

**One item per socket.** Equipping a second head item swaps the first out silently — no "you
must remove X first" modal, ever.

### 1.2 Anchor positions (derived from `ChibiSpec`, so they are correct for both rigs)

These are expressed in the constructor's own locals so they cost the rig owner no re-derivation.
`hh = spec.headHeight`, `headY(lat) = hh * (0.5 - lat)`, and
`bodyDepthScale = spec.body.depth / spec.body.width`.

| Socket | Parent | Position |
|---|---|---|
| `head` | `this.head` | `(0, hh * 0.5, 0)` |
| `face` | `this.head` | `(0, headY(spec.eye.latitude), -0.44)` |
| `neck` | `this.bodyGroup` | `(0, bodyTop - 0.17 * bodyHeight, -bodyRadius * bodyDepthScale * 0.95)` — the bowtie's exact seat |
| `front` | `this.bodyGroup` | `(0, bodyCenterY + bodySemiY * 0.10, -bodyRadius * bodyDepthScale)` |
| `back` | `this.bodyGroup` | `(0, bodyCenterY + bodySemiY * 0.45, +bodyRadius * bodyDepthScale)` — clears the tail |
| `hand` | existing `handAnchor` | unchanged |
| `feet` | each `hip` group | shod: `(side * 0.19, soleY - hipY, soleZ)`; barefoot: `(side * 0.2, legHalf * 0.92 - hipY, 0)` |

**Forward is `-Z`** (the face side), **up is `+Y`**, matching every existing rig offset.

### 1.3 Units — the thing that makes this cheap

The rig's head sphere has radius `0.5`, so **head width is exactly 1.0 rig-local unit**. Every
number in the catalogue is in those units. Dudu's `group.scale = 1.09` scales costumes for free.
**No unit conversion anywhere.** A brim of `r: 0.66` is a hat that overhangs a 1.0-wide head by
16% on each side, on both characters.

Outline stroke reuses the rig's `LINE = 0.04`.

### 1.4 Proposed additions to `CharacterRig`

Purely additive; `holdItem` is untouched.

```ts
export interface CostumeAnchor {
  readonly node: THREE.Object3D;
  /** -1 = left, +1 = right. Always +1 for single-anchor sockets. */
  readonly side: -1 | 1;
}

export interface CharacterRig {
  // ...existing members...

  /** Attach points for a socket. `feet` returns two; everything else returns one. */
  anchors(socket: CostumeSocket): readonly CostumeAnchor[];

  /**
   * Replace whatever is worn on a socket. `build` is called once per anchor.
   * Passing null clears the socket. Returns the removed nodes so the CALLER can
   * dispose their geometries — the rig never disposes anything it did not create.
   */
  wear(
    socket: CostumeSocket,
    build: ((anchor: CostumeAnchor) => THREE.Object3D) | null,
  ): readonly THREE.Object3D[];
}
```

Two rig-internal behaviours that go with it:

1. **The bowtie yields to the neck socket.** Equipping any `neck` piece sets the built-in
   bowtie meshes `visible = false`; clearing the socket restores them. The bowtie is character
   identity, so it is *hidden*, never removed or recoloured.
2. **The hand yields to gameplay.** `holdItem(nonNull)` hides the `hand` costume;
   `holdItem(null)` restores it. Gameplay pickups always win the hand.

---

## 2. The shape vocabulary — nine verbs, one builder

Every piece in the catalogue is 2–4 of these. Nothing else is allowed in; if a new piece needs
a tenth verb, that is a spec change, not a one-off mesh (this is the rule that keeps us out of
`VehicleCatalog.ts`'s bespoke-per-item hole).

| `kind` | THREE primitive | `r` | `h` | `r2` |
|---|---|---|---|---|
| `dome` | `SphereGeometry` upper hemisphere, y-scaled | radius | height | — |
| `disc` | `CylinderGeometry` | radius | thickness | top radius (default = `r`) |
| `cone` | `ConeGeometry` | base radius | height | — |
| `band` | `CylinderGeometry`, open-ended | radius | height | — |
| `ring` | `TorusGeometry` | radius | (unused) | tube radius |
| `box` | `chamferBox` / `roundedBox` from `interior/primitives` | half-width | height | half-depth |
| `sheet` | `PlaneGeometry` with a shallow cylindrical bend | half-width | length | bend, default `0.25` |
| `blob` | `SphereGeometry` | radius | — | — |
| `star` | `ExtrudeGeometry` over a 5-point `THREE.Shape` | outer radius | thickness | inner ratio, default `0.45` |

Per-part fields, all optional except `kind`/`color`/`r`:

```ts
at?:     [x, y, z]   // offset from the anchor, rig-local units. Default [0,0,0]
rot?:    [x, y, z]   // Euler degrees. Default [0,0,0]
mirror?: boolean     // also emit a copy with x and rotation.y/z negated
outline?: boolean    // default true when r >= 0.05, false below (specks need no hull)
```

### 2.1 Colour

`color` is a **swatch slot**, not a hex: `'main' | 'trim' | 'line'`. `main`/`trim` resolve
against the piece's currently selected colourway; `line` is always espresso `#332621`
(ART_BIBLE §6.2 #1). A colourway is a two-name tuple of `PaletteName` from
`src/world/interior/primitives.ts`, so **no new colour is invented and the catalogue cannot
clash with the world.**

Shared colourway books (every piece points at one, which is how "≥4 colourways per item" costs
us nothing):

| Book | Colourways |
|---|---|
| `CANDY` (5) | blush/cream · mint/cream · butter/strawberry · lilac/cream · sky/cream |
| `NATURE` (4) | meadowGold/cocoaSoil · cuteGrass/cream · warmSand/toffee · deepLeaf/butter |
| `SUNSET` (4) | peach/berry · strawberry/butter · butter/peach · berry/cream |
| `COSY` (4) | biscuitTan/cream · toffee/warmSand · sageStone/cream · warmSand/berry |
| `SPARKLE` (5) | cream/butter · lilac/cream · mint/butter · blush/butter · sky/cream |
| `DUTY` (4) | strawberry/cream · mint/cream · zenith/butter · warmSand/toffee |

Colourway `[0]` is canonical. For job uniforms that means the duty colour is what you are
granted; the other three are free recolours, because a mint fire helmet is delightful and
harms nothing.

```ts
export type ColourwayBookId = 'CANDY' | 'NATURE' | 'SUNSET' | 'COSY' | 'SPARKLE' | 'DUTY';
export type CostumeSetId =
  | 'sunny-day' | 'unicorn' | 'fiesta' | 'duty' | 'explorer' | 'splash' | 'cosy';
export const COLOURWAYS: Readonly<Record<ColourwayBookId, readonly Colourway[]>> = { /* §2.1 table */ };
```

### 2.2 The type the catalogue serialises to

```ts
// src/systems/economy/catalogue.ts — PURE DATA. No THREE import. No side effects.
import type { PaletteName } from '../../world/interior/primitives';

export type CostumeSocket = 'head' | 'face' | 'neck' | 'front' | 'back' | 'hand' | 'feet';
export type PartKind =
  | 'dome' | 'disc' | 'cone' | 'band' | 'ring' | 'box' | 'sheet' | 'blob' | 'star';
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
  /** Default true when r >= 0.05. */
  readonly outline?: boolean;
}

export type Unlock =
  | { readonly kind: 'free' }
  | { readonly kind: 'buy' }
  | { readonly kind: 'granted'; readonly by: GrantSource }
  | { readonly kind: 'sticker'; readonly by: string };

export interface CostumePiece {
  readonly id: string;
  /** Two words max — read aloud in one breath by a nine-year-old, never authored by a player. */
  readonly name: string;
  /** The icon-first label (§0). The pre-reader navigates by this, not by `name`. */
  readonly icon: string;
  readonly socket: CostumeSocket;
  readonly set: CostumeSetId;
  readonly unlock: Unlock;
  /** Petals. 0 for free/granted. For `sticker`, the fallback price (§5). */
  readonly price: number;
  /** Always >= 4. All of them unlock together with the piece. */
  readonly colourways: readonly Colourway[];
  readonly parts: readonly CostumePart[];
  /** Sockets auto-cleared while this is worn. Used by exactly two pieces. */
  readonly blocks?: readonly CostumeSocket[];
}

export const COSTUMES: readonly CostumePiece[] = [ /* §3.8 */ ];
```

### 2.3 Draw-call plan (H will ask)

Naïvely this is ~12 meshes per piece × 7 sockets × 2 rigs = unacceptable. So the builder:

1. builds all parts of a piece into one array of geometries, writing the resolved swatch into a
   **vertex colour** attribute;
2. `mergeGeometries()` them into a single `BufferGeometry`;
3. renders it with **one globally shared** `MeshToonMaterial({ vertexColors: true, gradientMap })`;
4. bakes a second merged geometry with positions pushed `LINE` along their normals, rendered with
   **one globally shared** `MeshBasicMaterial({ color: ESPRESSO, side: BackSide })`.

**2 draw calls per worn piece, 0 new materials per piece, 0 textures.** A fully dressed
character (7 sockets) costs 14 calls; realistic dress-up is 3–4 pieces = 6–8 calls. Recolour is
a geometry rebuild of one small piece, not a material swap — cheap, and it keeps the single
shared material.

---

## 3. The catalogue — 29 pieces, 7 sets

`P` = price in Petals. `—` = not for sale. Colourway book in brackets.
Parameters are given in §3.8 as the literal data.

### 3.1 Sunny Day — the starter set (free, owned at first launch)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 1 | Straw Sun Hat | 👒 | head | free | NATURE |
| 2 | Petal Scarf | 🧣 | neck | free | CANDY |
| 3 | Little Backpack | 🎒 | back | free | CANDY |
| 4 | Jelly Boots | 👢 | feet | free | CANDY |

Why four free pieces and not one: the first thing a 5-year-old does is open the wardrobe. An
empty wardrobe with price tags on everything is the worst possible first screen. She starts
with a full outfit she can already recolour 4–5 ways, which is a complete play session before
she has earned a single Petal.

### 3.2 Unicorn Dream — Unicornland (bought)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 5 | Rainbow Horn | 🦄 | head | 24 | SPARKLE |
| 6 | Cloud Wings | ☁️ | back | 60 | SPARKLE |
| 7 | Star Wand | ✨ | hand | 12 | SPARKLE |
| 8 | Star Cape | 🌟 | back | 60 | SPARKLE (sticker-gated, see §4) |
| 9 | Sparkle Boots | 👟 | feet | 12 | SPARKLE |

**Matching set:** 5 + 6 + 7 + 9 (horn, wings, wand, boots). 8 swaps for 6.

### 3.3 Fiesta Verde — cooking (mixed)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 10 | Chef Hat | 👨‍🍳 | head | 24 | CANDY |
| 11 | Cook's Apron | 🥘 | front | granted `job:cocinera` | DUTY |
| 12 | Flower Crown | 🌺 | head | 12 | CANDY |
| 13 | Fiesta Sash | 🎀 | front | 12 | SUNSET |

**Matching set:** 10 + 11 (kitchen) or 12 + 13 (plaza).

### 3.4 Duty — Rescue Row and the Post (granted by jobs, never sold)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 14 | Fire Helmet | ⛑️ | head | granted `job:firefighter` | DUTY |
| 15 | Rescue Coat | 🧥 | front | granted `job:firefighter` | DUTY |
| 16 | Nurse Cap | 🩹 | head | granted `job:nurse` | DUTY |
| 17 | Duty Satchel | 📮 | back | granted `job:postie` | DUTY |

GAME_DESIGN §8: uniforms are the *visible reward* for a shift, so they are granted and never
priced. §8's Rescue Row care applies to the art: no scorch marks, no bandages, no soot, no
injury detailing on any of these.

### 3.5 Curio Explorer — Curio Hall & Blossom Park (bought)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 18 | Explorer Hat | 🎩 | head | 24 | NATURE (sticker-gated) |
| 19 | Round Specs | 👓 | face | 12 | COSY |
| 20 | Bug Net | 🕸️ | hand | 12 | NATURE |
| 21 | Camera | 📷 | hand | 24 | COSY (sticker-gated) |

**Matching set:** 18 + 19 + 20.

### 3.6 Splash — Sunny Pier (bought)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 22 | Duck Float | 🦆 | front | 24 | SUNSET |
| 23 | Snorkel Mask | 🤿 | face | 12 | SUNSET |
| 24 | Sailor Collar | ⚓ | neck | 12 | COSY |
| 25 | Beach Sandals | 🩴 | feet | 12 | SUNSET |

**Matching set:** 22 + 23 + 25.

### 3.7 Cosy — Blossom Park (bought)

| # | Piece | Icon | Socket | P | Book |
|---|---|---|---|---|---|
| 26 | Bunny Ear Band | 🐰 | head | 12 | CANDY |
| 27 | Bear Ear Hood | 🐻 | head | 24 | COSY |
| 28 | Picnic Basket | 🧺 | hand | 24 | NATURE |
| 29 | Bumble Wings | 🐝 | back | 60 | SUNSET |

**Matching set:** 26 or 27 + 28.

> #27 is deliberate. The 2026-08-13 owner override makes bear/panda themes first-class across
> the whole cast; a bear-ear hood is a *hat*, not a species change, and the fur, ears, muzzle
> and blush underneath it are untouched. See §7.

### 3.8 The literal data

Ready to paste into `src/systems/economy/catalogue.ts`. `p()` is a terse part helper in the
same spirit as `venue()` in `VenueCatalogue.ts`.

```ts
// r/h/r2 in rig-local units (head width = 1.0). at = offset, rot = Euler degrees.
const p = (
  kind: PartKind, color: SwatchSlot, r: number, h = 0,
  o: Partial<Omit<CostumePart, 'kind' | 'color' | 'r' | 'h'>> = {},
): CostumePart => ({ kind, color, r, h, ...o });

const free = (): Unlock => ({ kind: 'free' });
const buy = (price: number): [Unlock, number] => [{ kind: 'buy' }, price];
const granted = (by: GrantSource): [Unlock, number] => [{ kind: 'granted', by }, 0];
/** `price` is the fallback used until a Sticker provider is registered (§5). */
const sticker = (by: string, price: number): [Unlock, number] => [{ kind: 'sticker', by }, price];

const piece = (
  id: string, name: string, icon: string, socket: CostumeSocket, set: CostumeSetId,
  unlock: Unlock | [Unlock, number], book: ColourwayBookId, parts: readonly CostumePart[],
  o: { readonly blocks?: readonly CostumeSocket[] } = {},
): CostumePiece => {
  const [u, price] = Array.isArray(unlock) ? unlock : [unlock, 0];
  return { id, name, icon, socket, set, unlock: u, price, colourways: COLOURWAYS[book], parts, ...o };
};

export const COSTUMES: readonly CostumePiece[] = [
  // --- Sunny Day (free starter) --------------------------------------------
  piece('sun-hat', 'Straw Sun Hat', '👒', 'head', 'sunny-day', free(), 'NATURE', [
    p('disc', 'main', 0.66, 0.045, { at: [0, 0.02, 0] }),
    p('dome', 'main', 0.42, 0.30, { at: [0, 0.03, 0] }),
    p('band', 'trim', 0.43, 0.07, { at: [0, 0.07, 0] }),
  ]),
  piece('petal-scarf', 'Petal Scarf', '🧣', 'neck', 'sunny-day', free(), 'CANDY', [
    p('band', 'main', 0.40, 0.14, { at: [0, 0, 0.02], rot: [8, 0, 0] }),
    p('sheet', 'main', 0.14, 0.34, { at: [-0.10, -0.16, -0.06], rot: [12, 0, -10] }),
    p('blob', 'trim', 0.05, 0, { at: [-0.10, -0.34, -0.08] }),
  ]),
  piece('little-backpack', 'Little Backpack', '🎒', 'back', 'sunny-day', free(), 'CANDY', [
    p('box', 'main', 0.22, 0.26, { r2: 0.12, at: [0, 0.02, 0.06] }),
    p('box', 'trim', 0.21, 0.07, { r2: 0.02, at: [0, 0.15, 0.05] }),
    p('blob', 'trim', 0.05, 0, { at: [0, -0.02, 0.19] }),
    p('sheet', 'trim', 0.05, 0.30, { at: [0.16, 0.02, -0.04], rot: [10, 0, 0], mirror: true }),
  ]),
  piece('jelly-boots', 'Jelly Boots', '👢', 'feet', 'sunny-day', free(), 'CANDY', [
    p('dome', 'main', 0.12, 0.14, { at: [0, 0.02, 0] }),
    p('disc', 'trim', 0.13, 0.03, { at: [0, -0.04, 0] }),
    p('band', 'trim', 0.115, 0.04, { at: [0, 0.10, 0] }),
  ]),

  // --- Unicorn Dream --------------------------------------------------------
  piece('rainbow-horn', 'Rainbow Horn', '🦄', 'head', 'unicorn', buy(24), 'SPARKLE', [
    p('cone', 'main', 0.10, 0.34, { at: [0, 0.02, -0.10], rot: [-14, 0, 0] }),
    p('band', 'trim', 0.085, 0.035, { at: [0, 0.10, -0.125], rot: [-14, 0, 0] }),
    p('band', 'trim', 0.065, 0.035, { at: [0, 0.19, -0.145], rot: [-14, 0, 0] }),
    p('blob', 'trim', 0.035, 0, { at: [0, 0.36, -0.17] }),
  ]),
  piece('cloud-wings', 'Cloud Wings', '☁️', 'back', 'unicorn', buy(60), 'SPARKLE', [
    p('sheet', 'main', 0.24, 0.30, { at: [0.16, 0.12, 0.10], rot: [0, 0, -24], mirror: true }),
    p('blob', 'main', 0.09, 0, { at: [0.30, 0.26, 0.12], mirror: true }),
    p('blob', 'trim', 0.06, 0, { at: [0.12, 0.02, 0.10], mirror: true }),
  ]),
  piece('star-wand', 'Star Wand', '✨', 'hand', 'unicorn', buy(12), 'SPARKLE', [
    p('band', 'main', 0.022, 0.34, { at: [0, 0.14, 0] }),
    p('star', 'trim', 0.12, 0.035, { at: [0, 0.36, 0] }),
  ]),
  piece('star-cape', 'Star Cape', '🌟', 'back', 'unicorn', sticker('heart-star:unicornland', 60), 'SPARKLE', [
    p('sheet', 'main', 0.34, 0.62, { at: [0, 0.10, 0.06], rot: [6, 0, 0] }),
    p('band', 'trim', 0.30, 0.06, { at: [0, 0.34, 0.02] }),
    p('star', 'trim', 0.09, 0.02, { at: [0.14, 0.0, 0.12], mirror: true }),
  ]),
  piece('sparkle-boots', 'Sparkle Boots', '👟', 'feet', 'unicorn', buy(12), 'SPARKLE', [
    p('dome', 'main', 0.12, 0.16, { at: [0, 0.02, 0] }),
    p('disc', 'trim', 0.13, 0.03, { at: [0, -0.04, 0] }),
    p('star', 'trim', 0.055, 0.02, { at: [0, 0.06, -0.11], rot: [90, 0, 0] }),
  ]),

  // --- Fiesta Verde ---------------------------------------------------------
  piece('chef-hat', 'Chef Hat', '👨‍🍳', 'head', 'fiesta', buy(24), 'CANDY', [
    p('band', 'trim', 0.44, 0.10, { at: [0, 0.02, 0] }),
    p('dome', 'main', 0.46, 0.40, { at: [0, 0.12, 0] }),
    p('blob', 'main', 0.14, 0, { at: [0.22, 0.40, 0], mirror: true }),
  ]),
  piece('cooks-apron', "Cook's Apron", '🥘', 'front', 'fiesta', granted('job:cocinera'), 'DUTY', [
    p('sheet', 'main', 0.30, 0.44, { at: [0, -0.06, -0.02] }),
    p('band', 'trim', 0.30, 0.05, { at: [0, 0.16, -0.02] }),
    p('band', 'trim', 0.03, 0.30, { at: [0.14, 0.28, -0.02], rot: [0, 0, 10], mirror: true }),
    p('box', 'trim', 0.10, 0.10, { r2: 0.02, at: [0, -0.12, -0.05] }),
  ]),
  piece('flower-crown', 'Flower Crown', '🌺', 'head', 'fiesta', buy(12), 'CANDY', [
    p('band', 'main', 0.47, 0.05, { at: [0, -0.02, 0] }),
    p('blob', 'trim', 0.07, 0, { at: [0, 0.0, -0.46] }),
    p('blob', 'trim', 0.06, 0, { at: [0.33, 0.0, -0.33], mirror: true }),
    p('blob', 'trim', 0.06, 0, { at: [0.46, 0.0, 0.0], mirror: true }),
  ]),
  piece('fiesta-sash', 'Fiesta Sash', '🎀', 'front', 'fiesta', buy(12), 'SUNSET', [
    p('sheet', 'main', 0.10, 0.52, { at: [0, 0.0, -0.04], rot: [0, 0, 32] }),
    p('blob', 'trim', 0.06, 0, { at: [-0.14, -0.18, -0.06] }),
    p('blob', 'trim', 0.04, 0, { at: [0.16, 0.20, -0.06] }),
  ]),

  // --- Duty (granted) -------------------------------------------------------
  piece('fire-helmet', 'Fire Helmet', '⛑️', 'head', 'duty', granted('job:firefighter'), 'DUTY', [
    p('dome', 'main', 0.46, 0.32, { at: [0, 0.02, 0] }),
    p('disc', 'main', 0.60, 0.05, { at: [0, 0.0, 0.10], rot: [-8, 0, 0] }),
    p('box', 'trim', 0.16, 0.18, { r2: 0.02, at: [0, 0.16, -0.42], rot: [16, 0, 0] }),
  ], { blocks: ['face'] }),
  piece('rescue-coat', 'Rescue Coat', '🧥', 'front', 'duty', granted('job:firefighter'), 'DUTY', [
    p('sheet', 'main', 0.34, 0.46, { at: [0, -0.02, -0.02] }),
    p('band', 'trim', 0.34, 0.06, { at: [0, 0.10, -0.02] }),
    p('band', 'trim', 0.34, 0.06, { at: [0, -0.10, -0.02] }),
  ]),
  piece('nurse-cap', 'Nurse Cap', '🩹', 'head', 'duty', granted('job:nurse'), 'DUTY', [
    p('disc', 'main', 0.34, 0.05, { at: [0, 0.02, -0.06], rot: [-10, 0, 0] }),
    p('box', 'trim', 0.08, 0.02, { r2: 0.03, at: [0, 0.05, -0.28] }),
    p('box', 'trim', 0.03, 0.02, { r2: 0.08, at: [0, 0.05, -0.28] }),
  ]),
  piece('duty-satchel', 'Duty Satchel', '📮', 'back', 'duty', granted('job:postie'), 'DUTY', [
    p('box', 'main', 0.24, 0.20, { r2: 0.10, at: [0, 0.0, 0.08] }),
    p('sheet', 'trim', 0.06, 0.34, { at: [0.18, 0.06, 0.0], rot: [12, 0, 0], mirror: true }),
    p('disc', 'trim', 0.06, 0.03, { at: [0, -0.04, 0.19], rot: [90, 0, 0] }),
  ]),

  // --- Curio Explorer -------------------------------------------------------
  piece('explorer-hat', 'Explorer Hat', '🎩', 'head', 'explorer', sticker('sticker:curio-first', 24), 'NATURE', [
    p('disc', 'main', 0.72, 0.05, { at: [0, 0.0, 0], rot: [0, 0, 4] }),
    p('dome', 'main', 0.40, 0.22, { at: [0, 0.02, 0] }),
    p('band', 'trim', 0.41, 0.08, { at: [0, 0.05, 0] }),
  ]),
  piece('round-specs', 'Round Specs', '👓', 'face', 'explorer', buy(12), 'COSY', [
    p('ring', 'main', 0.11, 0, { r2: 0.018, at: [0.16, 0, -0.02], mirror: true }),
    p('band', 'main', 0.012, 0.12, { at: [0, 0, -0.02], rot: [0, 0, 90] }),
    p('band', 'main', 0.012, 0.22, { at: [0.26, 0.01, 0.10], rot: [90, 0, 0], mirror: true }),
  ]),
  piece('bug-net', 'Bug Net', '🕸️', 'hand', 'explorer', buy(12), 'NATURE', [
    p('band', 'main', 0.02, 0.40, { at: [0, 0.16, 0] }),
    p('ring', 'trim', 0.14, 0, { r2: 0.02, at: [0, 0.40, 0], rot: [90, 0, 0] }),
    p('dome', 'trim', 0.13, 0.14, { at: [0, 0.46, 0], rot: [180, 0, 0] }),
  ]),
  piece('camera', 'Camera', '📷', 'hand', 'explorer', sticker('sticker:blossom-first', 24), 'COSY', [
    p('box', 'main', 0.13, 0.10, { r2: 0.07, at: [0, 0.06, 0] }),
    p('ring', 'trim', 0.06, 0, { r2: 0.02, at: [0, 0.06, -0.08], rot: [90, 0, 0] }),
    p('blob', 'trim', 0.03, 0, { at: [0.07, 0.12, 0] }),
  ]),

  // --- Splash ---------------------------------------------------------------
  piece('duck-float', 'Duck Float', '🦆', 'front', 'splash', buy(24), 'SUNSET', [
    p('ring', 'main', 0.42, 0, { r2: 0.13, at: [0, -0.02, 0.02], rot: [90, 0, 0] }),
    p('blob', 'trim', 0.13, 0, { at: [0, 0.06, -0.42] }),
    p('cone', 'trim', 0.05, 0.09, { at: [0, 0.04, -0.54], rot: [-90, 0, 0] }),
  ]),
  piece('snorkel-mask', 'Snorkel Mask', '🤿', 'face', 'splash', buy(12), 'SUNSET', [
    p('ring', 'main', 0.22, 0, { r2: 0.035, at: [0, 0.02, -0.02] }),
    p('disc', 'trim', 0.20, 0.015, { at: [0, 0.02, 0.0], rot: [90, 0, 0] }),
    p('band', 'main', 0.025, 0.26, { at: [0.20, 0.16, 0.02], rot: [0, 0, -14] }),
  ]),
  piece('sailor-collar', 'Sailor Collar', '⚓', 'neck', 'splash', buy(12), 'COSY', [
    p('sheet', 'main', 0.30, 0.26, { at: [0, 0.02, 0.10], rot: [-16, 0, 0] }),
    p('band', 'trim', 0.30, 0.04, { at: [0, 0.06, 0.06] }),
    p('blob', 'trim', 0.05, 0, { at: [0, -0.06, -0.06] }),
  ]),
  piece('beach-sandals', 'Beach Sandals', '🩴', 'feet', 'splash', buy(12), 'SUNSET', [
    p('disc', 'main', 0.13, 0.035, { at: [0, -0.04, 0] }),
    p('band', 'trim', 0.02, 0.16, { at: [0, 0.02, 0], rot: [0, 0, 60] }),
  ]),

  // --- Cosy -----------------------------------------------------------------
  piece('bunny-band', 'Bunny Ear Band', '🐰', 'head', 'cosy', buy(12), 'CANDY', [
    p('band', 'main', 0.46, 0.05, { at: [0, -0.02, 0] }),
    p('dome', 'trim', 0.10, 0.30, { at: [0.20, 0.02, 0], rot: [0, 0, 14], mirror: true }),
  ]),
  piece('bear-hood', 'Bear Ear Hood', '🐻', 'head', 'cosy', buy(24), 'COSY', [
    p('dome', 'main', 0.52, 0.40, { at: [0, -0.04, 0] }),
    p('blob', 'main', 0.14, 0, { at: [0.30, 0.24, 0], mirror: true }),
    p('blob', 'trim', 0.08, 0, { at: [0.30, 0.26, -0.06], mirror: true }),
    p('band', 'trim', 0.40, 0.06, { at: [0, -0.16, 0] }),
  ], { blocks: ['face'] }),
  piece('picnic-basket', 'Picnic Basket', '🧺', 'hand', 'cosy', buy(24), 'NATURE', [
    p('box', 'main', 0.14, 0.12, { r2: 0.10, at: [0, 0.06, 0] }),
    p('ring', 'trim', 0.10, 0, { r2: 0.018, at: [0, 0.16, 0], rot: [0, 90, 0] }),
    p('sheet', 'trim', 0.11, 0.10, { at: [0, 0.13, 0], rot: [90, 0, 0] }),
  ]),
  piece('bumble-wings', 'Bumble Wings', '🐝', 'back', 'cosy', buy(60), 'SUNSET', [
    p('sheet', 'main', 0.18, 0.24, { at: [0.14, 0.14, 0.08], rot: [0, 0, -30], mirror: true }),
    p('sheet', 'main', 0.14, 0.18, { at: [0.20, 0.02, 0.08], rot: [0, 0, -52], mirror: true }),
  ]),
];
```

---

## 4. Economy — Petals

### 4.1 Earning

| Event | Petals | Repeatable? |
|---|---|---|
| Finish a district loop (the Sticker) | **12** | yes, every loop |
| Each task inside a job shift (3–5 per shift) | **2** | yes |
| First time you finish a given district's loop | **+6** | once per district (8 total = 48) |
| Daily visit gift | **5** | once per calendar day — **no streak, no penalty, no counter** |
| Pick up a district collectible (Star Shard, Recipe Card, Critter Photo) | **1** | per item; finite by content |
| Put a piece back (sell) | **full listed price** | always |

**The tuning constant: one 4-minute loop = 12 (sticker) + ~4 (two shift tasks) ≈ 15 Petals.**
Ranges 12 on a bare errand to 22 on a full five-task first-visit shift.

Whenever loop length changes, re-run this arithmetic and update this table — that is the §6
re-checkability requirement.

### 4.2 Spending

| Tier | Price | Loops | Pieces at this tier |
|---|---|---|---|
| Small (accessory) | **12** | 0.8 | 10 |
| Medium (hat, bag, prop, garment) | **24** | 1.6 | 7 |
| Hero (wings, cape) | **60** | **4.0** | 3 (never gated behind a "hero"-only unlock) |

- §6 rule "a 4-minute loop buys a small item": 15 ≥ 12. ✔ (with change left over)
- §6 rule "~4 loops buy a hero item": 60 / 15 = 4.0. ✔
- §6 rule "nothing costs more than a week of casual play": the most expensive single item is
  60 Petals = **4 loops ≈ 16 minutes**. ✔ by a factor of ~30.

**Whole-catalogue maths.** 20 buyable pieces (29 total − 4 free − 5 granted):

`10 × 12 + 7 × 24 + 3 × 60 = 120 + 168 + 180 = ` **468 Petals** for the entire catalogue.

- 468 / 15 = **31.2 loops** ≈ **125 minutes** of play to own literally everything.
- Casual play at ~20 min/day = 5 loops/day = 75 Petals/day → **6.2 days**. Under a week. ✔

**Recolours are free.** Buying a piece unlocks *all* of its colourways permanently. Charging
per colourway would be the single most obvious nickel-and-dime in a dress-up game, and this
audience will use every colourway of every item — that is the cheapest fun we have.

### 4.3 The wallet — the minimum viable surface, and nothing more

```ts
export type EarnReason =
  | 'sticker' | 'task' | 'firstVisit' | 'dailyGift' | 'collectible' | 'sellback';

export interface PetalWallet {
  readonly petals: number;
  /** Add Petals. Returns the new balance. `reason` picks the celebration, nothing else. */
  earn(amount: number, reason: EarnReason): number;
  canAfford(cost: number): boolean;
  /** Atomic: deducts and returns true, or changes nothing and returns false. */
  spend(cost: number): boolean;
}
```

Rules it must enforce, exhaustively:

1. Balance is a non-negative **integer**; `spend` can never take it below 0.
2. `spend` is atomic — check and deduct in one call, so no UI path can double-spend.
3. Sell-back goes through `earn(price, 'sellback')` at the **full listed price**, always.
4. Display clamp at **9999** so the HUD numeral is never more than 4 digits. (Not a cap on
   play; you cannot realistically reach it — the whole catalogue is 408.)
5. Persist through the wardrobe save blob (§6.3), not its own key.

Explicitly **not** in the wallet, do not build them: transaction history, a second currency,
exchange rates, gifting/trading, purchase-confirmation logic (that is UI), interest, decay,
expiry, caps, daily reset timers, network anything.

The daily gift needs one field, `lastGiftDay: string` (an ISO date). It stores a **date, not a
count**. There is no streak value to display and none to break.

---

## 5. Unlock logic — and how it degrades today

```ts
export type Unlock =
  | { kind: 'free' }
  | { kind: 'buy' }
  | { kind: 'granted'; by: `job:${string}` }
  | { kind: 'sticker'; by: string };   // price field carries the fallback price
```

| Kind | Count | Behaviour when its source system exists | **Fallback today** |
|---|---|---|---|
| `free` | 4 | owned at first launch | same — works today |
| `buy` | 17 | costs `price` | same — works today |
| `granted` | 5 | awarded on job completion, never priced, never sellable | **hidden from the rack entirely** |
| `sticker` | 3 | locked until the named Sticker/Heart Star; the rack shows the sticker icon and the one loop that earns it | **falls back to `buy` at `price`** |

Two fallback rules, both deliberate:

- **`granted` → hidden.** The Jobs layer does not exist in code. A greyed row saying "finish a
  shift you cannot start" is dead UI and pure frustration for a 6-year-old. The shop filters
  out any piece whose grant source is not registered. When H registers
  `wardrobe.registerGrantSource('job:firefighter')`, the piece simply appears. **No data change.**
- **`sticker` → buyable.** The Sticker Book does not exist in code either. Rather than hide
  three good pieces, an unregistered sticker provider makes them ordinary purchases at their
  listed price. When the Sticker Book lands and registers a provider, the gate tightens with no
  catalogue edit.

**Ownership is sticky and one-way.** A piece that has ever been owned stays owned no matter how
its gate later changes. A child who bought the Star Cape before the Sticker Book existed does
not lose it when it does. This is a save-migration rule, not a runtime one.

Registration API (one function, so the fallback is testable):

```ts
wardrobe.registerGrantSource(id: string): void;   // 'job:firefighter'
wardrobe.registerStickerProvider(has: (id: string) => boolean): void;
```

Absent both, the catalogue is fully playable: 4 free + 20 buyable = **24 pieces, 468 Petals**.
Only the 5 job uniforms wait for the Jobs layer.

---

## 6. The try-on / buy / undo flow

### 6.1 Try-on is the default, not a mode

Walking to the rack opens the Wardrobe panel. **Tapping any piece puts it on the live character
immediately.** There is no "try on" button, no preview window, no separate mannequin — the
character standing in the shop *is* the preview, at gameplay camera distance, in gameplay
light. This is the §0 "icon-first, nothing is text-only" rule applied to shopping: the price
chip is a petal glyph and a numeral, and everything else is the girl looking at her own bear.

Unowned pieces preview with a soft sparkle rim and a petal-price chip. **The preview never
expires, has no timer, and is never interrupted.** She can stand there wearing an outfit she
has not bought for as long as she likes.

### 6.2 Per-socket rules

- One item per socket, seven sockets, so up to **7 pieces worn at once**.
- Equipping a second head item **swaps** — no modal, no error, no "remove first".
- `blocks` handles the two real geometry clashes (Fire Helmet and Bear Ear Hood block `face`).
  A blocked item is auto-removed to the tray with the same swap animation. Re-tap to undo.
- Unequip: tap the equipped piece again, **or** tap the crossed-circle "none" chip that heads
  every socket row. Two ways, because a 5-year-old will find exactly one of them.
- Walking away from the rack reverts every **unowned** preview and keeps every owned equip.
  Nothing is lost and nothing is bought by accident.

### 6.3 Buying

| Tier | Interaction |
|---|---|
| 12 and 24 | **one tap** on the price chip. No confirmation at all. |
| 60 (hero) | tap the chip → it expands into a large green check → tap the check. Two taps, no dialogue box, **no words**, no cancel button to feel bad about. Tapping anywhere else just collapses it. |

That second tier is not a confirm-shame — there is no copy, no "Are you sure?", no sad-face,
no "you'll lose your Petals". It exists purely so a fat-finger tap does not spend 4 loops of
Petals, and it is undoable anyway (§6.5).

**If she cannot afford it:** the chip stays visible with the price and a soft "not yet" chime,
plus the shortfall as an icon and a numeral (🌸 8). No upsell. No "get more Petals" button. No
route out of the game — because there is nowhere to go. The only way to get Petals is to play,
so the "not yet" state points at the map, at a loop she can do.

### 6.4 Celebration

Chime + a burst of petal particles at the piece + the chip flips to a check + the piece stays
on. About 0.6 s. Reduced-motion setting swaps the burst for a single scale pop; the chime
still plays; with sound off the check and the pop still read (§12.7: never colour alone, never
sound alone).

### 6.5 Undo — everything, always

Every owned piece carries a **"put it back"** chip (a tray-with-arrow icon, never the word
"sell"). Tapping it returns the piece to the rack and refunds the **full** listed price. Free
and granted pieces have no such chip — you cannot lose your uniform or your starter kit.

There is therefore no purchase in this game that a child can regret and not undo. That is the
property that lets us delete the confirm dialogue entirely.

### 6.6 "Surprise me"

One dice-free shuffle button that dresses the character in a random valid outfit. It uses
`createSeededRandom(gameSeed ^ shuffleCount)` from `src/utils/random.ts` — **no `Math.random()`**
— so the same seed and the same tap count give the same outfit, and a test can assert on it. It
only ever picks from pieces she already owns, so it can never tease.

---

## 7. IP and safety review

### 7.1 The character seam (CLAUDE.md)

- **Nothing in this catalogue changes who the character is.** No piece touches fur colour, ear
  shape, eyes, mouth, muzzle, blush, tail, body proportions or `scale`. Costumes are purely
  additive meshes on anchors, and removing all of them returns the rig bit-for-bit to its
  built state.
- The one exception is a **visibility toggle**: a `neck` piece hides Bubu's built-in bowtie
  while worn and restores it on unequip. Hidden, never deleted, never recoloured.
- **No piece is a portrait of another character.** No costume turns the player into a
  recognisable third party, and there are no masks of the cast.
- **No lettering, no logos, no glyphs on garments** — which is also the §12.1 no-UGC rule
  holding: nothing on a costume can be read as text a player chose.
- Bear/panda themes (#27 Bear Ear Hood) are **explicitly permitted** by Alan's 2026-08-13
  owner override. This spec does not reintroduce the revoked species ban, and does not cite
  ART_BIBLE §10.2 or WORLD_STANDARDS §7.3 originality rules against it.
- **Nothing enters ASSETS.md.** 100% procedural: nine THREE primitives, one palette table,
  zero textures, zero models, zero external files.

### 7.2 Fear and violence (§12.4, §8)

- Rescue Row pieces carry no soot, scorch, blood, bandage or injury detailing.
- **Star Wand and Bug Net are props, not weapons.** Hard implementation rule for H: a `hand`
  costume must never be wired to `rig.playAction('punch')` or any damage verb. The net catches
  nothing that can be hurt; the wand does nothing but sparkle.
- No skulls, no monsters, no darkness, no items that make the character look injured, sad or
  small.

### 7.3 §6 and §12 compliance, line by line

| Requirement | This spec |
|---|---|
| One currency, Petals, earned only by playing | ✔ §4.1 is the complete list of sources |
| No premium currency | ✔ there is one currency and no second one |
| No real money, no IAP, no ads, no external links, no store | ✔ none exist; there is nowhere to spend money |
| No loot boxes / mystery boxes / gacha / prize wheels | ✔ **every piece is shown, named, priced and worn before purchase**. Nothing in the catalogue is random |
| No gambling, no hidden odds | ✔ no odds exist anywhere in this system |
| No trading with strangers | ✔ no player-to-player anything |
| Never sell progression, energy, time-skips, district unlocks | ✔ the catalogue is 29 cosmetics; nothing else is purchasable |
| Prices tuned: 1 loop = small item, 4 loops = hero item | ✔ §4.2, maths shown |
| Nothing costs more than a week of casual play | ✔ dearest item = 16 minutes; whole catalogue = 6.2 days |
| No streaks | ✔ daily gift stores a **date**, not a count; no streak is displayed and none can break |
| No FOMO timers, artificial scarcity, limited-time stock | ✔ the entire catalogue is available at all times, forever. There is **no shop rotation at all** |
| No confirm-shaming | ✔ §6.3 — no words on any confirm; no cancel button to feel bad about |
| No data collection / analytics | ✔ `EarnReason` picks a chime and a diagnostics counter. It is never sent anywhere; there is no network code |
| No free-text / UGC | ✔ no naming, no captions, no text on garments |
| Accessibility (§12.7) | ✔ price = icon + numeral; state = shape + colour + sound, never one alone; reduced-motion variant specified; fully playable silent |
| Determinism (CLAUDE.md) | ✔ zero `Math.random()`; the only randomness is the seeded shuffle in §6.6 |

### 7.4 Dark patterns I designed and then removed

Stated plainly so a reviewer can check I actually looked:

| Considered | Why it is a dark pattern | Removed / replaced with |
|---|---|---|
| Petal bonus for completing a matching set | Collect-them-all pressure; turns dressing up into a checklist chore | Set completion is **purely cosmetic** — a sparkle and the rack showing the set filled. Zero economy effect |
| 4 Petals per extra colourway | Nickel-and-diming the single cheapest and most-used fun in the game | Buying a piece unlocks **all** colourways free |
| Greyed "locked" rows teasing job uniforms | Dead UI that advertises something she cannot act on | `granted` pieces are **hidden** until their source system is registered |
| A badge on the wardrobe button counting unowned items | Manufactured incompleteness; a nag | No count badge anywhere. The wardrobe button is a wardrobe button |
| A pulsing "BUY" animation on affordable items | Attention-farming | Price chips are static |
| "Are you sure?" dialogue on the 60-Petal tier | Confirm-shaming, and it implies a mistake is costly | Wordless two-tap chip, plus full-price sell-back so it is not costly at all |
| Weekly rotating "featured rack" | Artificial scarcity and FOMO by construction | No rotation. Everything, always |
| A "come back tomorrow!" toast on exit | Retention nag | Nothing. The game does not ask her to come back |

---

## 8. What owner H must land

### 8.1 New files (mine to spec, H's to own)

| File | Contents |
|---|---|
| `src/systems/economy/catalogue.ts` | **Pure data.** Types from §2 + `COLOURWAYS` + `COSTUMES` (§3.8) + `COSTUME_SETS`. No THREE import, no side effects, no classes |
| `src/systems/economy/PetalWallet.ts` | §4.3, ~60 lines |
| `src/systems/economy/WardrobeSystem.ts` | Ownership, equip state, grant/sticker registration, save/load, the `wear()` calls |
| `src/characters/CostumeBuilder.ts` | The one shared builder: `buildCostume(piece, colourwayIndex, ctx): THREE.Group`, merge + vertex colours + outline shell (§2.3) |
| `src/systems/WardrobeUi.ts` | The rack panel (§6) — the `game-ui-designer` agent owns its visual spec |

### 8.2 Edits to files H owns

1. **`CharacterRig.ts`** (rig seam owner): add `anchors()` and `wear()` from §1.4, the seven
   anchor groups from §1.2, the bowtie-yield and hand-yield rules from §1.4.
2. **`Game.ts`**: construct `PetalWallet` + `WardrobeSystem`, register them, add the `setState`
   names below, extend `publishDiagnostics`.
3. **`vite-env.d.ts`**: the `wardrobe` diagnostics block below.

### 8.3 `setState` names (§5.2 — a state that cannot be jumped to does not exist)

| Name | State |
|---|---|
| `wardrobe-rack` | player at the rack, panel open, default balance |
| `wardrobe-dressed` | a fixed, deterministic 7-socket outfit (sun hat, specs, petal scarf, fiesta sash, cloud wings, star wand, jelly boots), colourway 0 throughout |
| `wardrobe-rich` | balance 500 — every price chip affordable |
| `wardrobe-empty` | balance 0, nothing owned but the free set — exercises the "not yet" chip |

None of these uses randomness. `wardrobe-dressed` is the visual-baseline state and is also the
maximum-cost render (14 costume draw calls) — capture `renderer.calls` there.

### 8.4 Diagnostics

```ts
wardrobe?: {
  /** Current balance. */
  petals: number;
  /** Pieces owned, including free and granted. */
  owned: number;
  /** Sockets currently filled, 0..7. */
  worn: number;
  /** COSTUMES.length — catches an accidental catalogue truncation. */
  catalogue: number;
  /** Pieces the rack is currently offering (drops when grant sources register). */
  forSale: number;
  /** Meshes the costume layer has added across all rigs. 2 per worn piece. */
  meshes: number;
};
```

### 8.5 Save shape

One versioned blob, one localStorage key, alongside the existing settings key pattern in
`SettingsPanel.ts`:

```ts
interface WardrobeSave {
  readonly v: 1;
  readonly petals: number;
  /** pieceId -> true. Sticky: never removed by a gate change (§5). */
  readonly owned: Readonly<Record<string, true>>;
  /** pieceId -> colourway index. Absent = 0. */
  readonly colour: Readonly<Record<string, number>>;
  /** socket -> pieceId. Absent socket = nothing worn. */
  readonly worn: Readonly<Partial<Record<CostumeSocket, string>>>;
  /** ISO date of the last daily gift. A DATE, never a count. */
  readonly lastGiftDay?: string;
}
```

Load must tolerate unknown piece ids (a catalogue edit must never wipe a save): unknown ids in
`owned`/`colour` are dropped silently; an unknown id in `worn` clears that socket only.

### 8.6 Definition of done

- `npm run build` green.
- `npm test` green, with new coverage for: `spend` never goes negative; sell-back returns
  exactly the listed price; save/load round-trips a full 7-socket wardrobe including colourways;
  `granted` pieces are hidden with no source registered and appear once registered;
  `sticker` pieces are buyable with no provider registered and gated once one is; the shuffle
  is reproducible for a fixed seed and tap count.
- `npm run inspect:canvas --url … --freeze` non-blank at `wardrobe-dressed`, desktop **and**
  `--mobile`, console clean.
- `renderer.calls` at `wardrobe-dressed` reported against the pre-wardrobe baseline; expected
  delta ≤ 14.
- Real command output pasted, per CLAUDE.md's verification contract.

### 8.7 Open questions for Alan

1. **Companion dress-up.** This spec dresses the player rig. Dudu is a `CharacterRig` too, so
   the same catalogue works on him for free. Should the companion be dressable in v1? (My
   recommendation: yes, and it is nearly free — but it doubles the max costume draw calls.)
2. **Daily gift.** Included in the earn table at 5 Petals with no streak. It is the one earn
   source that is not "playing", so it is the one an owner might want cut.
