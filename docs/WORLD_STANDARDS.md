# WORLD_STANDARDS.md — Bubu and Dudu World

**Status: NORMATIVE.** This document, together with [CLAUDE.md](../CLAUDE.md), is the only
world-authoring authority in this repo. Where a research report, a code comment or an older
constant disagrees with this file, **this file wins**. Agents MUST NOT re-derive scale,
street geometry, physics constants or budgets from anywhere else.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used in the RFC 2119 sense.

Every number here is traceable. The **Derivation** column of each table cites either:
- a measured rig extent (`node measure-rig.mjs`, real `ChibiRig` under three r0.184, `Box3`), or
- a measured Kenney GLB extent (`node measure-glb.mjs`, accessor min/max composed through node matrices), or
- arithmetic on one of the above.

If you need a number that is not in this document, derive it from a number that is,
add it here in the same commit, and state the derivation.

---

## 1. Units and the Scale Bible

### 1.1 The unit

> **1 world unit = 1.00 metre. Physics is SI. Gravity, speeds and accelerations are m/s², m/s, m/s².**

This is not a choice, it is a reconciliation:

| Constraint | Value | Consequence |
|---|---|---|
| `ScatterField.ts:34` `CHARACTER_HEIGHT = 1.4` already sizes every prop by absolute height | 1.4 | Vegetation is already metric and already correct |
| Measured Bubu rig total height (`Box3.max.y`) | **1.3692** | A ~1.37 m child — within 2% of the constant above |
| `WORLD.size = 512` | 512 | A 512 m sandbox — a sane open-world footprint |

Re-basing the unit would break the only system in the repo that is already at the right
scale. **Agents MUST NOT change the unit, `WORLD.size`, or `CHARACTER_HEIGHT`.**

### 1.2 The Kenney city-kit multiplier

> **`S = 7.50`. One raw Kenney city-kit unit = 7.50 world units.**

Three independent derivations converge:

| Route | Real-world value | Raw kit value | m / raw unit |
|---|---|---|---|
| Door head height | 2.03 m (80 in) | 0.270 | 7.52 |
| Storey floor-to-floor | 2.90 – 3.10 m | 0.400 | 7.25 – 7.75 |
| Window sill height | 0.90 – 1.00 m | 0.130 | 6.92 – 7.69 |

Cross-checks that must remain true after any change: `driveway-long` 0.360 × 0.400 → 2.70 ×
3.00 (one car bay); `path-stones-long` 0.140 × 0.400 → 1.05 × 3.00 (garden path);
`fence-low` 0.170 → 1.28 (picket fence).

The current build ships `BLOCK_SCALE = 3.6` — **48% of correct**. That single constant is the
"buildings are too small" and "this map looks like North Korea" bug: at 3.6× a two-storey
house is 4.10 tall = 3.0× the hero, where a real two-storey house is 6.3× a 1.37 m child.
`SKYLINE_SCALE` is already 7.5, which is why the *distant* silhouette reads correctly while
everything you can walk up to is half size.

### 1.3 The Kenney module ladder (the world's dimension vocabulary)

Every artificial dimension in this world MUST be a member of this ladder or an integer /
simple-fraction multiple of one. This is what makes procedural shells, Kenney kit buildings,
roads and props sit together without a seam.

| Raw kit | × 7.50 | Name | Evidence |
|---|---|---|---|
| 0.020 | **0.15** | **trim module** | reveal depth on every facade, 100% of models |
| 0.130 | 0.98 | window sill height | `building-type-a` facade dump |
| 0.140 | 1.05 | single door leaf | median of 33 models |
| 0.140 | 1.05 | window opening height | `building-type-a` |
| 0.240 | 1.80 | double door leaf / window width | 19/19 suburban + 14/14 commercial |
| 0.270 | **2.03** | **door head — the headroom datum** | 33/33 models, zero variance |
| 0.400 | **3.00** | **storey pitch** | exact repeating Y band pitch, both kits |
| 0.640 | 4.80 | shopfront glazing | `building-k` ×2 |

### 1.4 Character measurements (measured, not designed)

| Quantity | Bubu | Dudu | Source |
|---|---|---|---|
| **Total standing height (ear tip)** | **1.37** | **1.49** | measured `Box3` 1.3692 / 1.4910 |
| Crown (skull top) | 1.25 | 1.33 | measured 1.2474 / 1.3327 |
| Chin | 0.46 | 0.50 | measured 0.4568 / 0.5028 |
| Head height | 0.79 | 0.83 | measured 0.7906 / 0.8299 |
| **Head width (outline hull) — the widest part of the character** | **1.09** | **1.20** | measured 1.090 / 1.204 |
| Head depth (hull) | 0.99 | 1.10 | measured |
| Shoulder / body width (hull) | 0.85 | 1.02 | measured 0.850 / 1.019 |
| **Eye centre height — the camera-framing datum** | **0.76** | **0.82** | measured 0.7583 / 0.8197 |
| Ear span, tip to tip | 1.06 | 1.24 | measured |
| Lowest point below rig origin | −0.02 | −0.05 | measured |
| Reference height constant (`CHARACTER_HEIGHT`) | **1.40** | 1.40 | `ScatterField.ts:34`, kept |

A chibi's head/height ratio is **0.80** against a human's 0.13. Every lateral clearance in
this document is sized against **head hull**, never against shoulder width or height.

### 1.5 Derived collision volumes

| Actor | Capsule radius | Capsule height | Derivation |
|---|---|---|---|
| Bubu (player) | **0.55** | **1.37** | head hull 1.090 / 2 = 0.545, rounded up; height = measured total |
| Dudu (companion) | **0.61** | **1.49** | head hull 1.204 / 2 = 0.602, rounded up |
| NPC (default) | **0.55 × sizeScale** | **1.40 × sizeScale** | Bubu capsule × `NpcAppearance.sizeScale` ∈ [0.82, 1.18] |
| Critter, `chibiMicro` | 0.22 | 0.45 | 0.4 × Bubu capsule |

**Rationale for overriding the systems-design proposal of `capsuleRadius: 0.34`:** at 0.34 the
head penetrates every wall by 0.26 and the whole doorway analysis below becomes fiction.
The collision volume MUST match the silhouette the player sees.

**Hard consequence:** the minimum passable gap anywhere in the world is
`2 × 0.61 (Dudu capsule radius) + 2 × 0.10 (walk clearance) = 1.42`. Nothing enterable may
be narrower. (The 0.10 is *clearance*, not the collision `skin`, which is 0.02 — §4.2.)

### 1.6 The Scale Bible — canonical dimensions

**This table is THE contract. Later agents look nothing up anywhere else.**

| Class | World units (= m) | Derivation |
|---|---|---|
| **1 world unit** | **1.00 m** | §1.1 |
| **Kenney city-kit scale `S`** | **7.50** | §1.2 |
| **Headroom datum (door head)** | **2.03** | kit 0.270 × 7.50 |
| **Overhead-clearance datum** | **2.40** | ped-signal / awning / canopy underside; datum + 0.37 |
| **Storey pitch (floor to floor)** | **3.00** | kit 0.400 × 7.50 = 2.19 × Bubu |
| Floor slab thickness | 0.30 | storey 3.00 − interior clear 2.70 |
| Interior clear height | 2.70 | storey 3.00 − slab 0.30; 0.67 above the door head |
| **Doorway, decorative single — RIGS CANNOT PASS** | **1.05 W × 2.03 H** | kit 0.140 × 0.270 × 7.50; 1.05 < 1.42 minimum gap |
| **Doorway, player-enterable (standard)** | **1.80 W × 2.03 H** | kit 0.240 × 7.50; 1.50 × Dudu head hull |
| **Doorway, vehicle / civic bay** | **3.60 W × 3.00 H** | 2 × standard leaf; 1 storey tall |
| Shopfront glazing | 4.80 W × 2.03 H, sill 0.00 | kit 0.640 × 0.270 × 7.50 |
| Window, typical | 1.80 W × 1.05 H, sill 0.98, head 2.03 | kit 0.240 × 0.140, sill 0.130 |
| Wall thickness (procedural shells) | 0.30 | 2 × trim module 0.15 |
| Trim / reveal depth | 0.15 | kit 0.020 × 7.50 |
| **House (suburban, Kenney)** | 5.53 – 9.29, median **8.53** | raw 0.737 – 1.238 × 7.50 |
| Two-storey shop | 6.70 | raw 0.893 × 7.50 |
| **Bakery / café (`building-k`)** | 11.03 tall, 15.63 × 7.07 | raw 1.470 × 2.084 × 0.942 × 7.50 |
| **School (`building-j`)** | 12.70 tall (4 storeys), 15.63 × 10.05 | raw 1.693 × 2.084 × 1.340 × 7.50 |
| **Hospital (`building-n`)** | 18.60 tall (6 storeys), 17.40 × 13.65 | raw 2.480 × 2.320 × 1.820 × 7.50 |
| Midrise tower | 17.03 – 23.63 | `building-l` 2.270, `building-m` 3.150 × 7.50 |
| Skyscraper | 21.60 – 41.03 | raw 2.880 – 5.470 × 7.50 |
| Skyline low-detail block | Y × 7.50, **XZ × 18.00** | raw fp 0.500; a 17 m tower needs ≥ 9.00 fp (3 storeys) → 9.00 / 3.75 = ×2.4 |
| Procedural venue shell footprint | multiples of **1.50**, min **9.00 × 7.50** | half-storey grid; 3 × 2.5 storeys |
| **Curb height (face)** | **0.15** | trim module; = 0.11 × Bubu; auto-stepped by the 0.35 step-up |
| Curb top chamfer | 0.04 | ≤ ¼ of curb face; catches a specular highlight |
| Sidewalk surface height above road | 0.15 | = curb face |
| Road surface above terrain | 0.03 | > 0.02 max terrain vertex error at 4.00 grid spacing |
| Paint above road surface | 0.012 | with `polygonOffset(-2, -4)` |
| **Travel lane (town / arterial)** | **3.20** | §2.2 |
| **Travel lane (highway)** | **3.60** | §2.2 |
| **Parking lane** | **2.20** | §2.2 |
| **Carriageway module** | **10.80** | = 2 × existing `HIGHWAY_HALF_WIDTH` 5.40 |
| **Sidewalk (town street)** | **3.60** | furniture 1.00 + through 2.60 |
| Sidewalk through zone (clear walkway) | **2.60** | 2 × Dudu capsule diameter 1.22 = 2.44, + 0.16 clearance |
| **Street right-of-way (town street)** | **18.00** | 10.80 + 2 × 3.60; sidewalk share exactly 40% |
| **City block pitch** | **48.00** | interior 30.00, cell 15.00, allowance 14.10 ≥ widest suburban fp 13.71 |
| Lamp post, town street | 4.50 mast | 1.5 storeys; 3.3 × Bubu |
| Lamp post, arterial | 9.00 mast | 3 storeys |
| Signal pole | 6.00 | 2 storeys |
| Street tree | 6.50 – 9.00 total, clear trunk ≥ 2.40 | overhead-clearance datum |
| Bench | 1.80 L × 0.32 seat H × 0.78 back H | 1.80 = standard door leaf; seat 0.23 × Bubu (human ratio 0.26) |
| Parked car bay | 6.00 L × 2.20 W | 2 storeys long; parking-lane wide |
| **Player walk speed** | **5.20 m/s** | 3.8 body-heights/s; retuned 2026-08-13 from 4.20 (owner: "they're sluggy") |
| **Player run speed** | **9.00 m/s** | 6.6 body-heights/s ≈ 32 km/h; retuned 2026-08-13 from 7.00 |
| Terrain vertex spacing | 4.00 | `WORLD.size 512 / segments 128` |
| Splat mask texel | 1.00 | `WORLD.maskResolution 512` |
| World half-extent / playable half | 256 / 242 | `WORLD` |

**Vegetation (already correct — do not rescale):**

| Layer | World units | Derivation |
|---|---|---|
| Trees | 3.64 – 7.98 | 2.6 – 5.7 × `CHARACTER_HEIGHT` 1.40 |
| Shrubs | 0.56 – 1.09 | 0.4 – 0.78 × 1.40 |
| Grass tufts (kit props) | 0.22 – 0.42 | 0.16 – 0.30 × 1.40 |
| Flowers | 0.29 – 0.50 | 0.21 – 0.36 × 1.40 |
| Grass blades (`GrassField`) | 0.18 – 0.34 | 0.13 – 0.24 × 1.40; shorter than kit tufts so the two layers read as one |

### 1.7 The constants that MUST change, and the cascade

These land as **one atomic commit** (see §7.5, blocking landing L1/L2). Changing any one of
them alone re-introduces the bug via the auto-shrink at `CityDistrict.ts:165-167`.

| File | Constant | Now | MUST become | Why |
|---|---|---|---|---|
| `CityDistrict.ts:36` | `BLOCK_SCALE` | 3.6 | **7.50** | §1.2 |
| `CityDistrict.ts:37` | `TOWER_SCALE` | 5.2 | **7.50** | §1.2 |
| `CityDistrict.ts:38` | `SKYLINE_SCALE` | 7.5 | **7.50** (unchanged) | already correct |
| `CityDistrict.ts:259` | planter scale | 3.4 | **7.50** | §1.2 |
| `CityDistrict.ts:259` | tree-large / tree-small scale | 5.6 | **7.50** | §1.2 |
| `CityDistrict.ts:43` | `CELLS_PER_BLOCK` | 2 | **2 suburban / 1 downtown** | widest commercial fp 17.40 needs cell ≥ 18.51 |
| `CityDistrict.ts:45` | `DOWNTOWN_RADIUS` | 62 | **96.00** | 2 × block pitch |
| `worldMap.ts:33` | `CITY.blockSize` | 32 | **48** | widest suburban fp 13.71 ⇒ cell ≥ 14.59 |
| `worldMap.ts:34` | `CITY.streetHalfWidth` | 4.4 | **5.40** | half the 10.80 carriageway |
| `worldMap.ts:35` | `CITY.sidewalkWidth` | 3.6 | **3.60** (unchanged) | 40% sidewalk share |
| `worldMap.ts:30` | `CITY.halfX` | 96 | **144** | holds 24 blocks at pitch 48 |
| `worldMap.ts:31` | `CITY.halfZ` | 80 | **120** | holds 24 blocks at pitch 48 |
| `worldMap.ts:28` | `CITY.centerX` | −118 | **−110** | keeps the west edge at −254 inside `WORLD.half` 256 |
| `Game.ts:82` | `tuning.speed` | 12 | **4.20** (walk) | 12 m/s = 8.8 body-heights/s; a sprinting human does 5.5 |
| `Game.ts:83` | `tuning.dashMultiplier` | 2.1 | **1.667** | run = 4.20 × 1.667 = 7.00 |
| `Game.ts:175/185` | collision radius | 0.5 | **per-actor, §1.5** | 0.5 does not match the silhouette |
| `Renderer.ts:11` | `toneMapping` | `ACESFilmic` | **`NeutralToneMapping`** | ACES desaturates and yellow-shifts saturated greens |
| `Renderer.ts:12` | `toneMappingExposure` | 1.05 | **1.15** | compensates Neutral's roll-off |
| `Renderer.ts:14` | `shadowMap.type` | `PCFShadowMap` | **`PCFSoftShadowMap`** | 2048 map, soft contact |
| `Sky.ts:14` | `SHADOW_RADIUS` | 58 | **44** | texel 4.3 cm → 2.1 cm at character scale |

**Lattice arithmetic after the change (MUST hold):**

```
blockSize 48   SETBACK = streetHalfWidth 5.40 + sidewalkWidth 3.60 = 9.00
block interior = 48 − 2 × 9.00                                    = 30.00
suburban: CELLS_PER_BLOCK 2 → cell 15.00 → allowance 0.94 × 15.00  = 14.10  ≥ 13.71 ✓ (margin 0.39)
downtown: CELLS_PER_BLOCK 1 → cell 30.00 → allowance               = 28.20  ≥ 17.40 ✓
halfX 144 → 7 lattice lines → 6 blocks;  halfZ 120 → 5 lines → 4 blocks;  24 blocks ✓
extent X: −110 ± 144 = −254 … +34   ⊂  ±256 ✓
extent Z: −112 ± 120 = −232 … +8    ⊂  ±256 ✓ (the meadow vantage at z=+30 stays outside the district)
```

### 1.8 Material and colour standard (normative)

The owner's brief is *"hybrid of hyperrealistic and cute"* and *"make the sky blue"*.
That is a material policy, not a per-asset decision.

| Class | Material | Rule |
|---|---|---|
| Terrain, roads, buildings, furniture, interiors | `MeshStandardMaterial` + shared **cute-grade** `onBeforeCompile` patch | MUST set `customProgramCacheKey = () => 'cuteGrade'` so all of them share one program |
| Grass, foliage cards | `MeshStandardMaterial` + wind patch | MUST receive the same sun |
| Player, companion, NPCs, chibi animals | `MeshToonMaterial` (existing 3-step ramp) | hero readability |
| Faces, decals, signage, road paint | `MeshBasicMaterial` / unlit | never shade a sticker |
| Water, glass | `MeshPhysicalMaterial` (`transmission`) | **≤ 3 meshes in the whole scene** |

- Cute-grade uniforms: `uToonMix 0.55`, `uRimColor 0xbfe4ff`, `uRimStrength 0.35`,
  `uHueBias 0.55` (pull natural ground hue toward 0.263 fresh green), `uSatBoost 1.45`.
- Outlines on merged batches MUST reuse the same `BufferGeometry` with a `BackSide`
  normal-inflating `ShaderMaterial` (`uWidth 0.9`, `uColor 0x3a2a24`, inflation
  `n * uWidth * 0.0016 * -mv.z` for pixel-constant width). Agents MUST NOT duplicate
  geometry for outlines. Outlines are enabled per chunk only within 40.00 of the camera,
  and are **off entirely on mobile**.
- Fog is authored in **display sRGB** (r184 runs `fog_fragment` after tonemapping and
  colorspace): `new THREE.Fog(0xa8d8f0, 190, 620)`. The grey `0xbcd0e4` is banned.
- Photoscan ground MUST be sampled at two scales (macro tiling and ×5.7 detail,
  mean-preserving) and hue/sat graded. A raw photoscan albedo is the single largest
  contributor to the "drab / North Korea" read.
- Palette rule: ≥ 6 building body colours and ≥ 6 roof colours per district; **roof colour
  is the identity carrier**. No district may use one grey concrete material for > 25% of its
  visible facade area.

---

## 2. Street Standard

Traffic drives on the **right**. All "left/right" placement rules below are from the
approaching driver's point of view.

### 2.1 Right-of-way cross-sections

**Town street (`street`) — the default. ROW 18.00, sidewalk share exactly 40%.**

```
 lot line                                                                      lot line
    |<------------------------------ ROW 18.00 ------------------------------>|
    |<---- sidewalk 3.60 ---->|<------ carriageway 10.80 ------>|<-- 3.60 --->|
    |  through 2.60 | furn 1.00|  2.20  | 3.20  | 3.20  |  2.20 |furn | through|
    |               |          | park   |travel |travel | park  |1.00 |  2.60  |
    |               |     curb |        |       |       |       |curb |        |
    +===============+=====+‾‾‾‾+--------+-------+-------+-------+‾‾‾‾+=====+===+
  y=+0.15 sidewalk slab      \_ 0.15 curb face + 0.04 chamfer     _/
                              y=+0.03 asphalt ribbon (above terrain)
                                       |               |
                                    edge line      double centre line
                                    0.30 wide      2 × 0.30 @ 0.30 gap
```

**Arterial / main street (`arterial`) — downtown only, one corridor per axis. ROW 25.00.**

```
    |<--------------------------------- ROW 25.00 ---------------------------------->|
    |<------ sidewalk 5.00 ------>|<-------- carriageway 15.00 -------->|<-- 5.00 --->|
    |front 1.00|through 2.60|furn 1.40| 3.20 | 3.20 | med 2.20 | 3.20 | 3.20 |  ...   |
    |          |            |    curb |travel|travel|  median  |travel|travel| curb   |
```

**Highway (`highway`) — carriageway 10.80, no curb, no sidewalk. ROW 16.80.**

```
    |<------------------------------ ROW 16.80 ------------------------------>|
    | verge 3.00 |1.80 shoulder| 3.60 travel | 3.60 travel |1.80 shoulder| 3.00 |
    |   grass    |             |             |             |             |grass |
                               |      double centre line 2 × 0.30 @ 0.30
```

**Lane / alley (`lane`) — shared surface, no curb, no markings, no parking. ROW 8.00.**

```
    |<------------------ ROW 8.00 ------------------>|
    | 0.80 flush |<---- surface 6.40 ---->| 0.80 flush |
    |   verge    | 3.20      | 3.20       |   verge    |
```

**A `lane` is a real road in the graph, and a commercial block's service alley IS one.** It is
not a decorative strip: it inherits the ribbon, the distance field, the collision and the
diagnostics from the same code every other class uses, which is why `world.roads.field.profiles`
reports `lane: N` and `world.zoning.alleys` reports the same N. Consequences that bind:

- **`lane` travel surface is pedestrian-safe.** A shared surface is a shared surface by §2.1's
  own definition; treating it as a carriageway tells NPCs the alley is a place to get run over,
  and they refuse to enter it. `pedestrianSafeAt` returns true for `travel` on a `lane`.
- **`lane` edges emit sidewalk-graph nodes along the centre line** at the standard 4.00 m
  spacing with crossing code `CROSS_NONE`, even though `curbHeight` is 0. Without this the alley
  gets no walk nodes and townsfolk route around the block instead of through it.
- **A loading bay parks ON the 6.40 surface**, leaving 4.20 m of clear passing width — wider
  than a §2.2 travel lane, at the 3.5 m/s cap. This is why an alley never needs widening.
- **At least one bay per alley is forced empty.** An alley that reads as blocked is an alley a
  five-year-old will not enter, so occupancy is never allowed to roll 100 %.

**Path (`path`) — pedestrian only, 2.60 wide, gravel or kit stone, grade ≤ 8%, no curb.**

### 2.2 Road classes

| Class | Travel lanes × width | Parking | Median | Carriageway | Curb | Sidewalk each | ROW | Speed cap (NPC vehicles) |
|---|---|---|---|---|---|---|---|---|
| `highway` | 2 × 3.60 | — | — | **10.80** (incl. 2 × 1.80 shoulder) | no | 0 (verge 3.00) | 16.80 | 22.0 m/s |
| `arterial` | 4 × 3.20 | — | 2.20 **planted** | **15.00** | yes 0.15 | 5.00 | 25.00 | 8.0 m/s |
| `street` | 2 × 3.20 | 2 × 2.20 | — | **10.80** | yes 0.15 | 3.60 | 18.00 | 7.0 m/s |
| `lane` | 2 × 3.20 shared | — | — | 6.40 | no | flush verge 0.80 | 8.00 | 3.5 m/s |
| `path` | — | — | — | — | no | 2.60 total | 2.60 | — |

Derivations: `10.80 = 2 × HIGHWAY_HALF_WIDTH 5.40` (the constant already in `worldMap.ts:90`
and already correct). `15.00 = 4 × 3.20 + 2.20`. `18.00 = 10.80 + 2 × 3.60` and
`3.60 = SETBACK 9.00 − streetHalfWidth 5.40`. `5.00 = 1.00 frontage + 2.60 through + 1.40
furniture`. Sidewalk share is **40% on every curbed class** — this is a hard rule, not a
coincidence: carriageway > 50% of ROW is the direct cause of the "empty airfield" read.

**Two amendments landed with the boulevards** (`RoadNetwork.PROFILES` is the source of truth):

1. The arterial median is **grass, raised 0.15, with its own kerb faces** — not concrete.
   It is the entire visual difference between a boulevard and a wide street, and it is the
   safety story: the 15.00 crossing becomes two 7.50 halves (1.4 s each at the 5.20 walk,
   against an 8.0 s walk phase) with a refuge in the middle, and a left turn out of a
   mid-block mouth becomes physically impossible.
2. The arterial speed cap is **8.0 m/s, was 11.0**. 11.0 is 40 km/h down the main street of
   a town whose player is five. 8.0 (29 km/h) still reads as distinctly faster than the 7.0
   street and far slower than the 22.0 highway.

Consequences the table does not show: a divided road carries **no centre line** (§2.3's
double-yellow separates opposing directions, and here the median does that — u = 0 is
planting, not asphalt), so the arterial's only longitudinal paint is the white lane dash at
±4.30 and the edge line.

### 2.3 Markings

Real paint is 0.10 – 0.15 m and vanishes at chibi eye height (0.76) and at mobile
resolution. All widths are **2 × the trim module**, which keeps them on the module ladder.

| Marking | Geometry | Derivation |
|---|---|---|
| Normal line width | **0.30** | 2 × trim module 0.15 |
| Wide line (edge, turn, stop bar, crosswalk bar) | **0.60** | 4 × trim module |
| Lane dash | **3.00 on / 6.00 off**, period 9.00 | 1 storey on, 2 storeys off (1:2) |
| Centre line, undivided two-way | **two 0.30 solid lines, 0.30 apart** (assembly 0.90), warm yellow | double solid = no passing; mandatory on `street` and `highway`. **Not** `arterial` — it is divided, and its median is the divider |
| Lane line, same-direction (arterial only) | 0.30 white, dashed 3.00 / 6.00 | never yellow between same-direction lanes |
| Edge line | 0.30 white, inset **0.30** from the gutter line | |
| Crosswalk (continental / ladder) | bars **0.60 wide, 0.60 gap**, crossing depth **3.60**, outer edge 0.60 from the curb-return tangent | bar = wide line; depth = sidewalk width, so the through zone continues across |
| Stop bar | 0.60 wide, set back **1.20** from the crosswalk's near edge, spans approach lanes only | 2 × bar width |
| Parking bay tick | 0.30 wide, 0.90 long, every 6.00 | bay length |
| Paint colours | off-white `#F4F1E8`, warm yellow `#F2C14E` | pure `#FFFFFF` blows out under the HDR sky |

**Implementation is normative:** markings MUST be procedural, evaluated in the road
material's fragment shader from a cross-road coordinate `vU ∈ [−1,1]` and an arc-length
coordinate `vV` (metres), antialiased with `fwidth`. They MUST NOT be a baked atlas
(tiles badly at intersections) and MUST NOT be separate stripe meshes (z-fighting × N,
+40 draw calls). Wear is a noise multiplier on the paint mask, not a texture.

Depth handling (all four MUST be applied): ribbon vertices at `heightAt(x,z) + 0.03`;
`polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4`; opaque queue with
`depthWrite: true` and `renderOrder = 1`; ribbon vertices sample the **same** `heightAt`
the terrain does.

### 2.4 Curb and sidewalk profile

```
  sidewalk surface  y = road + 0.15
        ============+‾‾‾‾+  <- 0.04 chamfer on the top outer edge
                    |    |
                    |0.15|  curb face, vertical
        ------------+----+  gutter, y = road surface
```

- Curb face **0.15**, chamfer **0.04**. Curb thickness (into the sidewalk) 0.30.
- The 0.35 step-up in the character controller (§4) clears a 0.15 curb automatically —
  the player never gets stuck on a curb, and the curb still reads as a step.
- Curb ramps: **two per corner**, one aimed down each crossing (never one diagonal ramp),
  slope **1:8**, width 2.60 (= the through zone), with a 0.60-deep detectable-warning pad
  of 6 × N truncated domes in an accent colour.
- The sidewalk through zone (2.60) MUST remain free of props. All furniture goes in the
  furniture zone (curb side). Violating this makes NPC pathing thread a needle and reads
  as clutter, not life.

### 2.5 Intersection composition

Build order for a 4-way node, all steps mandatory:

1. **Corner arcs at radius 3.00** (1 storey; inside NACTO's 1.5–5 m urban band) define the
   intersection polygon. Tight corners → short crossings → walkable read.
2. **No lane lines and no centre lines inside the intersection polygon.** All longitudinal
   markings terminate at the stop bar. This single rule is what makes an intersection read
   as an intersection rather than as a paint collision.
3. **Crosswalk on all four approaches**, depth 3.60, outer edge 0.60 from the corner-arc
   tangent point.
4. **Stop bar 1.20** behind each crosswalk, spanning approach lanes only.
5. **Two curb ramps per corner.**
6. **Signal mast arm on the far-right corner** of each approach, arm reaching 6.40 so the
   head sits over the centre of the opposing lanes (6.40 = half carriageway 5.40 + 1.00).
7. **Corner islands carry the highest furniture density in the town**: signal pole +
   crossed street-name blades + one lamp + one bin + one hydrant or planter.

**T-junction:** identical minus one approach, with one asymmetry that MUST be preserved —
the through-street's centre line **runs continuously across the stem's mouth** (there is no
conflicting through movement). Crosswalks: 3.

**Intersection cadence:** at block pitch 48.00 an intersection (and therefore a crossing)
occurs every 48.00 along every street. Mid-block crossings are therefore **not** used.

**Sightline rule:** no street may run more than **144.00** (3 block pitches) without a
plaza, park entrance, or T-termination. At least one block in three along each axis MUST
be a plaza or park.

### 2.6 Signals

| Element | Dimensions | Placement | Derivation |
|---|---|---|---|
| Signal pole | **6.00** tall, 0.22 dia., ball finial | far-right corner of each approach, **0.60 behind the curb face**, in the furniture zone | 2 storeys; clears arm 4.50 + housing 1.20 = 5.70 |
| Mast arm | reach **6.40**, 0.22 dia., **0.60-radius curved elbow** (never a mitre) | attached at 4.50 | half carriageway 5.40 + 1.00 |
| Vehicle head (3-section) | housing **0.45 W × 1.20 H × 0.30 D**, corner radius 0.08 | **bottom at 4.50** above the roadway | 1.5 storeys; 0.40 per section |
| Lens | **0.35 dia.**, protrudes 0.06 as a dome (never flush) | | section 0.40 − 0.025 bezel each side |
| Visor | 0.10 brim only (reads as an eyelid) | | cute simplification |
| Pedestrian head | **0.50 W × 0.45 H**, bottom at **2.40** | same pole, facing the crossing | overhead-clearance datum |
| Ped glyph | walking-Bubu silhouette, `MeshBasicMaterial` | | never shade a sticker |
| Timing | green **8.0 s** / amber **2.0 s** / red **8.0 s** / all-red **1.0 s** | phase offset derived deterministically from the node id | drives both vehicles and NPC crossing |
| Emissive | **only the active lens** is emissive, intensity 2.5; dark lenses are near-black glass with a fresnel rim | | bloom-friendly, no permanent glow soup |

Signals are placed **only** on `arterial`×`arterial` and `arterial`×`street` nodes. All
other intersections are stop-controlled.

### 2.7 Signage

| Sign | Face | Mounting height (face bottom) | Placement |
|---|---|---|---|
| Stop | octagon **0.90** across, 0.06 white border, slight face bevel | **2.10** | right of each approach, 0.60 behind the curb face, 1.20 behind the crosswalk near edge |
| Yield | triangle **0.90**, corners r 0.06 | 2.10 | as Stop |
| Street-name blade | **0.30 tall × 1.60 long**, two crossed blades on a ball finial | blade top at **3.00** | every intersection, far-right corner |
| Shop fascia sign band | 0.50 tall, spans the shopfront | band bottom at **2.03** | every ground-floor commercial frontage — mandatory |
| Projecting blade sign | ≤ 1.00 projection, 0.60 × 0.90 face | bottom at **2.40** | one per shop |
| Awning | 1.20 projection, 6–8 alternating colour slabs, scalloped edge | leading edge at **2.40** | ≥ 50% of arterial ground-floor frontage |

**Universal headroom rule:** nothing that overhangs a walkable surface may have its
underside below **2.03** (the door-head datum), and anything a chibi walks under on the
sidewalk MUST be at or above **2.40**.

### 2.8 Grade standard (landed with the hills)

| Rule | Value | Where measured |
|---|---|---|
| Max carriageway grade, district streets | **8%** | every centre line inside the city rect |
| Max footway grade, district sidewalks | **8%** | both `footwayCentre` offsets of every centre line |
| Probe | central difference over **8.00**, sampled every **1.00** of arc length | `gradeReport()` |
| Terrain grade off-road | unbounded by this rule | gated only by `slopeLimitDeg` 46° (§4.2) |

8% is the ADA/PROWAG ceiling for a walkway without landings, and it is the same number
§2.2 already imposed on `path`. It is a **street** standard, not a terrain standard: the
open country is allowed to be as steep as it likes, and `gradeReport()` reports those
samples separately under `outsideDistrict` rather than gating on them. Scoping the gate
to the city rectangle is a stated choice — the numbers outside it are published so the
choice stays visible instead of hiding in a narrowed probe.

**No stubs (the lattice-trim rule).** Every lattice line runs between the **outermost cross
lines**, never to the district half-extent. A line that overshoots its last cross street
ends in open ground, which §2.5 already forbids as a dead end — but it is also a grade
problem, and that is the reason this rule is normative rather than cosmetic: the overshoot
lands in the city mask's feather, where the damping term shears the macro field. Before the
trim, **every** sample above 8% on the district's streets sat on one of those stubs, peaking
at **11.39%** on `x = −6`. They measured the edge of the mask, not any landform.

**Damping is not the lever.** Raising `CITY_MACRO_DAMP` makes streets *steeper*, not
flatter (0.50 → 10.74%, 0.65 → 12.01%, 0.80 → 13.63%), because a stronger damp means a
steeper transition across the same feather. Flatten a district by widening the feather or
by removing what sits in it — never by damping harder.

**Authored relief is added after the damping**, so a landform survives inside the district
on purpose. Domes use the raised cosine `H·((1+cos(π·d/R))/2)²`, which is C¹: value *and*
slope are exactly zero at `d = R`, so a dome never creases the ground at its own rim. Its
worst grade is analytic — `2.0396·H/R`, at `d/R = 1/3` — so a dome's legality is a
calculation, not a measurement. A dome whose `R` equals the block pitch is flat and level
at all four of its bounding streets.

---

## 3. Street Furniture Cadence

Offsets are measured from the **curb face**; positive = away from the carriageway
(into the furniture zone), negative = into the carriageway. Spacing is along the curb line.
All placement RNG is `createSeededRandom(streamSeed('roads', edgeId))` — never `Math.random`.

| Prop | Spacing | Offset from curb face | `highway` | `arterial` | `street` | `lane` | `path` |
|---|---|---|---|---|---|---|---|
| Street lamp | **26.00**, staggered → 13.00 effective | +0.50 | — | ● 9.00 mast | ● 4.50 mast | ● 4.50, 40.00 | — |
| Street tree (6.50–9.00, clear trunk ≥ 2.40) | **9.00**, alternate 2 species | +0.60, pit 1.80 × 1.80 | — | ● | ● | — | ● 12.00 |
| Bench (1.80 L) | **40.00**, facing the carriageway | +0.70 | — | ● | ● | — | ● 30.00 |
| Bin | **50.00**, always within 2.00 of a bench | +0.50 | — | ● | ● | — | ● |
| Fire hydrant (0.90 tall, red) | **60.00** | +0.35 | — | ● | ● | — | — |
| Bus shelter (with 1–2 waiting NPCs) | **200.00** | +0.60 | — | ● | — | — | — |
| **Parked car** (6.00 bay, fill **60%** of bays — never 100%) | 6.00 bay | −1.10 (centred in the 2.20 parking lane) | — | — | ● | — | — |
| Bollard | 1.50 | +0.30 | — | plaza edges only | plaza edges only | — | — |
| Planter / flower box | **12.00** | +0.60 | — | ● | ● 24.00 | — | — |
| A-board / market stall | 1 per shop | +2.60 (at the building line) | — | ● | ● | — | — |
| Mailbox | 1 per block | +0.50 | — | ● | ● | — | — |
| Drain grate | **25.00** at gutter low points | −0.10 (in the gutter) | ● | ● | ● | — | — |
| Signal assembly | every signalized approach | +0.60 | — | ● | ● | — | — |
| Stop sign | every unsignalized approach | +0.60 | — | — | ● | ● | — |
| Street-name blades | every intersection | +0.60 | — | ● | ● | ● | — |
| Guard rail / reflector post | 20.00 | +0.60 (verge) | ● | — | — | — | — |
| **NPC pedestrian** (steady-state density) | **1 per 18.00** | through zone | — | ● | ● 1 per 40.00 | ● 1 per 60.00 | ● 1 per 40.00 |
| Bird perch registration | every lamp, tree, roof edge, bench, fence, sign | — | ● | ● | ● | ● | ● |

**Aliveness rules (all normative, all measurable):**

| Rule | Threshold |
|---|---|
| Something MUST interrupt the sightline down any street | every **25.00** |
| Ground-floor frontage on `arterial` that is glazed and enterable-looking | **≥ 70%** |
| Parked vehicles | **≥ 1 per 25.00 of kerb** on `street` |
| Props per interior room before it reads as a *place* | **8 – 12** |
| Setback variation on a block face | 0.00 / 1.50 / 3.00, never uniform |
| Apparent building variety | ≥ 4 facade variants × 6 colours × 3 sign types |
| Plaza | 1 per town centre, **20.00 × 30.00**, with a fountain |
| Park | ≥ 1 per 4 blocks; ≥ 1 pond with ducks |
| Bird flocks | 6 – 10 looping; 2 – 3 ground birds per park |

---

## 4. Physics Standard

### 4.1 Engine decision

> **No physics engine. A bespoke kinematic character controller.**

Rapier3d costs ~1.1 MB of wasm (a >2× bundle increase) and an async init that fights the
deterministic screenshot harness; its determinism guarantee is per-build/per-platform, which
is exactly the guarantee cross-machine captures need most. cannon-es is timestep-sensitive
and mushy. The world is a heightfield plus axis-yawed boxes and cylinders — no stacks, no
joints, no ragdolls. "Roblox feel" comes from a tuned kinematic motor, not rigid-body
simulation. Agents MUST NOT add a physics engine dependency without an explicit decision
recorded in this file.

### 4.2 Character motor constants

| Constant | Value | Derivation |
|---|---|---|
| `fixedDt` | **1/120 s** | 120 Hz accumulator, max **5** substeps per frame (beyond that, time dilates rather than spiralling) |
| Render pose | `lerp(prev, cur, alpha)` | interpolated, never the raw step pose |
| `capsuleRadius` | **0.55** player / **0.61** companion | §1.5 |
| `capsuleHeight` | **1.37** player / **1.49** companion | §1.5 |
| `skin` | **0.02** | |
| `walkSpeed` | **5.20 m/s** player / **5.50** companion | 3.8 b-h/s; retuned 2026-08-13 from 4.20 (owner: "they're sluggy") |
| `runSpeed` | **9.00 m/s** player / **9.60** companion | 6.6 b-h/s; retuned 2026-08-13 from 7.00 (which replaced pre-standard `speed 12`) |
| `groundAccel` / `groundDecel` | **52** / **42** m/s² | reaches walk speed in 0.10 s (5.2 / 0.10) |
| `airAccel` / `airControl` | **14** m/s² / **0.55** | |
| `jumpHeight` | **2.24** | 1.6 × `CHARACTER_HEIGHT` 1.40 |
| `jumpApexTime` | **0.42 s** | |
| Rising gravity | **25.40 m/s²** | `2h/t² = 2(2.24)/0.42²` — derived, never typed in |
| Launch velocity | **10.67 m/s** | `2h/t` |
| `fallMultiplier` | **1.6** → fall gravity **40.64 m/s²** | descent 0.332 s, total air time **0.752 s** |
| `lowJumpMultiplier` | **2.4** | applied while rising with jump released |
| `terminalVelocity` | **32 m/s** | |
| `coyoteTime` | **0.12 s** | |
| `jumpBuffer` | **0.14 s** | |
| `airJumps` | **1** player & companion / **0** NPC | added 2026-08-13 (owner: "double jump with backflip"); fires instantly on a fresh mid-air press (never buffered), resets on grounding; the backflip is a renderer effect keyed off the motor's monotonic `airJumpCount` |
| `groundSnapDistance` | **0.35** | |
| `stepHeight` | **0.35** | 0.25 × `CHARACTER_HEIGHT`; **MUST exceed curb height 0.15 by ≥ 2×** |
| `slopeLimitDeg` | **46°** | terrain max slope is < 30°, so this only gates authored geometry |
| `slideAccel` | **0.85 m/s²** | above the slope limit, slide along the downhill tangent, not grounded |
| `maxDepenetration` / iterations | **0.50** / **4** | |
| NPC motor | same, minus jump and step-up; radius per §1.5 | |

**Substep order (mandatory, in this order):** apply intent → integrate gravity (fall
multiplier when `vy < 0`, low-jump multiplier while rising with jump released) → sweep XZ
against colliders, sliding along the contact plane, retry ≤ 3 planes → step-up probe
(forward 0.05 at +0.35, then drop) → resolve Y → depenetrate → ground probe with snap →
slope test.

**Two existing bugs this replaces:** `Player.ts:67-70` assigns `position.y` instead of
simulating it (the player teleports up any slope, `velocity.y` is never written); and
`Player.ts:56-57` clamps to the arena *before* `World.resolveCollisions` can push it back
outside with no re-clamp. Both MUST be gone.

All velocity smoothing MUST move from `1 - exp(-a*dt)` to fixed-step constants, so the same
input plus the same seed yields **bit-identical state at step N**. That is what makes
`--freeze` captures repeatable.

### 4.3 Collider conventions

| Convention | Rule |
|---|---|
| Shapes | `box` (centre, half-extents, **yaw only** — no pitch/roll) and `cylinder` (centre, radius, height). Nothing else. |
| Broadphase | Baked uniform grid, **8.00 cells**, `Int32Array` buckets with a per-query stamp array. A capsule sweep touches ≤ 4 cells / ~20 candidates. Holds 10k+ colliders at zero per-frame cost. |
| Bake timing | `ColliderWorld.bake()` is called once after world population. Adding a collider after bake MUST throw unless the collider is registered as dynamic. |
| Buildings | **Hollow from the moment they are baked.** Four `addWallWithDoors` runs per shell + a `Floor \| NoTerrain` slab + a `Ceiling` slab. A doorway is a **gap between two wall boxes**, never a hole in a circle. |
| Legacy circles | `CityCollider {x,z,radius}` cannot express a doorway. Enterable venues MUST emit wall segments. Non-enterable Kenney shells MAY keep the circle. |
| Ground | `floorHeight(x,z,fromY) = max(heightfield, topmost Floor box below fromY)`. Interiors swap the sampler from the heightfield to the floor slab via the `Interior` trigger. |

### 4.4 Layers and triggers

```ts
export const enum ColliderFlag {
  Solid     = 1,   // blocks the capsule sweep
  Floor     = 2,   // walkable top surface, participates in floorHeight()
  Ceiling   = 4,   // blocks upward motion only
  NoTerrain = 8,   // while standing on this, ignore the heightfield
  OneWay    = 16,  // solid from above only
  Interior  = 32,  // inside a venue: fade the roof, swap the ground sampler
}
```

- Triggers are AABBs with `onEnter` / `onExit` and an optional `venue`. The concrete
  `Pickup` + `CollisionSystem` pairing MUST be replaced by a generic `TriggerVolume`.
- Venue entry trigger: **4.00 W × 3.00 D × 3.00 H**, centred on the door apron in world space.
- Interior residency hysteresis: **build at 14.00** from the door centre, **release at 20.00**.
- Ceiling fade threshold: 0.50 inside the room AABB.
- Actor↔actor collision is XZ circle-vs-circle pushback (unchanged in spirit, fixed in order:
  resolve collisions *then* clamp to the arena).

---

## 5. Determinism Standard

This extends, and does not replace, the determinism rules in [CLAUDE.md](../CLAUDE.md).

### 5.1 Randomness

1. **`Math.random()` is banned in `src/`.** All randomness goes through
   `createSeededRandom` (`src/utils/random.ts`). This includes NPC appearance, interior
   layout, critter spawning, grass jitter, road furniture, and signal phase offsets.
2. **Every seed offset MUST be registered** in a single new file `src/world/seeds.ts`.
   Duplicating a `WORLD.seed + N` literal silently correlates two layers and is a bug even
   when it looks fine. Existing offsets to migrate: scatter (`ScatterField.ts:421`),
   city `+3301` (`CityDistrict.ts:69`), farm `+7717` (`FarmStructures.ts:230`).
3. **`hooks.seed(value)` MUST reseed the world**, not only `Game.rng`. Today `seed()`
   replaces a stream used solely for pickup yaw, so the hook is a lie. After the change,
   `seed()` reseeds the registry and triggers a world rebuild (or throws if a rebuild is
   not possible in the current state — silence is not acceptable).
4. Interior layout, NPC appearance and critter spawn functions MUST be **pure and
   synchronous**: `f(seed, spec) → result`, no `THREE` side effects, unit-testable.

### 5.2 Test hooks (`window.__THREE_GAME_TEST_HOOKS__`)

Existing hooks MUST be kept. These changes and additions are mandatory:

| Hook | Change |
|---|---|
| `setState(name)` | **MUST throw** on an unknown name. `console.warn` is not an error and does not fail the gate, so a typo silently captures the spawn point today. |
| `seed(value)` | MUST reseed the whole world (§5.1.3). |
| `teleport(x, z)` | **new** — jump the pair to any coordinate, re-seat camera and companion. |
| `setHour(hour)` | **new** — drive `WorldClock`; NPC schedules and sky must respond. |
| `setNpcCount(n)` | **new** — force the rendered NPC budget for capture and profiling. |
| `setPhysicsDebug(on)` | **new** — draw capsules, colliders and ground normals. |
| `setDensity(scalar)` | **new** — grass/critter density multiplier, for the mobile gate. |

**Every new game state MUST be reachable by name.** New required states, on top of
`active-play`, `complete`, `meadow`, `city`, `farm`, `prairie`:

`street-corner`, `crosswalk`, `arterial`, `bakery-interior`, `clinic-interior`,
`school-interior`, `npc-crowd`, `grass-closeup`, `plaza`, `park-pond`, `night`.

A state that does not visibly change the frame is a **no-op hook** and is banned by
CLAUDE.md — it produces flaky baselines.

**A state that frames the wrong thing is the same failure.** Two rules, both learned the hard
way by the zoning vantages:

- **Derive the subject, do not author its coordinates.** A hard-coded point goes stale the
  moment the lattice or the zoning changes, and it goes stale silently — the capture still
  succeeds, it just photographs somebody's lawn. Resolve from the live data at `setState` time
  and **throw** when there is nothing to look at.
- **Aim the camera.** The default chase offset is 45° of pitch looking down −Z, which
  photographs anything at ground level as roofs, and the subject is rarely on −Z. A state whose
  subject is a surface — a lane, a kerb bay, a frontage — must set the rig offset so the camera
  sits on the far side of the player from what it claims to show.

- **Aim off what got built, not off what got zoned.** `district:facades` stands off a *placed*
  kit building picked for having the most kit neighbours within 20 gu, because one residential
  plot in five is deliberately left as a yard — aiming off `cityPlots()` photographs grass one
  time in five, and the capture still "passes".

Namespaced state names use `:`, which on NTFS opens an **alternate data stream** when it reaches
a path. Any harness that builds a filename from a state name MUST sanitise it.

### 5.3 Diagnostics (`window.__THREE_GAME_DIAGNOSTICS__`)

`WorldStats` (`World.ts:15-26`), `publishDiagnostics` (`Game.ts:324-355`) and
`vite-env.d.ts:26-38` are a hand-maintained triple. They MUST be updated together — `tsc`
fails for everyone if they drift, and `H` (§7.5) is their sole owner.

Every new system MUST publish:

| Namespace | Fields |
|---|---|
| `world.roads` | `nodes`, `edges`, `triangles`, `drawCalls`, `crosswalks`, `signals`, `props`, `field: {segments, profiles, bucketMax, distanceQueries}`, `curvature` (below) |
| `world.roads.curvature` | `curvedEdges`, `maxTurnDeg`, `maxTurnRoute`, `maxStreetTurnDeg`, `maxTrim` — **measured off the built graph, never derived**, because the curve arithmetic only holds where one of the two lines at a crossing bows. Gate on `maxStreetTurnDeg < 31.79` (past that a waypoint stops mitring and grows an intersection deck); `maxTurnDeg` alone would gate on an authored highway corner, which is what `maxTurnRoute` is there to expose. `curvedEdges === 0` means the lattice quietly went straight |
| `world.venues` | `placed`, `enterable`, `shellTriangles` |
| `world.interiors` | `resident`, `triangles`, `drawCalls`, `builtTotal`, `evicted` |
| `world.npcs` | `simulated`, `rendered`, `drawCalls`, `triangles`, `tierCounts: [T0,T1,T2,T3]` |
| `world.critters` | `alive`, `birds`, `perched`, `butterflies`, `ground`, `flocks`, `drawCalls`, `triangles`, plus the §7.3.1 indoor-wildlife row below |
| `world.critters.indoors` | Worst count of ground critters or butterflies ever caught inside a building footprint. **Gates at 0.** A high-water mark, not a live count: anything found indoors is respawned on grass in the same frame, so a live count would read 0 one frame after a leak and a test would only catch the fault by sampling the single bad frame. Birds are excluded — `insideBuilding` is a 2D query and a bird cruising at 8 gu over a 6 gu shop is outdoors; perched birds are covered at the source instead. Read beside `spawnsBlocked` / `wanderBlocked`, which count the gate's refusals: **both at 0 in a built city means the gate is not wired**, not that the town is empty |
| `world.grass` | `instances`, `visibleTiles`, `drawCalls`, `triangles`, `density` |
| `world.sky` | `pmremRebuilds`, `sunElevation`, `hour` |
| `world.zoning` | `blocks`, `civic`, `commercial`, `residential`, `park`, `plots`, `commercialPlots`, `downgraded`, `violations`, `kerbBays`, `alleyBays`, `alleys`, `highwayVetoed`, `civicPromoted`, `highwayBlocked` — a pure function of the lattice, so it is published **beside** `world.city`, not inside it, and answers whether or not the kit models have streamed in |
| `world.city` | `scaleClamped`, `plotsUnfit`, `plotsSkipped`, `catalogMismatch`, `plots`, `venuesPlaced`, `venuesUnplaced`, `kitBuildings`, `minFrontage`, `tallest`, `roofClashes`, `wallClashes`, `surfaces`, `interiorTriangles`, `drawCalls` — what actually got **built**, as opposed to what the lattice zoned |
| `world.city.roofClashes` / `.wallClashes` | ART_BIBLE §7.4's two "0" rows, made machine-checkable. `roofClashes` counts kit buildings within 20 gu sharing a roof colour; `wallClashes` counts lattice-adjacent blocks sharing a wall colour. **Both gate at 0.** A screenshot cannot audit this — the offending pair is usually two streets apart in frame or off-camera entirely |
| `world.city.surfaces` | Per kit (`suburban`, `commercial`): `{roof, wall, plain}` vertex counts from the bake-time atlas-cell classifier in `KitSurfaces.ts`. `roof` and `wall` MUST both be **well over zero on both kits**. A kit whose wall under-classifies still renders — in the flat atlas colour — so it fails as a *tuning* bug rather than a crash, and only this counter tells the two apart. The commercial kit bands its elevations across two atlas cells, which is why the classifier keeps up to two wall cells above a 20 % area share |
| `physics` | `stepIndex`, `substepsLastFrame`, `grounded`, `verticalVelocity`, `stepUps`, `colliders`, `queries` |
| `world.ready` | unchanged — but see 5.4 |

Rule: a system that cannot be attributed in `renderer.calls` / `renderer.triangles` via its
own diagnostics row MUST NOT ship. Regressions get **flagged**, never absorbed.

### 5.4 Harness gaps that MUST be closed

1. `scripts/inspect-threejs-canvas.mjs` waits on `networkidle` plus a fixed `--wait` and
   **never awaits `diagnostics.world.ready`** — a half-streamed world passes today. Add
   `--await-world` and make it the default.
2. `tests/bot-playtest.template.ts` is still tuned to the deleted 22×14 arena; its
   `scoreAfter > scoreBefore` assertion would fail today. Promote it to a real spec or
   delete it. A template that cannot run is not coverage.
3. `desktop-chrome` has no `channel` and runs on SwiftShader — **FPS evidence from the
   Playwright suite is invalid** and MUST NOT be quoted as a performance result. Frame-rate
   claims come from a real GPU run or not at all.
4. Re-derive the mobile 150-call budget (§6) before roads + NPCs + grass land.

---

## 6. Performance Budget

Budgets are per-frame totals from `__THREE_GAME_DIAGNOSTICS__.renderer`. Every agent is
allocated a row and owns its regression.

### 6.1 Desktop (1280 × 800, `maxDpr` 2, shadow map 2048, `SHADOW_RADIUS` 44)

| System | Draw calls | Triangles |
|---|---:|---:|
| Terrain heightfield | 1 | 32,768 |
| Stylized sky dome | 1 | 12 |
| Road + curb ribbons | 3 | 24,000 |
| Sidewalk ribbons | 2 | 12,000 |
| Road markings (one merged paint mesh) | 1 | 6,000 |
| Grass rings 0–1 (blades) | 12 | 110,000 |
| Grass ring 2 (cards) + flowers | 8 | 26,000 |
| Nature scatter chunks (visible ~10 of 64) | 10 | 120,000 |
| City buildings (merged per block) | 12 | 95,000 |
| Procedural venue shells | 4 | 22,000 |
| Interiors resident (≤ 3) + ceilings | 6 | 12,000 |
| Street furniture, signs, signals | 6 | 14,000 |
| NPCs (3 instanced LODs + 2 outlines — see note) | 14 | 22,000 |
| Critters | 6 | 4,000 |
| Player + companion (+ outlines) | 4 | 6,000 |
| Pickups / world markers | 2 | 1,200 |
| Farm structures | 3 | 12,000 |
| **Opaque total** | **95** | **518,980** |
| Shadow pass — terrain | 1 | 32,768 |
| Shadow pass — scatter in radius | 5 | 50,000 |
| Shadow pass — buildings in radius | 6 | 48,000 |
| Shadow pass — venue shells in radius | 2 | 11,000 |
| Shadow pass — furniture / signs | 3 | 7,000 |
| Shadow pass — NPCs T0/T1 | 6 | 12,000 |
| Shadow pass — player + companion | 2 | 4,000 |
| Shadow pass — farm structures | 2 | 8,000 |
| **Shadow total** (grass, sky, roads and paint excluded) | **27** | **172,768** |
| **FRAME TOTAL** | **122** | **691,748** |
| **GATE** | **≤ 140** | **≤ 750,000** |

Also gated: `geometries ≤ 260`, `textures ≤ 55`.

**NPC row note.** The crowd is three `InstancedMesh` LOD batches (one shared geometry
each; all per-character variation rides on instance attributes), plus a `BackSide`
inverted-hull outline on LOD0 and LOD1 — five draw calls when every tier is occupied,
against an allocation of 14. Measured cost per instance: **LOD0 703 tris, LOD1 246,
LOD2 112**. Saturating every capacity at once (8 + 16 + 18 desktop, outlines doubling
LOD0/LOD1) is 21,136 triangles, inside the 22,000 allocation. Mobile drops outlines and
halves the capacities: 4 + 10 + 8 → 5,344 triangles across 3 calls.

### 6.2 Mobile (`--mobile`, `maxDpr` 2, density 0.45, ring radii × 0.6, outlines off, shadow map 1024, shadow radius 30, NPC budget 16, interiors ≤ 1)

| System | Draw calls | Triangles |
|---|---:|---:|
| Terrain heightfield | 1 | 32,768 |
| Stylized sky dome | 1 | 12 |
| Roads + curbs + sidewalks + paint | 3 | 20,000 |
| Grass ring 0 (blades) | 5 | 30,000 |
| Grass ring 1 (cards) | 4 | 8,000 |
| Nature scatter chunks | 5 | 45,000 |
| City buildings | 8 | 44,000 |
| Procedural venue shells | 3 | 12,000 |
| Interior resident (≤ 1) | 2 | 4,000 |
| Street furniture, signs, signals | 4 | 6,000 |
| NPCs (no outlines, no accessories) | 6 | 9,000 |
| Critters | 3 | 1,600 |
| Player + companion | 2 | 4,000 |
| Pickups | 1 | 600 |
| Farm structures | 2 | 6,000 |
| **Opaque total** | **50** | **222,980** |
| Shadow pass (terrain, buildings, shells, hero, NPC T0 only) | 9 | 63,768 |
| **FRAME TOTAL** | **59** | **286,748** |
| **GATE** | **≤ 90** | **≤ 300,000** |

Also gated: `geometries ≤ 200`, `textures ≤ 40`.

### 6.3 Budget rules

1. **No single system may exceed 25% of the frame triangle budget.** (Worst case today:
   nature scatter at 170,000 / 691,748 = 24.6%.)
2. Frame rate: **60 fps desktop, 30 fps mobile.** Measured on real hardware only (§5.4.3).
3. Grass `castShadow` MUST be `false`. A 2048 cascade over 44 units cannot resolve a 6 cm
   blade; it produces noise, not shadow. `receiveShadow` MUST be `true`.
4. Grass MUST NOT use `transparent: true`. Blades are solid geometry (no alphaTest, no
   blend, no sort); clump cards use `alphaTest 0.35` with `alphaToCoverage = true`.
5. Instancing choice: `InstancedBufferGeometry` + packed attributes (32 B/instance), not
   `InstancedMesh` (64 B + matrix decompose). Manual `boundingSphere` is mandatory or
   culling breaks.
6. NPCs MUST be `InstancedMesh` per `archetypeKey` per LOD with vertex-shader animation
   (per-instance `aPhase`, `aSpeed`, `aGait` + a `partId` vertex attribute). A naive
   `ChibiRig` per NPC is ~40 draw calls and is banned.
7. Every merged batch MUST have `matrixAutoUpdate = false`.
8. If a change pushes a row over budget, the owning agent either reclaims it inside their
   own row or negotiates with `H` **before** landing. Absorbing another system's headroom
   silently is a rejected change.

---

## 7. Module Architecture and File Ownership

### 7.1 Target file tree

```
src/
  core/
    InputController.ts        input, touch sticks, jump binding          [H]
    Loop.ts                   rAF loop                                   [H]
    Renderer.ts               renderer, tone mapping, DPR                [H]
    types.ts          NEW     shared Vec2/Rng/GameSystem/FrameContext    [H]
  game/
    Game.ts                   system registry + hooks + diagnostics ONLY [H]
    SystemRegistry.ts NEW     register/update/dispose/diagnostics        [H]
  characters/
    CharacterRig.ts           the IP seam; ChibiSpec, ChibiRig           [C]
    plushieGeometry.ts        lumpy displaced primitives                 [C]
    NpcAppearance.ts  NEW     species/palette/accessory generator        [N]
  entities/
    Player.ts                 intent -> CharacterController              [P]
    Companion.ts              spring follow -> CharacterController       [P]
    Pickup.ts                 becomes a TriggerVolume client             [P]
    Npc.ts            NEW     one agent: brain + instance slot           [N]
    Critter.ts        NEW     birds, butterflies, fish, ground critters  [N]
    Bird.ts           NEW     flock member                               [N]
  physics/
    CharacterController.ts NEW kinematic capsule motor                   [P]
    ColliderWorld.ts   NEW    baked uniform grid, boxes + cylinders      [P]
  systems/
    CameraRig.ts              chase camera                               [H]
    CollisionSystem.ts        generic trigger dispatch                   [P]
    NpcDirector.ts    NEW     population, schedules, tiering             [N]
    Steering.ts       NEW     path following + local avoidance           [N]
    CritterSystem.ts  NEW     flocks, perches, spawn annulus             [N]
    AudioSystem.ts / DebugTools.ts / Hud.ts                              [H]
  world/
    worldMap.ts               heights, masks, seeds; re-exports roads    [R]
    seeds.ts          NEW     central seed-offset registry               [H]
    RoadNetwork.ts    NEW     graph, profiles, sidewalk graph            [R]
    RoadMesh.ts       NEW     lofted ribbons, curbs, sidewalks, paint    [R]
    RoadSigns.ts      NEW     signals, signs, street furniture placement [R]
    Terrain.ts                splat heightfield + cute grade             [G]
    GrassField.ts     NEW     instanced blades + clump cards             [G]
    Sky.ts                    StylizedSky (three Sky.js + PMREM)         [G]
    ScatterField.ts           nature scatter; tufts reduced              [G]
    CityDistrict.ts           block placer -> PlacedBuilding[]           [C]
    BuildingCatalog.ts NEW    kit model metadata: doors, storeys, type   [C]
    VenueCatalogue.ts NEW     named venues, shells, anchors              [C]
    interior/
      primitives.ts   NEW     chamferBox/roundedBox/cyl/dome/lathe       [C]
      InteriorKit.ts  NEW     furniture pieces, sets, layout algorithm   [C]
    AssetLibrary.ts           GLB -> baked geometry batching             [G]
    FarmStructures.ts         barns, silos, windmills                    [G]
    World.ts                  owns and adopts every world builder        [H]
  vite-env.d.ts               diagnostics + hooks mirror                 [H]
docs/
  WORLD_STANDARDS.md          this file                                  [all, by PR]
```

### 7.2 Shared types (`src/core/types.ts`) — every seam below depends on these

```ts
import type * as THREE from 'three';

export type Vec2 = { x: number; z: number };
export type Rng = () => number;
export type ActorId = number;
export type VenueId = string;
export type SeedStream = 'scatter' | 'city' | 'farm' | 'roads' | 'venues'
  | 'interiors' | 'npcs' | 'critters' | 'grass' | 'birds';

export interface Bounds2 { minX: number; minZ: number; maxX: number; maxZ: number }

export interface WorldClock {
  readonly hour: number;          // 0..24, continuous
  setHour(hour: number): void;
}

export interface FrameContext {
  readonly dt: number;            // render delta, seconds
  readonly elapsed: number;
  readonly clock: WorldClock;
  readonly playerPosition: THREE.Vector3;
  readonly playerVelocity: THREE.Vector3;
  readonly camera: THREE.PerspectiveCamera;
  readonly reducedMotion: boolean;
  readonly paused: boolean;
}

/** Everything registered with SystemRegistry implements this. No exceptions. */
export interface GameSystem<D = unknown> {
  readonly id: string;
  update(ctx: FrameContext): void;
  diagnostics(): D;
  dispose(): void;
}

/** Ground height sampler; ALWAYS the same function the terrain mesh is built from. */
export type GroundSampler = (x: number, z: number) => number;
```

```ts
// src/world/seeds.ts — the ONLY place a seed offset may be written.
export const SEED_OFFSET: Readonly<Record<SeedStream, number>> = {
  scatter: 0, city: 3301, farm: 7717, roads: 5101, venues: 9109,
  interiors: 11311, npcs: 13513, critters: 15715, grass: 17917, birds: 19919,
};
export function streamSeed(stream: SeedStream, salt = 0): number;
export function streamRng(stream: SeedStream, salt = 0): Rng;
```

### 7.3 Public API seams — CONTRACT

Parallel agents implement against these signatures. They are complete and mutually
consistent. Changing one requires updating this file in the same commit.

#### `src/world/RoadNetwork.ts` — owner **R**

```ts
import type { Rng, Vec2, Bounds2 } from '../core/types';

export type RoadClass = 'highway' | 'arterial' | 'street' | 'lane' | 'path';
export type BandKind = 'verge' | 'sidewalk' | 'curb' | 'gutter' | 'parking'
  | 'travel' | 'median' | 'shoulder';
export type Surface = 'asphalt' | 'concrete' | 'gravel' | 'grass';

export interface ProfileBand {
  readonly kind: BandKind;
  readonly width: number;          // world units, §2.2
  readonly surface: Surface;
  readonly heightOffset: number;   // 0 road, +0.15 sidewalk (§1.6)
}

export interface MarkingPlan {
  readonly centreLine: 'none' | 'double-yellow-solid' | 'single-white-dashed';
  readonly laneLine: 'none' | 'white-dashed';
  readonly edgeLine: boolean;
  readonly parkingTicks: boolean;
}

export interface RoadProfile {
  readonly id: RoadClass;
  readonly bands: readonly ProfileBand[];   // left verge -> right verge, ordered
  readonly carriageway: number;             // 10.80 | 15.00 | 6.40
  readonly rightOfWay: number;              // 16.80 | 25.00 | 18.00 | 8.00 | 2.60
  readonly curbHeight: number;              // 0.15 or 0
  readonly travelLanes: number;
  readonly markings: MarkingPlan;
  readonly speedLimit: number;              // m/s, §2.2
}

export type NodeControl = 'none' | 'stop' | 'signal';

export interface RoadNode {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly cornerRadius: number;            // 3.00 (§2.5)
  readonly approaches: readonly number[];   // edge ids
  readonly control: NodeControl;
  /** Deterministic phase offset in seconds, derived from id; drives signals + NPCs. */
  readonly signalOffset: number;
}

export interface RoadEdge {
  readonly id: number;
  readonly a: number;                       // node id
  readonly b: number;                       // node id
  readonly points: Float32Array;            // x,z pairs, already trimmed to node radii
  readonly profile: RoadClass;
  readonly length: number;                  // arc length in world units
}

export interface Crosswalk {
  readonly node: number;
  readonly edge: number;                    // the approach it crosses
  readonly centre: Vec2;
  readonly tangent: Vec2;                   // along the crossing
  readonly width: number;                   // = carriageway
  readonly depth: number;                   // 3.60
}

export interface FurnitureSlot {
  readonly edge: number;
  readonly t: number;                       // 0..1 along the edge
  readonly side: -1 | 1;
  readonly position: Vec2;                  // already offset from the curb face
  readonly yaw: number;                     // faces the carriageway
  readonly zone: 'furniture' | 'frontage' | 'gutter' | 'parking';
}

export interface SidewalkGraph {
  readonly nodes: Float32Array;             // x,z pairs, on the through-zone centre line
  readonly edges: Int32Array;
  readonly offsets: Int32Array;             // CSR adjacency
  nearestNode(x: number, z: number): number;
  path(from: number, to: number, out: Int32Array): number;   // A*, LRU-cached by (from,to)
  crosswalkPenalty(edgeIndex: number, signalPhase: number): number;
}

export interface RoadNetwork {
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  readonly bounds: Bounds2;
  profile(cls: RoadClass): RoadProfile;
  /** Distance to the nearest carriageway CENTRE LINE. MUST NOT call heightAt(). */
  distanceTo(x: number, z: number): number;
  /** 0..1 paved mask, feathered; drives the terrain splat asphalt channel. */
  maskAt(x: number, z: number): number;
  classAt(x: number, z: number): RoadClass | null;
  sample(edge: number, t: number, out: Vec2): { tangentX: number; tangentZ: number };
  offsetPoint(edge: number, t: number, lateral: number, out: Vec2): void;
  nearestEdge(x: number, z: number): { edge: number; t: number; lateral: number };
  crosswalks(): readonly Crosswalk[];
  furnitureSlots(): readonly FurnitureSlot[];
  sidewalkGraph(): SidewalkGraph;
  /** Seconds-based phase for a node: 0..1 within the 19 s cycle (§2.6). */
  signalPhase(node: number, elapsed: number): number;
}

export function buildRoadNetwork(rng: Rng): RoadNetwork;

/** worldMap.ts re-exports these two UNCHANGED so all six existing consumers compile. */
export function roadDistanceAt(x: number, z: number): number;
export function roadMaskAt(x: number, z: number): number;
```

> **Invariant (breaking it deadlocks the world build):** `roadDistanceAt` MUST NOT depend on
> `heightAt`, because `heightAt` calls `roadDistanceAt` (`worldMap.ts:238`). Road ribbons
> sample height; height never samples road geometry.

#### `src/world/RoadMesh.ts` — owner **R**

```ts
import type * as THREE from 'three';
import type { GroundSampler } from '../core/types';
import type { RoadNetwork } from './RoadNetwork';
import type { AssetLibrary } from './AssetLibrary';
import type { Collider } from '../physics/ColliderWorld';
import type { PerchRegistry } from '../systems/CritterSystem';

export interface RoadMeshOutput {
  readonly group: THREE.Group;
  readonly meshes: THREE.Mesh[];   // [asphalt, curb, sidewalk, paint] merged, 4 base calls
  readonly colliders: Collider[];  // curb faces only; the carriageway is walkable
  readonly triangles: number;
  readonly drawCalls: number;
}

export interface RoadMeshOptions {
  readonly ground: GroundSampler;
  readonly perches: PerchRegistry;
  /** Paint elevation above the asphalt ribbon. MUST be 0.012 (§1.6). */
  readonly paintOffset?: number;
}

export function buildRoadMesh(
  network: RoadNetwork,
  library: AssetLibrary,
  options: RoadMeshOptions,
): RoadMeshOutput;
```

#### `src/world/RoadSigns.ts` — owner **R**

```ts
import type * as THREE from 'three';
import type { Vec2 } from '../core/types';
import type { Collider } from '../physics/ColliderWorld';
import type { AssetLibrary } from './AssetLibrary';
import type { RoadNetwork } from './RoadNetwork';
import type { RoadMeshOptions } from './RoadMesh';

export interface SignalAssembly {
  readonly node: number;
  readonly approach: number;
  readonly position: Vec2;
  readonly yaw: number;
  readonly armReach: number;       // 6.40
  readonly vehicleHeadY: number;   // 4.50
  readonly pedHeadY: number;       // 2.40
}

export interface RoadSignsOutput {
  readonly group: THREE.Group;
  readonly meshes: THREE.Mesh[];
  readonly colliders: Collider[];
  readonly signals: readonly SignalAssembly[];
  readonly triangles: number;
  /** Per-frame: swaps the emissive lens on active signal heads. Cheap, no rebuild. */
  update(elapsed: number): void;
}

export function buildRoadSigns(
  network: RoadNetwork,
  library: AssetLibrary,
  options: RoadMeshOptions,
): RoadSignsOutput;
```

#### `src/physics/ColliderWorld.ts` — owner **P**

```ts
import type { GroundSampler, VenueId, ActorId } from '../core/types';

export const enum ColliderFlag {
  Solid = 1, Floor = 2, Ceiling = 4, NoTerrain = 8, OneWay = 16, Interior = 32,
}

export type Collider =
  | { kind: 'box'; cx: number; cy: number; cz: number;
      hx: number; hy: number; hz: number; yaw: number; flags: number }
  | { kind: 'cylinder'; cx: number; cy: number; cz: number;
      radius: number; height: number; flags: number };

export interface TriggerVolume {
  readonly id: string;
  readonly box: Extract<Collider, { kind: 'box' }>;
  readonly venue?: VenueId;
  onEnter?(actor: ActorId): void;
  onExit?(actor: ActorId): void;
}

export interface GroundInfo {
  grounded: boolean;
  normalY: number;
  height: number;
  surface: 'terrain' | 'floor' | 'road';
}

export interface ColliderWorld {
  addStatic(c: Collider): number;
  addTrigger(t: TriggerVolume): number;
  /** Splits a wall run into gap-separated boxes; `doors` are {t, width} along the run. */
  addWallWithDoors(
    x0: number, z0: number, x1: number, z1: number,
    height: number, thickness: number,
    doors: readonly { t: number; width: number }[],
    flags?: number,
  ): number[];
  remove(handle: number): void;
  /** Uniform grid, 8.00 cells, Int32Array buckets + stamp dedupe. Call once. */
  bake(): void;
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array): number;
  floorHeight(x: number, z: number, fromY: number): GroundInfo;
  raycastDown(x: number, z: number, fromY: number, maxDist: number): number;
  updateTriggers(actor: ActorId, x: number, y: number, z: number): void;
  readonly diagnostics: { colliders: number; triggers: number; queries: number };
}

export function createColliderWorld(ground: GroundSampler): ColliderWorld;
```

#### `src/physics/CharacterController.ts` — owner **P**

```ts
import type * as THREE from 'three';
import type { ColliderWorld, GroundInfo } from './ColliderWorld';

export interface CharacterMotorConfig {
  capsuleRadius: number;      // 0.55 player / 0.61 companion (§1.5)
  capsuleHeight: number;      // 1.37 / 1.49
  skin: number;               // 0.02
  walkSpeed: number;          // 5.20 (retuned 2026-08-13; was 4.20)
  runSpeed: number;           // 9.00 (retuned 2026-08-13; was 7.00)
  groundAccel: number;        // 52
  groundDecel: number;        // 42
  airAccel: number;           // 14
  airControl: number;         // 0.55
  jumpHeight: number;         // 2.24
  jumpApexTime: number;       // 0.42  -> gravity and launch velocity are DERIVED
  fallMultiplier: number;     // 1.6
  lowJumpMultiplier: number;  // 2.4
  terminalVelocity: number;   // 32
  coyoteTime: number;         // 0.12
  jumpBuffer: number;         // 0.14
  airJumps: number;           // 1 (0 for NPCs); mid-air jumps, instant, reset on grounding
  groundSnapDistance: number; // 0.35
  slopeLimitDeg: number;      // 46
  slideAccel: number;         // 0.85
  stepHeight: number;         // 0.35
  maxDepenetration: number;   // 0.50
  depenetrationIterations: number; // 4
}

export const PLAYER_MOTOR: Readonly<CharacterMotorConfig>;
export const COMPANION_MOTOR: Readonly<CharacterMotorConfig>;
export const NPC_MOTOR: Readonly<CharacterMotorConfig>;   // no jump, no step-up

export interface MotorIntent {
  move: { x: number; z: number };   // world-space, length <= 1
  jumpPressed: boolean;
  jumpHeld: boolean;
  run: boolean;
}

export interface KinematicController {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly ground: Readonly<GroundInfo>;
  readonly stepIndex: number;
  /** Fixed 1/120 s. Accumulation and the <=5 substep cap live in the caller. */
  step(fixedDt: number, intent: MotorIntent): void;
  /** Render pose: lerp(prev, cur, alpha). Never read `position` directly for rendering. */
  interpolated(alpha: number, out: THREE.Vector3): void;
  teleport(x: number, y: number, z: number): void;
}

export function createController(
  world: ColliderWorld,
  config: CharacterMotorConfig,
): KinematicController;
```

#### `src/world/VenueCatalogue.ts` — owner **C**

```ts
import type * as THREE from 'three';
import type { Rng, VenueId, Vec2 } from '../core/types';
import type { Collider } from '../physics/ColliderWorld';
import type { ModelAsset, AssetLibrary } from './AssetLibrary';

export type VenueKind =
  | 'bakery' | 'clinic' | 'school' | 'cafe' | 'library' | 'post' | 'fire' | 'police'
  | 'grocer' | 'florist' | 'icecream' | 'toys' | 'bank' | 'station' | 'townhall'
  | 'pavilion' | 'gym' | 'music' | 'petshop' | 'home' | 'apartment';

export type ShellSource = 'procedural' | 'kenney-dressed';

export interface Opening {
  readonly wall: 0 | 1 | 2 | 3;   // 0 = front (faces the street)
  readonly t: number;             // 0..1 along the wall
  readonly width: number;         // MUST be >= 1.80 if `enterable` (§1.6)
  readonly height: number;        // 2.03 door head, 3.00 for a bay
  readonly kind: 'door' | 'bay' | 'shopfront' | 'window';
}

export interface VenueSpec {
  readonly id: VenueId;
  readonly kind: VenueKind;
  readonly displayName: string;
  readonly shell: ShellSource;
  /** Footprint in world units; multiples of 1.50, min 9.00 x 7.50 (§1.6). */
  readonly footprint: { width: number; depth: number };
  readonly storeys: number;              // storey pitch is ALWAYS 3.00
  readonly roof: 'gable' | 'hip' | 'flat' | 'mansard' | 'cone';
  readonly enterable: boolean;
  readonly openings: readonly Opening[];
  readonly palette: { body: string; trim: string; roof: string; accent: string };
  readonly signage: { fascia: string; blade: boolean; awning: boolean };
  readonly interiorSet: string;          // key into InteriorKit.sets
  readonly npcRoles: readonly string[];
}

export interface AnchorPoint {
  readonly id: string;
  readonly kind: 'bench' | 'counter' | 'desk' | 'queue' | 'easel' | 'door' | 'npcSpawn';
  readonly x: number; readonly y: number; readonly z: number;
  readonly yaw: number;
  readonly capacity: number;
}

export interface PlacedVenue {
  readonly spec: VenueSpec;
  readonly origin: Vec2;                 // floor centre, world space
  readonly yaw: number;                  // front wall faces the street
  readonly doorApron: { x: number; z: number; yaw: number };
  readonly roomBounds: THREE.Box3;       // local space, floor at y = 0
  readonly anchors: readonly AnchorPoint[];
  readonly colliders: readonly Collider[];
}

/** Emitted by CityDistrict for EVERY building, enterable or not. */
export interface PlacedBuilding {
  readonly id: string;
  readonly kit: 'suburban' | 'commercial' | 'procedural';
  readonly modelId: string | null;
  readonly kind: VenueKind | 'filler';
  readonly x: number; readonly z: number; readonly yaw: number;
  readonly scale: number;                // MUST be 7.50 unless cell-clamped
  readonly size: THREE.Vector3;          // world units after scale
  readonly door: { x: number; z: number; yaw: number; width: number } | null;
  readonly venue: VenueId | null;
}

export interface VenueRegistry {
  all(): readonly PlacedVenue[];
  byId(id: VenueId): PlacedVenue | null;
  nearest(x: number, z: number, kind?: VenueKind): PlacedVenue | null;
  anchors(id: VenueId): readonly AnchorPoint[];
}

export interface VenueShellOutput {
  readonly exterior: ModelAsset;
  readonly interiorShell: ModelAsset;    // inner wall faces + floor slab
  readonly ceiling: ModelAsset;          // separate so it can be hidden
  readonly colliders: readonly Collider[];
  readonly anchors: readonly AnchorPoint[];
  readonly triangles: number;            // 900 - 1900 per shell
}

export const VENUES: readonly VenueSpec[];
export function buildVenueShell(spec: VenueSpec, library: AssetLibrary): VenueShellOutput;
export function placeVenues(
  buildings: readonly PlacedBuilding[], rng: Rng,
): { registry: VenueRegistry; group: THREE.Group; triangles: number };
```

#### `src/world/interior/InteriorKit.ts` — owner **C**

```ts
import type * as THREE from 'three';
import type { Rng, VenueId } from '../../core/types';
import type { Collider } from '../../physics/ColliderWorld';
import type { PlacedVenue, AnchorPoint } from '../VenueCatalogue';

export type PieceId =
  | 'counter' | 'counterL' | 'displayCase' | 'register' | 'breadRack' | 'oven'
  | 'roundTable' | 'longTable' | 'chair' | 'stool' | 'booth' | 'shelf' | 'bookcase'
  | 'bed' | 'hospitalBed' | 'ivStand' | 'receptionDesk' | 'schoolDesk' | 'blackboard'
  | 'lockers' | 'sofa' | 'rug' | 'pottedPlant' | 'floorLamp' | 'pendantLamp'
  | 'wallArt' | 'wallClock' | 'fridge' | 'crate' | 'barrel' | 'coatRack'
  | 'publicBench' | 'vendingMachine' | 'piano' | 'gymRack' | 'kennel';

export interface PieceSpec {
  readonly id: PieceId;
  readonly size: { w: number; h: number; d: number };
  readonly triangles: number;
  readonly wall: 'back' | 'left' | 'right' | 'any' | 'island';
  readonly priority: number;
  readonly minCount: number;
  readonly maxCount: number;
  readonly topAnchor: boolean;
  readonly interactAnchor: AnchorPoint['kind'] | null;
}

export interface Placement {
  readonly piece: PieceId;
  readonly x: number; readonly y: number; readonly z: number;   // room-local
  readonly yaw: number;
  readonly color: string;
}

export interface RoomSpec {
  readonly venue: VenueId;
  readonly roomIndex: number;
  readonly width: number; readonly depth: number;
  readonly clearHeight: number;        // ALWAYS 2.70 (§1.6)
  readonly doorApron: { t: number; width: number };  // on wall 0
  readonly set: string;
}

export interface InteriorBuild {
  readonly venue: VenueId;
  readonly furniture: THREE.Mesh;      // ONE merged mesh, one draw call
  readonly ceiling: THREE.Mesh;
  readonly colliders: readonly Collider[];
  readonly anchors: readonly AnchorPoint[];
  readonly placements: readonly Placement[];
  readonly triangles: number;          // 2,200 - 4,500, target avg 3,500
}

/** PURE and SYNCHRONOUS. Same seed -> identical Placement[]. No loads, no async. */
export function layoutRoom(spec: RoomSpec, rng: Rng): Placement[];

export interface InteriorSystem {
  /** Build-on-approach at 14.00 from the door, release at 20.00. Cap: 3 resident. */
  update(playerX: number, playerZ: number): void;
  /** Force-build for captures; used by hooks.setState('bakery-interior'). */
  forceBuild(venue: VenueId): InteriorBuild;
  readonly diagnostics: {
    resident: number; triangles: number; drawCalls: number;
    builtTotal: number; evicted: number;
  };
  dispose(): void;
}

export function createInteriorSystem(
  scene: THREE.Group, venues: readonly PlacedVenue[],
): InteriorSystem;
```

#### `src/systems/NpcDirector.ts` (+ `entities/Npc.ts`, `characters/NpcAppearance.ts`) — owner **N**

> **Prerequisite edit (owner C, one line):** `ChibiSpec` is declared unexported at
> `CharacterRig.ts:25`. It MUST become `export type ChibiSpec` — `NpcAppearance.ts` imports
> it. This is the only change `N` needs inside `C`'s files; `C` lands it in L2.

```ts
import type * as THREE from 'three';
import type { Rng, VenueId, GameSystem } from '../core/types';
import type { SidewalkGraph, RoadNetwork } from '../world/RoadNetwork';
import type { VenueRegistry, AnchorPoint } from '../world/VenueCatalogue';
import type { ColliderWorld } from '../physics/ColliderWorld';
import type { ChibiSpec } from '../characters/CharacterRig';

export type Species = 'bear' | 'cat' | 'bunny' | 'panda' | 'duck' | 'frog'
  | 'fox' | 'hedgehog' | 'deer' | 'sheep' | 'otter' | 'pig';
export type EarShape = 'round' | 'tall' | 'droop' | 'tuft' | 'horn' | 'none';
export type MuzzleShape = 'none' | 'patch' | 'bill' | 'snoot' | 'wide';
export type EyeStyle = 'dot' | 'oval' | 'sleepy' | 'sparkle' | 'glasses';
export type Socket = 'head' | 'ear' | 'neck' | 'chest' | 'back' | 'hand' | 'waist';
export type AccessoryKind = 'chefHat' | 'beret' | 'capBackwards' | 'strawHat' | 'nurseCap'
  | 'scarf' | 'bowtie' | 'apron' | 'vest' | 'backpack' | 'satchel' | 'basket'
  | 'broom' | 'watering' | 'book' | 'balloon' | 'flowerCrown' | 'earringBell';

export interface NpcAppearance {
  species: Species; seed: number;
  sizeScale: number;                   // 0.82 - 1.18 of CHARACTER_HEIGHT 1.40
  bodyMass: number;                    // 0.90 - 1.25
  fur: string; accent: string; blush: string;
  ear: { shape: EarShape; scale: number; tilt: number; inner?: string };
  muzzle: { shape: MuzzleShape; color?: string };
  eye: { style: EyeStyle; spacing: number; size: number };
  mouth: 'open' | 'cat' | 'beak' | 'wide';
  accessories: { kind: AccessoryKind; socket: Socket; color: string }[];
}

export interface PaletteBook {
  readonly hues: readonly { fur: string; accent: string; blush: string }[];
  /** IP guard: Bubu (#fff8f0 + espresso ear) and Dudu (#c89878 + cream muzzle). */
  readonly reserved: readonly string[];
}

export function makeAppearance(seed: number, role: NpcRole, book: PaletteBook): NpcAppearance;
export function appearanceToChibiSpec(a: NpcAppearance): ChibiSpec;   // pure, testable
export function archetypeKey(a: NpcAppearance): string;               // geometry bucket key

export type NpcRole = 'baker' | 'nurse' | 'doctor' | 'teacher' | 'student' | 'shopkeep'
  | 'gardener' | 'postie' | 'cop' | 'busker' | 'toddler' | 'stroller' | 'jogger' | 'fisher';
export type Activity = 'work' | 'wander' | 'sit' | 'queue' | 'chat' | 'shop'
  | 'sleep' | 'play' | 'watch';

export interface ScheduleEntry {
  fromHour: number; toHour: number; activity: Activity; venue: VenueId; anchor?: string;
}

export interface NpcSpec {
  id: string; role: NpcRole;
  homeVenue: VenueId; workVenue: VenueId;
  appearance: NpcAppearance;
  schedule: readonly ScheduleEntry[];
  chattiness: number;                  // 0..1
  walkSpeed: number;                   // 1.4 - 2.2 m/s; NEVER above player walk 4.20
}

export interface AnchorHandle { readonly venue: VenueId; readonly index: number }
export interface AnchorRegistry {
  claim(kind: AnchorPoint['kind'], nearX: number, nearZ: number, npcId: string): AnchorHandle | null;
  release(handle: AnchorHandle): void;
}

export interface NpcSystem extends GameSystem<{
  simulated: number; rendered: number; drawCalls: number; triangles: number;
  tierCounts: [number, number, number, number];
}> {
  populate(rng: Rng, specs: readonly NpcSpec[]): void;
  /** Test hook: force the rendered budget for captures. */
  setRenderBudget(n: number): void;
}

export function createNpcSystem(options: {
  scene: THREE.Group;
  roads: RoadNetwork;
  nav: SidewalkGraph;
  venues: VenueRegistry;
  anchors: AnchorRegistry;
  colliders: ColliderWorld;
  rng: Rng;
}): NpcSystem;
```

**Tiering (mandatory):**

| Tier | Range | Brain Hz | Matrix upload | Outline | Accessories |
|---|---|---|---|---|---|
| T0 | < 12.00, on-screen | 60 | every step | yes | yes |
| T1 | 12.00 – 40.00 | 10 | 10 Hz | yes | ≤ 25.00 |
| T2 | 40.00 – 90.00 | 2 | 2 Hz | no | no |
| T3 | > 90.00 or off-screen | 0.5 | none (analytic path advance) | — | — |

Population: **90 simulated citywide**, **≤ 34 rendered desktop / ≤ 16 mobile**.

**IP guard — REVOKED (owner override, 2026-08-13):** Alan rescinded this rule; bears
and pandas in hero-family furs are wanted throughout the cast (see CLAUDE.md
"Character seam"). `PaletteBook.reserved` ships empty; the reroll machinery remains in
`makeAppearance` so a future reservation is a one-line change. The only surviving IP
rule is that the repo is never published publicly.

#### `src/systems/CritterSystem.ts` — owner **N**

```ts
import type * as THREE from 'three';
import type { Rng, GameSystem } from '../core/types';

export type CritterKind = 'songbird' | 'pigeon' | 'butterfly' | 'bee' | 'duck'
  | 'dragonfly' | 'cat' | 'bunny' | 'fish' | 'frog';
export type CritterRender = 'instancedWing' | 'instancedQuad' | 'chibiMicro';
export type PerchKind = 'branch' | 'fence' | 'roof' | 'lamp' | 'reed' | 'bench';

export interface BiomeWeights {
  meadow: number; city: number; field: number; water: number; forest: number; road: number;
}

export interface CritterSpec {
  kind: CritterKind; render: CritterRender;
  scale: number;                       // world units, tip to tail
  colors: readonly string[];
  flockSize: readonly [number, number];
  speed: number;                       // m/s
  scareRadius: number;                 // birds 5.00, butterflies 1.80, ducks 3.50
  biome: BiomeWeights;
}

export interface PerchRegistry {
  add(x: number, y: number, z: number, kind: PerchKind): number;
  query(x: number, z: number, radius: number, kind: PerchKind | null, out: Int32Array): number;
  claim(index: number, critter: number): boolean;
  release(index: number): void;
  readonly count: number;
}

export interface CritterSystem extends GameSystem<{
  alive: number; flocks: number; drawCalls: number; triangles: number;
}> {
  configure(specs: readonly CritterSpec[], rng: Rng): void;
  /** Jump/landing shockwave; also called on player sprint entry. */
  scare(x: number, y: number, z: number, radius: number): void;
}

export function createCritterSystem(options: {
  scene: THREE.Group; perches: PerchRegistry; rng: Rng;
}): CritterSystem;
```

**Motion policy:** the default is a **scripted, seeded Catmull-Rom spline flock** (one
leader, members at fixed polar offsets + low-amplitude fbm jitter) — O(n), deterministic,
and indistinguishable from flocking beyond 15.00. Only the single nearest flock
(≤ 24 birds, < 30.00) upgrades to real boids. Full boids everywhere is banned.

**Alarm rule (deliberately cute):** takeoff requires the player inside `scareRadius`
**and** closing velocity > 1.0 m/s. A slow approach lets a child get close.

Spawn annulus r ∈ [18.00, 55.00] around the player, despawn > 70.00. Per-kind caps:
birds 60, butterflies 40 desktop; halved on mobile. Spawn RNG is
`streamRng('critters', cellHash)` so a cell always yields the same critters.

##### 7.3.1 Wildlife stays outdoors — NORMATIVE

**No wild animal may be inside an interior space.** No butterfly in the town hall
lobby, no rabbit behind the bakery counter, no sparrow perched on a shop's
floorboards. This is a hard rule, not a tuning preference: the interiors are rooms
a child walks into, and an animal standing in one has walked through a wall to get
there. It gates at 0 and it is tested (`tests/critters.spec.ts`).

The predicate is `insideBuilding` (`world/BuildingFootprints.ts`) — the same
footprint registry the grass and scatter layers were given when blades were found
growing through the town hall floor. Using the one query means a rabbit and a blade
of grass agree on where the walls are; a second, private notion of "indoors" would
drift from it within a release.

Three places have to hold it, and all three are needed — the first two are the rule,
the third is the proof:

1. **Spawn.** Every candidate point is rejected if it is under a building. The splat
   mask is no substitute: the ground under the town hall is still painted grass,
   because the paint was laid before anything was built on it.
2. **Wander.** Gating the spawn alone is not enough — a rabbit ranges 12.00 from
   home and a butterfly 5.50, both further than the pavement is wide, so either
   walks in through the wall from a legal spot on the verge. Both the chosen target
   *and* each committed step are gated, because a straight line between two outdoor
   points can still clip a building's corner. A refused move folds back to `home`,
   which was chosen outdoors and is therefore always a legal retreat.
3. **Sweep.** Every frame, before the batch is written, anything found indoors is
   respawned and counted into `critters.indoors`. There is no way to *prove* a
   wander rule covers every path an animal can take, so the invariant is measured
   rather than trusted — and measured ahead of the draw, so a leak is never
   photographed.

Ground-dwelling and low-flying wildlife is bound by this. Birds in flight are not:
`insideBuilding` is a 2D query, so gating cruise altitude against it would ban
flying over the town. Perches are bound, because a perch is a place an animal
stands.

Any future wildlife — ducks on a pond, bees, fish, a district's signature animal —
inherits this rule the moment it is added. If a design genuinely wants an animal
indoors (a shop cat, a vet's patient, a caged bird), it is **not wildlife**: it is
a prop or an NPC, it is placed by the venue that owns the room, and it does not go
through `CritterSystem`.

#### `src/world/GrassField.ts` — owner **G**

```ts
import type * as THREE from 'three';
import type { Rng, GroundSampler, GameSystem } from '../core/types';
import type { GroundWeights } from './worldMap';

export interface GrassOptions {
  ground: GroundSampler;
  weightsAt: (x: number, z: number, out: GroundWeights) => GroundWeights;
  roadDistanceAt: (x: number, z: number) => number;
  rng: Rng;
  /** 1.0 desktop, 0.45 mobile; also driven by hooks.setDensity(). */
  density: number;
  tileSize: number;                    // 16.00
}

export interface GrassField extends GameSystem<{
  instances: number; visibleTiles: number; drawCalls: number;
  triangles: number; density: number;
}> {
  readonly group: THREE.Group;
  setDensity(density: number): void;
  setWind(dirX: number, dirZ: number, strength: number): void;
}

export function createGrassField(options: GrassOptions): GrassField;
```

**LOD rings (mandatory):**

| Ring | Camera distance | Instances per 16.00 tile | Geometry |
|---|---|---|---|
| 0 | < 26.00 | 2,400 | 5-triangle tapered blade, 0.18 – 0.34 tall |
| 1 | 26.00 – 56.00 | 900 | same blade, scale × 1.35 |
| 2 | 56.00 – 110.00 | 260 | 2-triangle clump card, `alphaTest 0.35` |
| 3 | > 110.00 | 0 | terrain shader only |

Mobile halves ring radii and instance counts. **`ScatterField`'s `tufts` layer
(`ScatterField.ts:231-247`) MUST be reduced to ≤ 25% of its current density** where
`GrassField` ring 0 or 1 is active — otherwise the ground is double-covered and both the
triangle budget and the visual read suffer.

#### `src/world/Sky.ts` — `StylizedSky` — owner **G**

```ts
import type * as THREE from 'three';
import type { WorldClock, GameSystem } from '../core/types';

export interface StylizedSkyOptions {
  turbidity: number;         // 2.6  — saturated cartoon blue
  rayleigh: number;          // 2.4
  mieCoefficient: number;    // 0.004
  mieDirectionalG: number;   // 0.75
  cloudCoverage: number;     // 0.42
  cloudDensity: number;      // 0.60
  cloudElevation: number;    // 0.35
  cloudScale: number;        // 0.00026
  cloudSpeed: number;        // 0.00003
  environmentIntensity: number;  // 0.95
  fogColor: number;          // 0xa8d8f0 (display sRGB)
  fogNear: number;           // 190
  fogFar: number;            // 620
  shadowRadius: number;      // 44
}

export interface StylizedSky extends GameSystem<{
  pmremRebuilds: number; sunElevation: number; hour: number;
}> {
  readonly sun: THREE.DirectionalLight;
  /** Keeps the shadow frustum on the player. */
  follow(focus: THREE.Vector3): void;
  setHour(hour: number): void;   // rebuilds PMREM only when the sun moves (~4 ms)
}

export function createStylizedSky(
  scene: THREE.Scene, renderer: THREE.WebGLRenderer,
  clock: WorldClock, options?: Partial<StylizedSkyOptions>,
): StylizedSky;
```

**Verified against the installed build:** `three/examples/jsm/objects/Sky.js` in r0.184
exposes `turbidity`, `rayleigh`, `mieCoefficient`, `mieDirectionalG`, `cloudScale`,
`cloudSpeed`, `cloudCoverage`, `cloudDensity`, `cloudElevation`, `showSunDisc`, `time` and
`sunPosition`. `THREE.NeutralToneMapping === 7` exists. `SkyMesh.js` is WebGPU-only and MUST
NOT be imported.

**PMREM procedure (mandatory order):** set `showSunDisc = 0` → `pmrem.fromScene(envScene,
0.04)` → restore `showSunDisc = 1` → add the sky to the main scene →
`scene.environment = texture`, `scene.environmentIntensity = 0.95`, `scene.background = null`
(the dome *is* the background). Baking with the sun disc visible produces PMREM fireflies.

**The Poly Haven HDRI is retired** from the render path. It stays logged in `ASSETS.md`;
it MUST NOT be deleted from the repo without an `ASSETS.md` update in the same commit.

### 7.4 Existing seams — preserve or migrate

| Seam | Status | Rule |
|---|---|---|
| `CharacterRig` interface | **Clean — the IP seam** | Gameplay MUST NOT reference character identity. Swap rigs, not entities. |
| `AssetLibrary` + `GeometryBatch` + `assetFromGeometry` | **Clean** | All procedural geometry MUST flow through `assetFromGeometry` so it costs no extra material. `CityDistrict` MUST gain a third `GeometryBatch('color')` per block for procedural dressing. |
| `World.adopt(group, colliders)` | **Clean** | Any builder returning `{group, colliders}` plugs in with 3 lines. |
| `worldMap.ts` | **Choke point — 5 importers** | Only `R` edits the road region. Lines 63-134 and 199-218 move to `RoadNetwork.ts`; `worldMap` re-exports `roadDistanceAt` / `roadMaskAt` unchanged so all six consumers compile untouched. |
| `Game.ts` | **God object — 5 edit sites per system** | Refactor to a `SystemRegistry`. After that, `Game.ts` contains no system logic. |
| `buildCity` | **150-line function; building identity does not survive placement** | MUST emit `PlacedBuilding[]` (§7.3) before any interior work begins. |
| `Pickup` / `CollisionSystem` | **Concrete coupling** | Replace with generic `TriggerVolume`. |
| `vite-env.d.ts` | **Hand-maintained mirror** | `H` is the sole owner; drift breaks `tsc` for everyone. |

### 7.5 Landing order and file ownership

**Two blocking landings. Single agent, sequential, no fan-out until both are green.**

- **L1 — Road extraction.** Move roads out of `worldMap.ts` into `RoadNetwork.ts` with
  re-exports. Unblocks R, C, G.
- **L2 — System registry + seeds.** `Game.ts` → `SystemRegistry`, plus `src/world/seeds.ts`.
  Unblocks N, P.

**Then, sole file ownership. An agent MUST NOT edit a file it does not own.**

| Agent | Owns (edit) | Adds | Desktop calls / tris | Mobile calls / tris |
|---|---|---|---|---|
| **R** Roads | `RoadNetwork.ts`, road region of `worldMap.ts` | `RoadMesh.ts`, `RoadSigns.ts` | 12 / 56,000 | 7 / 26,000 |
| **C** City / Venues / Interiors | `CityDistrict.ts` | `BuildingCatalog.ts`, `VenueCatalogue.ts`, `interior/*` | 22 / 129,000 | 13 / 60,000 |
| **P** Physics | `Player.ts`, `Companion.ts`, `CollisionSystem.ts`, `World.resolveCollisions` | `physics/CharacterController.ts`, `physics/ColliderWorld.ts` | 6 / 7,200 | 3 / 4,600 |
| **N** NPCs / Critters | — | `entities/Npc.ts`, `Critter.ts`, `Bird.ts`, `systems/NpcDirector.ts`, `Steering.ts`, `CritterSystem.ts`, `characters/NpcAppearance.ts` | 20 / 26,000 | 9 / 10,600 |
| **G** Graphics / Grass / Sky | `Terrain.ts`, `Sky.ts`, `ScatterField.ts` LAYERS, `AssetLibrary.ts`, `FarmStructures.ts` | `GrassField.ts` | 35 / 300,780 | 18 / 121,780 |
| **H** Harness | **sole owner** of `Game.ts`, `World.ts`, `vite-env.d.ts`, `core/*`, `tests/`, `scripts/`, `index.html`, `styles.css`, `seeds.ts` | new specs, `SystemRegistry.ts`, `core/types.ts` | 27 / 172,768 (shadow) | 9 / 63,768 |

Everyone else submits registration and diagnostics requests **to H**; H lands them. A
diagnostics field added without H is a merge conflict waiting in `vite-env.d.ts`.

**Known collision points to coordinate explicitly:** `ScatterField.ts:185-304` (R retunes
`roadDistance` thresholds while G retunes the same `weight()` bodies — G owns the file, R
files a request); `CityDistrict.ts:4` (imports both `CITY_STREETS` and `roadDistanceAt`);
seed offsets (a duplicated literal silently correlates two layers).

---

## 8. Agent Working Rules

### 8.1 The verification contract — what "done" means

A frontend change is **not done** until, on the dev server (`.claude/launch.json` →
`bubu-dudu-dev`, 127.0.0.1:5188, launched via the Browser pane, never raw Bash):

1. `npm run build` passes with **zero** TypeScript errors.
2. `npm run inspect:canvas -- --url http://127.0.0.1:5188 --await-world` reports a
   **non-blank canvas** with its metrics row (colour entropy, edge density, luminance
   contrast) in budget, at **desktop AND mobile** (`--mobile`).
3. `renderer.calls` and `renderer.triangles` are within the §6 gate for that viewport, and
   the agent's own row is within its allocation.
4. Browser console shows **zero errors and zero WebGL warnings**.
5. `npm test` passes (Playwright), including any new state added under §5.2.

**If any of these fail, report the actual output.** Never describe a change as complete on
the strength of the code alone.

### 8.2 Reporting rule

> **A change is reported with real command output, or it is not reported.**

- Paste the actual stdout of `npm run build` and `npm run inspect:canvas`, including the
  metrics row and the diagnostics line. Truncate the middle, never the verdict.
- Do not paraphrase a result. "Build passes" without output is not evidence.
- Do not claim an FPS number from the Playwright suite — `desktop-chrome` runs on
  SwiftShader (§5.4.3).
- If a change regresses a budget row, say so with the before/after numbers and flag it.
  Absorbing a regression silently is a rejected change.
- For reproducible captures, pass `--freeze` (engages the reduced-motion and
  screenshot-pause hooks). Continuous metrics are exact; small colour-bucket drift from the
  frozen animation phase is expected and is not a failure.

### 8.3 Determinism discipline

- `Math.random()` is banned in `src/`. Use `createSeededRandom` via `streamRng` (§5.1).
- Every new game state MUST be reachable via `hooks.setState(...)`. Silent no-op hooks
  produce flaky baselines and are banned.
- `hooks.setState` MUST throw on an unknown name.
- Keep `window.__THREE_GAME_DIAGNOSTICS__` current when adding a system (§5.3), and keep
  `WorldStats` / `publishDiagnostics` / `vite-env.d.ts` in sync in the **same commit**.

### 8.4 Asset provenance

- Every external asset (model, texture, HDRI, sound) MUST be logged in
  [ASSETS.md](../ASSETS.md) with source URL and licence **before** it enters the repo.
  CC0 preferred: Kenney, Quaternius, Poly Haven, ambientCG.
- Nothing with an unrecorded licence gets committed. No exceptions, no "temporary" files.
- Removing an asset from the render path does **not** remove its `ASSETS.md` row unless the
  file is deleted in the same commit.
- The Tripo / Gemini / ElevenLabs generator skills are wired but **dormant**: no API keys
  are set and the generators fall back procedurally. Agents MUST NOT add keys or generate
  paid assets without asking Alan.

### 8.5 IP constraint — read before touching art

"Bubu and Dudu" are existing characters owned by artist **Huang Xiao B (黄小B)**, actively
licensed and merchandised. On 2026-08-12 Alan explicitly asked for the rigs to be modelled
after the real characters, so `ChibiRig` intentionally resembles them. That makes the
publication constraint **HARD**:

- **This repo stays PRIVATE.** Never publish this project anywhere public — no public
  GitHub repo, no itch.io, no hosted URL, no store, no artifact link, no screenshot posted
  to a public channel. Until Alan resolves the IP question, the answer to "can we share
  this?" is **no**.
- **Never download, save, or commit reference images** of Bubu and Dudu. Studying the style
  and writing prose descriptions of it is fine. Copying image files into the repo is not.
  The rigs are 100% procedural (see `ASSETS.md`) and MUST stay that way.
- All character visuals live behind the `CharacterRig` interface. **Gameplay code MUST NOT
  reference character identity** — swap rigs, not entities. If the IP answer turns out to be
  "no", swapping in original characters must be a rig change only.
- NPC generation carries the same duty: `PaletteBook.reserved` (§7.3) exists so townsfolk
  can never accidentally be re-derived Bubus and Dudus.

### 8.6 Parallel-work discipline

- **Do not edit a file you do not own** (§7.5). If you need a change in someone else's file,
  file a request describing the exact edit; the owner lands it.
- Do not land against `main` while L1/L2 (§7.5) are in flight.
- Do not widen your triangle or draw-call allocation by taking another system's headroom.
- Do not add a dependency (physics engine, tween library, GUI framework) without recording
  the decision in this file first.
- When this document and reality disagree, fix the document in the same commit that fixes
  reality — a stale standard is worse than none.

---

*Sources reconciled: scale audit (`measure-glb.mjs`, `measure-rig.mjs`), street design
research (MUTCD Part 3, NACTO Urban Street Design Guide, GDCI Global Street Design Guide,
Seattle Streets Illustrated, WSDOT ADA Field Guide), codebase audit, systems design
(NPC/critter/physics), venue and interiors design, technical-art research (three r0.184
verified). Where reports conflicted, the scale audit's measurements decided, because they
are the only numbers in the set that were measured rather than proposed.*
