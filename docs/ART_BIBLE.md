# ART BIBLE — "Bubu and Dudu World"

**Status:** normative. This document outranks any individual agent's taste. If code and this
document disagree, the code is wrong — or this document gets amended first, in a commit, with
a reason. Numbers here are not suggestions; they are the contract that lets two agents working
independently produce one world.

**Scope:** look and feel only. Verification rules live in `CLAUDE.md`; layout data lives in
`src/world/worldMap.ts`. Nothing here overrides the verification contract — an art change is
still only "done" when the canvas inspector and the build agree.

---

## 0. The brief, restated

The owner's verdict on the current build, verbatim:

> "streets need to be well designed, with lanes, stripes, sidewalks and signals" · "buildings
> scales are wrong, too small for bubu and dudu" · "Buildings should have furniture according
> to the place, bakery, hospital, school, think of roblox" · "I am building a bubu and dudu
> roblox, has to look super cute well designed for kids but experienced adults on RPs too" ·
> "I need NPCs like the bear world" · "the grass looks too... idk ultrarealistic but we need
> hybrid of hyperrealistic and cute" · "think of physics too, make the sky blue, create animals
> birds, super cute characters" · **"this current map looks like North Korea"**

"North Korea" is the operative diagnosis. Decoded, it is six specific defects, and every
section below is aimed at one of them:

| # | Symptom | Root cause | Fixed in |
|---|---|---|---|
| 1 | Grey and drab | ACES tone mapping + photoscan albedo + `#bcd0e4` haze fog | §4, §5 |
| 2 | Over-wide empty roads | carriageway is 55% of the right-of-way, no paint, no furniture | §7, §8 |
| 3 | Buildings look toy-small | `BLOCK_SCALE 3.6` against a 1.83 gu hero | §3 |
| 4 | Lifeless | zero NPCs, zero signage, zero parked vehicles | §8 |
| 5 | Grass reads photoreal under toon characters | un-graded Poly Haven scan, no ground cover | §6 |
| 6 | Characters float on top of the scene | toon rig, PBR world, no shared grade | §4 |

---

## 1. One-line pitch and the three adjectives

> **A sunlit storybook town where two round bears live, built at picture-book scale, lit like a
> perfect afternoon, and detailed enough that an adult wants to stay in it.**

Every asset, shader, and placement decision must satisfy **all three** adjectives. Two out of
three is a fail, and each has a defined failure direction:

| Adjective | Means | Passes when | Fails toward |
|---|---|---|---|
| **Round** | No sharp corners, no thin geometry, everything has mass and a fillet | A 32 px black silhouette of the object is still recognisable and still reads soft | spiky, flat, architectural, "kit-bashed" |
| **Sunlit** | Saturated, warm, high-key; shadows are tinted and never black | The darkest pixel in a daylight screenshot is above L\* 30 and carries a violet-blue cast | grey, overcast, institutional, "North Korea" |
| **Lived-in** | Every view contains evidence of somebody | Any street screenshot passes the §8 checklist | empty, parade-ground, showroom |

The hybrid the owner asked for — "hyperrealistic and cute" — is resolved as:
**realistic light transport and texture detail, cartoon colour and cartoon form.** We keep PBR
response, normal maps, AO, IBL and soft shadows. We throw away photographic hue, photographic
saturation, photographic specular, and photographic silhouette. See §4.

---

## 2. Identity ledger (read before writing any character art)

**RESOLVED by Alan, 2026-08-12: "Bubu is the panda, period."** The canonical mapping is:

| Name | Species | Spec | Look |
|---|---|---|---|
| **Bubu** | panda | `BUBU_SPEC` | cream fur `#fff8f0`, espresso ears, bow tie, shoes |
| **Dudu** | bear | `DUDU_SPEC` | tan fur `#c89878`, muzzle patch, `scale: 1.09` — the *bigger* one |

The code was right all along; **no rename, ever** — `BUBU_SPEC`/`DUDU_SPEC` stay as they are,
matching `CLAUDE.md`. An earlier revision of this section read the style research as implying
the opposite mapping and proposed a swap; that proposal is void. Alan's ruling outranks any
external source. Write all art, dialogue, signage and NPC copy against this table.

---

## 3. Scale contract (fix this before anything else)

This is defect #3 and it silently poisons every other measurement, so it is settled here first
and everything downstream is expressed in these units.

**Unit definition.** `1 gu` (game unit) = the three.js world unit = one "Bubu metre". The rig's
design unit is head width = `1.00 gu`. Measured from the specs in `CharacterRig.ts`:

| Character | Computation | Height |
|---|---|---|
| Dudu (tan bear) | `(0.23 leg + 0.82 body + 0.80 head − 0.176 overlap) × 1.09` | **1.83 gu** |
| Bubu (cream panda) | `0.21 + 0.78 + 0.833 − 0.167` | **1.66 gu** |

> Note: these are hand-derived; the *measured* heights in `WORLD_STANDARDS.md` §1 (Bubu 1.37,
> Dudu 1.49 via `Box3` on the instantiated rigs) are normative where the two disagree.

**`H = 1.8 gu` is the hero-height design unit.** Every architectural number below carries an
`×H` column; if a new number's `×H` looks wrong next to its neighbours, the number is wrong.

The chibi transform: because these bodies are ~2.4 head-heights tall with wide shoulders and no
legs to speak of, a real-metre world reads as a cathedral. **Vertical dimensions get ×0.85 of
their human-scale ratio; lateral dimensions get ×1.35.** Doors get wider and barely shorter.
Corridors get much wider. Steps get shorter and deeper.

### 3.1 The table

| Quantity | Value (gu) | ×H | Note |
|---|---:|---:|---|
| Hero height (Dudu, the taller) | 1.83 | 1.00 | do not scale the rig; scale the world to it |
| Hero shoulder width | 1.05 | 0.58 | wide — all lateral clearances follow this |
| Eye height (camera interest line) | 1.35 | 0.74 | signage and shop windows aim here |
| Door clear opening | **2.80 h × 2.00 w** | 1.53 | storybook-generous, unmistakably a door |
| Ground-floor storey pitch | **5.00** | 2.73 | `CityDistrict.BLOCK_SCALE 3.6 → 5.0` |
| Upper storey pitch | 4.40 | 2.40 | |
| Interior clear ceiling | 4.20 | 2.29 | ceiling is a separate mesh (camera clipping) |
| Tower storey | — | — | `TOWER_SCALE 5.2 → 7.0` |
| 1-storey shop, ridge height | 8.00 | 4.4 | |
| 2-storey shop, ridge height | **12.40** | 6.8 | 5.0 + 4.4 + 3.0 roof |
| Civic landmark (clock tower, station) | 20–26 | 11–14 | 5–7 of these are visible from anywhere |
| Minimum building footprint | 10 × 10 | — | nothing smaller than this on a main street |
| Shopfront glazing top | 3.40 | 1.86 | |
| Sign band above glazing | 0.90 | 0.49 | every ground floor gets one |
| Step riser / tread | 0.22 / 0.60 | 0.12 / 0.33 | low and deep — stubby legs |
| Handrail height | 1.10 | 0.60 | |
| Bench seat height | 0.62 | 0.34 | |
| Counter height | 1.15 | 0.63 | chibi-reachable, reads as a counter |
| Table height / chair seat | 1.05 / 0.60 | 0.57 / 0.33 | |
| Prop oversizing factor | ×1.15–1.30 | — | mailboxes, hydrants, donuts, books, mugs |
| Chibi car: L × W × H | 5.50 × 2.60 × 2.20 | 1.20 h | 2 boxes + 4 fat round wheels, no more |

**Sanity check that must hold:** a 2-storey shop is 6.8× hero height where a real 2-storey shop
is 4.9× a human. That ~40% oversizing *is* the owner's "buildings too small" fix, and it is the
maximum. Beyond ~7.5×H the character starts reading as vermin rather than as a small person.

### 3.2 Street right-of-way

Current code: `CITY.streetHalfWidth 4.4` (8.8 gu of carriageway) + `CITY.sidewalkWidth 3.6`
→ 16.0 gu façade-to-façade, of which the carriageway is **55%**. That ratio is the parade
ground. The correction is *not* a narrower street — it is a re-split.

| Band | Value (gu) | ×H | Change |
|---|---:|---:|---|
| Travel lane | 3.60 | 1.97 | two of them |
| Gutter | 0.50 | 0.27 | each side, drains every 25 gu |
| **Carriageway total** | **8.20** | 4.5 | `streetHalfWidth 4.4 → 4.1` |
| Kerb height / top bullnose | 0.28 / 0.04 | 0.15 | vertical face, bullnose catches a highlight |
| Corner kerb radius | 3.00 | 1.6 | tight corners, short crossings |
| Sidewalk — frontage zone | 1.10 | 0.60 | door swing, A-boards, planters |
| Sidewalk — through zone | 2.00 | 1.10 | two chibis abreast, both directions |
| Sidewalk — furniture zone | 1.50 | 0.82 | trees, lamps, benches, hydrants, bins |
| **Sidewalk total, each side** | **4.60** | 2.5 | `sidewalkWidth 3.6 → 4.6` |
| **Right-of-way, façade to façade** | **17.40** | 9.5 | sidewalk **53%**, carriageway **47%** |
| Enclosure ratio vs. 2-storey façade | 1.40 : 1 | — | intimate but sunny; target 1.3–1.7 |
| Parking lane (main street only) | 2.90 | 1.6 | added outside the ROW above |
| Main avenue (plaza frontage only) | 4 lanes + 1.8 median | — | exactly one street in the town |

Consequence: buildable block interior becomes `32 − 2 × (4.1 + 4.6) = 14.6 gu`. Hero venues take
a whole block (`CELLS_PER_BLOCK = 1`, a 14.6 × 14.6 lot); filler blocks keep the 2×2 split.
Venues with a footprint over 14.6 on either axis (the school at 16×12, the station at 22×10,
the town hall at 18×14) take a double lot and suppress one street segment.

### 3.3 Markings

Real paint is 0.10–0.15 m wide and vanishes at chibi scale on a phone. **All marking widths are
multiplied ×2.0–2.5 from real.**

| Marking | Value (gu) | Rule |
|---|---:|---|
| Normal line width | 0.30 | |
| Wide line (edge, turn arrow) | 0.45 | |
| Broken lane line | 3.0 on / 5.0 off | 1:1.7 — denser than real, more rhythm |
| Centre line, two-way undivided | two 0.28 lines, 0.28 apart | double solid, on every main street |
| Edge line | 0.30, inset 0.20 from kerb | white |
| Crosswalk bars | 0.70 wide / 0.70 gap, 4.0 deep | 1:1 bar-to-gap is the iconic look |
| Stop bar | 0.70 wide, 1.40 behind the crosswalk | spans approach lanes only |
| Bike lane | 1.80 wide, Mint field | main street only |

**Paint colours are never `#FFFFFF` or `#FFFF00`.** Use Cloud Cream `#FFF8F0` and Butter Yellow
`#FFD866`; pure white blows out under a bright sky and reads as a decal.

**Intersection law:** all longitudinal markings terminate at the stop bar. **No lane lines and
no centre lines inside the intersection box.** This single rule is what makes an intersection
read as an intersection. Crosswalks on all four approaches; two kerb ramps per corner, one
aimed down each crossing, never one diagonal. At a T-junction the through-street's centre line
runs continuously across the stem's mouth — that asymmetry is what makes a T read as a T.

Markings are **geometry, not a texture mask**: quads at `+0.012 gu` above the road surface with
`polygonOffset`, all batched into one mesh, one draw call for the whole town's paint. Add
~0.02 gu of alpha fuzz at the edges so paint reads worn rather than printed.

---

## 4. Materials policy

### 4.1 The assignment rule

The rig uses `MeshToonMaterial` with a 3-step `DataTexture` ramp (`RedFormat`, `NearestFilter`,
176/220/255), `MeshBasicMaterial` faces, and `BackSide` espresso hulls. The world must speak the
same visual language **without going flat**, or the characters float on top of the scene
(defect #6).

| Surface class | Material | Roughness | Metalness | Why |
|---|---|---:|---:|---|
| Terrain, roads, sidewalks | `MeshStandardMaterial` + cute-grade | 0.78–0.92 | 0 | keep AO, normals, IBL |
| Building shells, trim | `MeshStandardMaterial` + cute-grade | 0.70–0.85 | 0 | |
| Interior furniture (vertex-coloured) | `MeshStandardMaterial` + cute-grade | 0.72–0.86 | 0 | rides `library.material('nature')` |
| Grass, foliage, ground cover | `MeshStandardMaterial` + wind patch | 0.90–0.98 | 0 | must receive the same sun |
| Painted metal (signals, hydrants, lamps) | `MeshStandardMaterial` + cute-grade | 0.45–0.60 | 0 | gloss comes from low roughness, never metalness |
| **Characters, NPCs, animals** | **`MeshToonMaterial`** (existing rig) | — | — | hero readability; the only toon class |
| Faces, decals, signage text, paint | `MeshBasicMaterial` | — | — | **never shade a sticker** |
| Water, shop glass | `MeshPhysicalMaterial` (`transmission`) | 0.05–0.20 | 0 | **≤ 3 meshes in the whole world** |

**Metalness is 0 everywhere except a chrome bell or a brass door plate.** Metal reads
photographic, and photographic is the enemy. Gloss is bought with roughness, not metalness.

### 4.2 The hybrid recipe — five moves, in order

This is the "hyperrealistic + cute" answer. Applied as one shared `onBeforeCompile` chunk
(`applyCuteGrade`) with `customProgramCacheKey` pinned to one string, so it costs one shader
program, not one per material.

| # | Move | Where | Numbers |
|---|---|---|---|
| 1 | **Keep the PBR response and the texture detail** | untouched | normals, AO, roughness maps all stay. This is the "hyperrealistic" half and it is *not* negotiable — flat colour is the other failure mode |
| 2 | **Grade hue and saturation** | `<map_fragment>`, HSV round-trip | pull natural-surface hue toward fresh green `h = 0.263`, `uHueBias 0.55`; `uSatBoost 1.45`, clamp saturation ≤ 0.92; lift crushed blacks (`smoothstep(0.02,1.0,v) * 0.94 + 0.10`) |
| 3 | **Flatten speculars** | after `<lights_physical_fragment>` | `material.specularColor *= mix(1.0, 0.18, grassWeight + soilWeight)`, `specularF90 *= mix(1.0, 0.35, grassWeight)`. Wet plasticky grass is the #1 photoscan tell |
| 4 | **Boost ambient bounce** | scene lighting | `environmentIntensity 0.72 → 0.95`, `HemisphereLight` sky `#DCECFF` / ground `#8FA858` at 0.25. Nothing in the world may go black in shadow |
| 5 | **Soft-posterize direct light only** | `<lights_fragment_end>` | 3-band smoothstep over `directDiffuse` luminance, `uToonMix 0.55`. Indirect stays smooth. Plus rim: `uRimColor #BFE4FF`, `uRimStrength 0.35`, `pow(1 - dot(N,V), 3)` |

Move 5 is the bridge to the rig. The world's direct light quantizes into roughly the same three
bands as the character's toon ramp, while its indirect light and specular stay continuous —
so the characters sit *in* the scene instead of on it, and the scene keeps its richness.

### 4.3 Tone mapping — the single biggest drab fix

```
renderer.toneMapping        = THREE.NeutralToneMapping   // = 7, verified present in r0.184.0
renderer.toneMappingExposure = 1.15                       // was ACESFilmic @ 1.05
```

ACES desaturates and yellow-shifts exactly the bright saturated greens and pinks this palette is
built from. Khronos PBR Neutral preserves hue and saturation through the highlight roll-off.
AgX desaturates harder still and is wrong here. **`ACESFilmicToneMapping` is banned in this
project.**

### 4.4 Outlines

The rig's espresso outline is the world's line language. Extend it to the world, but **never by
duplicating geometry** — a `BackSide` hull on the 64-merge `ScatterField` chunks would double
120 k triangles.

| Rule | Value |
|---|---|
| Technique | second `Mesh` reusing the *same* `BufferGeometry`, `side: BackSide`, normal-inflating vertex shader |
| Width | `n * uWidth * 0.0016 * -mv.z` → pixel-constant. `uWidth = 0.8` px, calibrated so the line matches `CharacterRig`'s fixed 0.02-world-unit hull at the hero camera's follow distance — **not** an independent 1.5–2.5 px target, which drew world geometry at roughly 3x Bubu and Dudu's own line weight |
| Colour | Espresso `#332621` for world geometry; per-object it may be the base albedo darkened 45% and hue-shifted warm. **Never `#000000`** |
| Range | enabled per chunk only inside **40 gu** of the camera. Off entirely on mobile |
| Excluded | terrain, roads, sidewalks, grass, sky. Outlining the ground makes a colouring book, not a world |

---

## 5. Sky and light

"Make the sky blue" is a literal instruction and the current HDRI does not satisfy it.

### 5.1 Drop the HDRI, use analytic sky

`three/addons/objects/Sky.js` in r0.184.0 ships Preetham **plus** built-in fbm clouds
(`cloudScale / cloudSpeed / cloudCoverage / cloudDensity / cloudElevation`, `showSunDisc`,
`time`) — verified present. That is the blue-sky-with-cute-clouds ask with zero download, zero
licence, zero 5 MB HDRI, and a runtime sun link. (`SkyMesh.js` is WebGPU-only — unusable.)

| Uniform | Value | Reason |
|---|---:|---|
| `turbidity` | 2.6 | clean air, saturated blue |
| `rayleigh` | 2.4 | strong blue, cartoon zenith |
| `mieCoefficient` | 0.004 | |
| `mieDirectionalG` | 0.75 | soft sun halo |
| `cloudCoverage` | 0.42 | fat cumulus, plenty of blue between |
| `cloudDensity` | 0.60 | |
| `cloudElevation` | 0.35 | |
| `cloudScale` | 0.00026 | |
| `cloudSpeed` | 0.00003 | visible drift over ~30 s, never distracting |

**IBL without an HDRI:** `PMREMGenerator.fromScene(envScene, 0.04)` over the sky dome. Set
`showSunDisc = 0` for the capture (the disc becomes PMREM fireflies), restore it after.
`scene.background = null` — the dome *is* the background. Rebuild only when the sun moves
(~4 ms); publish `sky.pmremRebuilds` in diagnostics so a per-frame rebuild regression is
visible instead of absorbed.

### 5.2 Sun and ambient

| Property | Value | Note |
|---|---|---|
| Sun direction | `(0.48, 0.68, 0.55).normalize()` | keep — ~43° elevation, the "perfect afternoon" angle. Never above 60° (flat, shadowless) or below 25° (long dramatic shadows, wrong mood) |
| Sun colour | `#FFF3D6` | keep. Warm key |
| Sun intensity | 2.5 | keep |
| `environmentIntensity` | **0.95** | was 0.72; the analytic sky is dimmer and bluer than the puresky |
| `HemisphereLight` | sky `#DCECFF`, ground `#8FA858`, intensity **0.25** | warm ground bounce; a green-grass bounce onto white fur is a cuteness multiplier |
| Ambient floor | nothing may render below **L\* 30** | if it does, raise hemisphere before touching exposure |

### 5.3 Shadows

| Property | Value | Change |
|---|---|---|
| `shadowMap.type` | `PCFSoftShadowMap` | was `PCFShadowMap` — hard edges are defect #1's accomplice |
| `mapSize` | 2048 (desktop) / 1024 (mobile) | |
| `SHADOW_RADIUS` | **44** | was 58 → texel 4.3 cm becomes 2.1 cm at character scale |
| `bias` / `normalBias` | −0.0004 / 0.06 | keep, plus the existing texel snapping |
| Shadow darkness | capped ~0.55 | never full black |
| Shadow tint | Shadow Violet `#8FA0C8`, multiply @ 0.25 | shadows are *tinted*, not darkened |
| Grass `castShadow` | **false** | a 2048² cascade over 44 gu cannot resolve a 6 cm blade — it produces noise, not shadow |
| Contact shadows | none hard-edged | |

### 5.4 Fog

**r184 detail that will bite you:** `fog_fragment` runs *after* `tonemapping_fragment` and
`colorspace_fragment`, so `fog.color` is in **display sRGB**. Pick it to match the on-screen
horizon pixel, not the linear sky value.

```
scene.fog = new THREE.Fog(0xA8D8F0, 190, 620);   // was 0xbcd0e4, 150, 470
```

Near goes 150 → **190** and far 470 → **620** so the far treeline keeps its saturation instead
of dissolving into haze at mid-distance. `#bcd0e4` is a desaturated grey-blue and is a direct
contributor to defect #1 — it is banned. At low sun angles, lerp fog toward `#F2D9B0`.

### 5.5 Time of day

Ship **one** default: noon-bright. Author two more as pure uniform sets (sun direction, sun
colour, fog colour, sky turbidity/rayleigh, window emissive) so a time-of-day switch is data,
not code.

| Preset | Sun elevation | Sun colour | Fog | Notes |
|---|---:|---|---|---|
| **Noon** (default, all baselines) | 43° | `#FFF3D6` | `#A8D8F0` | the only preset screenshots are taken in |
| Golden hour | 18° | `#FFD9A0` | `#F2D9B0` | long soft shadows, warm rim |
| Dusk | 6° | `#C9A0D8` | `#B9A8D8` | Lilac sky, warm window emissive `#FFD866` |

**Skip true night.** If night ever ships it is lantern-lit, never dark — a dark cute game is a
contradiction and a screenshot-baseline nightmare.

---

## 6. Palette

24 swatches. Every one has an allowed use and, where it matters, an explicit prohibition.
Nothing in the world may use a colour that is not on this list or a tint/shade of one.

### 6.1 The three bans

1. **Pure black `#000000` is banned.** Everywhere: outlines, text, tyres, panda ears, shadows,
   signal lenses. The darkest colour in the project is Espresso `#332621`.
2. **Pure white `#FFFFFF` is banned.** Everywhere: paint, signage fields, fur, clouds, UI.
   The lightest colour in the project is Cloud Cream `#FFF8F0`.
3. **Desaturated concrete grey is banned as a dominant surface.** No albedo in the `#7F7F7F`
   family. Warm Slate `#7B7382` (mauve-warm) is the *only* permitted grey-family surface and it
   is restricted to asphalt. Saturation floor for all world-surface albedo: **35% HSV**, with
   exactly two exemptions — Espresso and Warm Slate.

### 6.2 Character and line

| # | Name | Hex | Allowed use | Never |
|---|---|---|---|---|
| 1 | **Espresso Line** | `#332621` | all outlines, face marks, panda ears/hands/feet/bow tie, tyre rubber, wrought iron, chalkboards | any fill larger than 0.5 gu²; ground; sky |
| 2 | **Cloud Cream** | `#FFF8F0` | panda fur, signage fields, road paint, mugs, milk, cloud tops, bakery walls, sidewalk highlight | ground; sky; anywhere it would tile over > 25% of frame |
| 3 | **Biscuit Tan** | `#C89878` | bear fur, timber trim, kraft paper, crates, fences, market stalls | roads; foliage |
| 4 | **Toffee Shade** | `#A87A5C` | bear fur AO/underside, roof shingle shadow, tree trunks, planter wood | large flat walls |
| 5 | **Warm Blush** | `#F7B2C1` | panda cheeks, awning stripes, cherry blossom, bakery accents, ribbons | ground; asphalt |
| 6 | **Honey Blush** | `#F2B77E` | bear cheeks, terracotta pots, sunset bounce, bread crust | sky |
| 7 | **Berry Mouth** | `#EE6B8E` | mouth fills, hearts, ice cream, hero accents | any surface > 2% of frame |

### 6.3 Sky and air

| # | Name | Hex | Allowed use | Never |
|---|---|---|---|---|
| 8 | **Zenith Blue** | `#56A8E6` | sky, top of the ramp, only | any solid surface |
| 9 | **Sky Blue** | `#8FCBF0` | sky mid band, signage accent, "walk" signal glow, bike-lane trim | ground |
| 10 | **Horizon Haze** | `#D8ECF8` | sky at the horizon, distant hill wash, cloud bellies | near-field surfaces |
| 11 | **Fog Blue** | `#A8D8F0` | `scene.fog.color` **only** (display-sRGB, see §5.4) | as an albedo |
| 12 | **Shadow Violet** | `#8FA0C8` | shadow tint (multiply @ 0.25), cast-shadow colour, cloud underside | as a lit surface albedo |

**Sky ramp (zenith → horizon), authored as three stops:**

| Stop | Colour | Screen position |
|---|---|---|
| Zenith | `#56A8E6` | top of dome |
| Mid | `#8FCBF0` | ~35° above horizon |
| Horizon | `#D8ECF8` | at and below the horizon line |

The Preetham parameters in §5.1 must be tuned until the rendered dome matches these three
sampled pixels within ΔE 5. If they don't, the parameters are wrong — not the ramp.

### 6.4 Ground and nature

| # | Name | Hex | Allowed use | Never |
|---|---|---|---|---|
| 13 | **Cute Grass** | `#8CD264` | lawn and meadow base albedo target, grass blade base, hedges | building walls; sky |
| 14 | **Deep Leaf** | `#4F9E44` | tree canopy, grass shadow band, hedge cores, blade tips in shade | large flat ground fills |
| 15 | **Meadow Gold** | `#C9D96A` | sun-bleached grass tips, wheat, hay, autumn dressing | roads; buildings |
| 16 | **Warm Sand** | `#EDE0C6` | sidewalks, plaza stone, path surfaces, dirt track top | roofs; foliage |
| 17 | **Cocoa Soil** | `#8A6B4F` | ploughed soil, tree pits, planter dirt, path edges | walls; sky |

### 6.5 Built world

| # | Name | Hex | Allowed use | Never |
|---|---|---|---|---|
| 18 | **Warm Slate** | `#7B7382` | **asphalt only** — the sole permitted grey-family surface | buildings; ground outside the carriageway; anything larger than the road network |
| 19 | **Butter Yellow** | `#FFD866` | lane paint, school façade, signal amber, lamp glow, school bus, window emissive at dusk | grass; sky |
| 20 | **Mint** | `#A6E3CB` | clinic, benches, bike lane, tiles, ice-cream shop stripes | soil; tree canopy |
| 21 | **Sherbet Peach** | `#FFBFA0` | roofs, terracotta, awning fields, café walls | roads; foliage |
| 22 | **Strawberry** | `#F1738C` | fire station, landmark accents, awnings, mailboxes, signal red | large ground planes |
| 23 | **Lilac** | `#C6B6F0` | dusk sky, boutique/music-shop walls, flowers, bunting | grass; asphalt |
| 24 | **Sage Stone** | `#B9C4A8` | library and civic stone, the neutral base for façade fields | roads; character fur |

**Sage Stone `#B9C4A8` and Warm Sand `#EDE0C6` are the neutrals of this world.** When a surface
needs to recede, it goes to one of those two — never to grey.

---

## 7. Shape language and architecture

### 7.1 The no-sharp-corner law

| Rule | Value |
|---|---|
| **Minimum fillet radius** | **8% of the object's smallest dimension**, with a hard floor of **0.04 gu** |
| Applies to | buildings, kerbs, signs, furniture, vehicles, props, UI panels — everything |
| Player-facing edges at eye height | `chamferBox` minimum (3-slab stack, 36 tri) |
| Hand-contact surfaces (counters, seats, beds, rails) | `roundedBox` minimum (~96 tri) |
| Legs and posts | always tapered cylinders, `seg6`/`seg8`. **Never boxes** |
| Minimum member thickness | **0.10 gu**. No thin railings, no wire, no flat decal-as-object |
| Silhouette test | every prop and building must be identifiable as a black shape at **32 px** |
| Mitres | banned. Pipe and mast-arm corners get a **0.6–0.7 gu radius elbow** |

### 7.2 Proportion rules for props

| Rule | Value |
|---|---|
| Universal chibi transform | vertical × 0.85, lateral × 1.35 vs. the real-world ratio |
| Prop oversizing | ×1.15–1.30 — benches, mailboxes, books, mugs, the donut on the bakery sign |
| Signal lens | **protrudes as a dome**, 0.40 gu diameter. Never flush |
| Signal visor | 0.10 gu brim only, never a long tunnel — it reads as an eyelid |
| Wheels | fat, round, ≥ 0.55 gu diameter, Espresso rubber |
| Foliage | clumped card-tufts and round canopies. **No per-blade realism, no spiky conifers** |

### 7.3 Roofs, windows, awnings, signage

| Element | Rule |
|---|---|
| Roof shapes | rounded gable (default), hip, mansard, flat-with-parapet, scalloped shingle. **Overhang 0.40 gu minimum** — a roof with no overhang reads as a box |
| Roof pitch | 30–40°. Below 25° reads industrial; above 45° reads gothic |
| Roof colour | **the identity carrier.** Roof colour changes per building; wall colour changes per block |
| Window rhythm | odd counts on the front elevation (3 or 5), evenly spaced, aligned floor to floor. Every window gets a 0.12 gu chunky frame and a sill |
| Window boxes | on ≥ 50% of residential windows, always with flowers |
| Glazing | ≥ **70%** of ground-floor frontage on a main street must be glazed and look enterable |
| Awnings | 6–8 alternating colour slabs, scalloped bottom edge, 1.4 gu projection. Blush/cream and mint/cream are the house stripes |
| Sign band | 0.90 gu tall above every ground-floor glazing run, `MeshBasicMaterial` |
| Blade sign | one projecting perpendicular sign per shop, 1.2 × 0.8 gu, at 3.8 gu height |
| Identity prop | every venue gets **one oversized object** on the roof or over the door (giant croissant, mint cross, clock, cup, cone, envelope). This is how a building is named without text |
| Chimneys | chunky, ≥ 0.8 gu square, with a cap |
| Doors | always a contrasting saturated colour against the wall field |
| Roof construction | scalloped shingle, pantile, slate or standing seam — never a flat coloured plane. Course size is measured **along the slope**, so a 30° and a 40° roof wear the same size tile |
| Wall construction | stucco, brick, board-and-batten or ashlar. Stucco is the quiet option for a block whose identity is carried by colour alone |

**Construction by zone.** Materials are a legibility device before they are a
decoration: they are how a six-year-old can tell she has walked out of downtown
without being able to read a zoning map.

| Zone | Roofs | Walls |
|---|---|---|
| Civic | slate, standing seam | ashlar, brick |
| Commercial | standing seam, slate, pantile | brick, ashlar, stucco |
| Residential | scalloped shingle, pantile, slate | stucco, board-and-batten, brick |

Landed in [`src/world/KitSurfaces.ts`](../src/world/KitSurfaces.ts) as a shader on
the two Kenney kit materials, not as textures: the kits share one 16×4 atlas of
flat swatches per kit, so there is no second swatch to move a neighbour to and
repainting the atlas would move every wall in town together. The rule that keeps
windows and doors out of it is that they are painted into **different atlas cells**
than the wall field, and the classifier works per cell.

Two consequences worth knowing before tuning any of it:

- **Patterns are world-space, not UV-space.** The kit's UVs point at a 32-pixel
  swatch, so there is no surface parameterisation to tile against. A side effect
  is that a course of brick lines up across two adjacent buildings the way
  masonry on a real terrace does.
- **Contrast is bounded by legibility at distance, not by taste.** Materials fade
  back to flat colour as their period approaches a pixel (`kitFade`), which is
  what allows them to be bold enough to read at 3 gu without shimmering at 30.
  The first pass had no fade, kept every multiplier inside ±10%, and rendered a
  measurably flat roof at the `district:facades` vantage.

### 7.4 Colour distribution across a block

This is the rule that prevents both "drab" and "clown vomit".

| Per block of ~6 buildings | Count |
|---|---:|
| Saturated hero façades (Strawberry, Butter Yellow, Mint, Lilac) | **2** |
| Mid-tone façades (Sherbet Peach, Warm Blush, Biscuit Tan) | **2** |
| Neutral base façades (Sage Stone, Warm Sand, Cloud Cream) | **2** |
| Buildings sharing the same wall colour as an immediate neighbour | **0** |
| Buildings sharing the same roof colour as an immediate neighbour | **0** |
| Setback variation | 0 / 1.5 / 3.0 gu, never uniform down a street |

Variant budget: **4 façade variants × 6 colours × 3 sign types = 72 apparent buildings** from a
small kit. Never place two identical block layouts adjacent. With §7.3's four roof
and four wall constructions on top, the kit's 40 building models cover the
district without a repeat reading as one.

**The two zero rows are measured, not judged.** `world.city.roofClashes` counts
kit buildings within 20 gu of each other wearing the same roof colour, and
`world.city.wallClashes` counts lattice-adjacent blocks wearing the same wall
colour. Both are published every frame and **both must read 0** — see
`docs/WORLD_STANDARDS.md` §5.3. They were a matter of opinion in a screenshot
until [`CityDistrict.FacadeScheme`](../src/world/CityDistrict.ts) started
assigning colours with the adjacency exclusion that makes them satisfiable.

The scheme also excludes a block's wall colour from its own buildings' roof
options, which the table above does not say and should: a Mint roof on a Mint
wall is one blob, and the "roof is the identity carrier" rule cannot survive it.

### 7.5 Venue exterior signatures

Each is a distinct silhouette at 32 px. Venues 1–17 are new procedural shells (Kenney kit
buildings are closed boxes with doors painted into the atlas — there is nothing to walk
through); the rest are dressed Kenney shells.

| # | Venue | Exterior signature | Footprint | Storeys | Wall / roof |
|---|---|---|---|---:|---|
| 1 | Honeycrumb Bakery | striped red/cream awning, bread-loaf hanging sign, arched mullion window, flour-sack stoop | 12×9 | 1 + attic | Cloud Cream / Strawberry |
| 2 | Warm Paws Clinic | mint band, flat parapet roof, mint cross, wide glass doors, ambulance bay, ramp | 14×11 | 2 | Cloud Cream / Mint |
| 3 | Little Acorn School | clock + bell gable, 6-window rhythm, flagpole, basketball hoop | 16×12 | 2 | Butter Yellow / Strawberry |
| 4 | Cloudcup Café | mansard, scalloped awning, chalkboard A-frame, corner glazing, 4 parasol tables | 10×9 | 1 | Sherbet Peach / Toffee |
| 5 | Whisperwood Library | tall gable, round rose window, book-shaped sign, lantern sconces | 14×12 | 1 tall | Sage Stone / Deep Leaf |
| 6 | Pawmark Post Office | paw-stamp crest, wall postbox, brass letter slot, envelope sign | 11×9 | 1 | Sky Blue / Strawberry |
| 7 | Ember Paw Fire Station | roll-up bay door 2.8×3.6, bell tower, white trim | 14×12 | 1 tall | Strawberry / Cloud Cream |
| 8 | Blueberry Police Box | tiny one-room kōban, gold lamp, bulletin board | 6×6 | 1 | Zenith Blue / Cloud Cream |
| 9 | Fullbelly Grocer | green/cream stripe awning, open produce front, crate stacks | 13×10 | 1 | Mint / Warm Sand |
| 10 | Petalpop Flower Shop | scalloped shingle roof, window boxes, open bucket display | 8×7 | 1 | Warm Blush / Deep Leaf |
| 11 | Snowtail Ice Cream | vertical mint/cream stripes, cone finial on the roof | 8×8 | 1 | Mint / Cloud Cream |
| 12 | Tumble & Toy | stepped parapet, balloon sign, giant window vignette | 11×9 | 1 | Butter Yellow / Sky Blue |
| 13 | Honeypot Bank | 4 chunky columns, low dome, coin pediment | 12×12 | 1 tall | Warm Sand / Butter Yellow |
| 14 | Berrybell Station | long canopy platform, clock face, arrivals board | 22×10 | 1 | Cloud Cream / Strawberry |
| 15 | Bubu Town Hall | clock tower (landmark), wide stair, banner pair, double door | 18×14 | 2 | Sage Stone / Sherbet Peach |
| 16 | Sunhat Pavilion | open-sided hexagon, striped conical roof, no walls | ⌀10 | 1 | — / Strawberry |
| 17 | Stretch & Stomp Gym | orange stripe, dumbbell sign, high clerestory windows | 15×12 | 1 tall | Warm Sand / Sherbet Peach |
| 18 | Jellybean Music Shop | note-shaped sign, guitar in window, warm bulb string | 9×8 | 1 | Lilac / Toffee |
| 19 | Fuzzy Friends Pet Shop | paw awning, kennel window, hay-bale stoop | 9×8 | 1 | Mint / Biscuit Tan |
| 20 | Maple Court / Cozy Row | pastel per-unit façades, shared stoops, planters | 12×10 ×N | 3 / 1 | rotating pastels |

**Named venues, never `shop_01`.** Names go on the blade sign, in NPC dialogue, and on the map.
It is the single cheapest RP enabler in the project.

**Interiors have function, not just volume.** The Roblox threshold is **8–12 props per room**
before a room reads as a *place*: bakery = counter + display case + oven + till + stools + menu
board; clinic = reception + 3 beds with curtain rails + IV stand + chart; school = desks in
rows + blackboard + globe + lockers.

---

## 8. Ground

### 8.1 The anti-spec — what the photoscan does wrong

The Poly Haven ground scans are the right *structure* and completely the wrong *look*. Named
defects, each with its correction:

| Defect | Why it reads wrong under toon characters | Correction |
|---|---|---|
| Photographic hue — olive/brown-green, ~25% saturation | Sits below the palette's 35% saturation floor; reads as dead winter turf | HSV grade toward `h = 0.263`, `uSatBoost 1.45` (§4.2 move 2), target Cute Grass `#8CD264` |
| Crushed blacks in the scan's cavities | Produces near-black speckle that fights the espresso outline | Lift: `smoothstep(0.02, 1.0, v) * 0.94 + 0.10` |
| Full-strength normal map | Per-blade micro-relief screams "photograph" next to a smooth plushie | **Normal strength × 0.35** |
| Wide roughness range from the scan | Wet plasticky sheen in sunlight | Narrow to **0.55–0.75** for the graded read, plus specular flatten (§4.2 move 3) |
| Visible tiling at 1k | The single most "cheap asset" tell in the build | Two-scale sampling: sample at `tiling` and at `tiling × 5.7`, mean-preserving blend |
| No macro variation | 40 m of identical green = the parade ground, on grass | Raise `createGroundVariationTexture` lerp range to **0.62 … 1.22**, plus a second world-space band at `wxz * 0.031` so patches read at both 40 m and 6 m |
| Flat lighting in valleys | Terrain shape disappears | Per-vertex cavity AO (8 directions × radii 2.5 / 7.0, clamped 0.45–1.0), `albedo *= mix(0.82, 1.0, ao)` |

**Triplanar mapping: skip it.** Max slope from `heightAt` (macro amplitude 12.5 at frequency
0.0034) stays well under 30°, so world-XZ projection stretches < 15%. Spend those samples on
two-scale detail instead. Only Kenney `cliff_*` props need triplanar and they carry their own UVs.

### 8.2 Grass colour ramp and ground cover

| Property | Value |
|---|---|
| Blade base colour | Deep Leaf `#4F9E44` |
| Blade tip colour | Cute Grass `#8CD264`, lerped by `aBladeT` |
| Per-instance hue jitter | ±15% via `aParam.z`, `(0.85 + jitter * 0.3)` |
| Sun-bleached patches | Meadow Gold `#C9D96A` via the macro variation band |
| Translucency fake | `directDiffuse += sunColor * pow(saturate(dot(-V, sunDir)), 3.0) * t * 0.25` at `<lights_fragment_end>` — sun-through-blade glow is what sells "hyperreal" |
| Blade geometry | tapered 5-triangle blade, 7 verts, width 0.055 → 0.006. **Not cross-cards** |
| Instancing | `InstancedBufferGeometry` + packed attributes (32 B/instance), manual `boundingSphere`. Not `InstancedMesh` |
| Alpha | near blades are **solid geometry**: no alphaTest, no blend, no sort. Clump cards use `alphaTest 0.35` + `alphaToCoverage`. **`transparent: true` is banned** |
| `castShadow` | false (see §5.3) |

**LOD rings**, 16 gu tiles, built once, toggled per frame:

| Ring | Camera distance | Instances/tile | LOD |
|---:|---|---:|---|
| 0 | < 26 | 2400 | blade, 5 tri |
| 1 | 26–56 | 900 | blade, scale ×1.35 |
| 2 | 56–110 | 260 | clump card, 2 tri |
| 3 | > 110 | 0 | terrain shader only |

Mobile: ring radii × 0.6, `uDensity 0.45`.

### 8.3 Flowers, clover, and transitions

| Element | Rule |
|---|---|
| Flowers | same instancing pipeline, 3 tiles at 1/8 density. Colours: Warm Blush, Butter Yellow, Lilac, Cloud Cream — **4 colours per meadow, never more** |
| Clover / daisy patches | clustered, not uniform — Poisson clusters of 8–20 within a 3 gu radius |
| Grass → path | Warm Sand core, Cocoa Soil edge band 0.4 gu wide, with grass density ramping to 0 over 1.2 gu. **Never a hard splat edge** |
| Grass → asphalt | the splat asphalt band is reduced to a **shoulder only**; the real road is a ribbon mesh on top (§3.3) |
| Path wear | worn centre line at 0.7× albedo, driven by the same variation noise |
| Puddles / wet | none. Wet ground is photographic |

---

## 9. Life and density — the "not North Korea" checklist

This is a literal pass/fail gate. **Run it on any screenshot of a street before calling street
work done.** A screenshot scores 1 point per satisfied line. **Pass = 12/14. Any zero in a
BLOCKER row is an automatic fail regardless of total.**

| # | Check | Threshold | Blocker |
|---:|---|---|:---:|
| 1 | **People visible** | ≥ 6 NPCs in frame on a main street; ≥ 2 on a residential street | ✅ |
| 2 | **Movement** | ≥ 3 moving things: walking NPC, bird, flag, awning sway, grass wind, signal change | ✅ |
| 3 | **Signage** | ≥ 4 readable signs: blade sign, sign band, street-name blade, A-board, stop sign | ✅ |
| 4 | **Greenery** | ≥ 3 street trees + ≥ 2 planters/window boxes in frame | ✅ |
| 5 | **Colour count** | ≥ 6 distinct palette hues present, ≥ 2 of them saturated hero colours | ✅ |
| 6 | **Focal landmark** | ≥ 1 of the 5–7 town landmarks visible on the skyline from this position | ✅ |
| 7 | **Parked vehicles** | ≥ 1 per 25 gu of kerb, filling ~60% of slots (100% reads as a wall) | |
| 8 | **Sightline interruption** | something interrupts the view down the street every **25 gu** | |
| 9 | **Road markings** | centre line, edge lines, and a crosswalk visible where geometry allows | |
| 10 | **Sidewalk dominance** | sidewalk occupies ≥ 50% of the visible right-of-way width | |
| 11 | **No grey dominance** | no `#7F7F7F`-family surface exceeds 20% of frame; asphalt is Warm Slate | |
| 12 | **No black pixel** | darkest pixel above L\* 30 and carrying a violet-blue cast | |
| 13 | **Set dressing** | ≥ 8 props per 30 gu of street (bins, benches, hydrants, bollards, bunting, drains) | |
| 14 | **Façade variety** | no two adjacent buildings share wall colour, roof colour, or silhouette | |

### 9.1 Cadence table (how to satisfy the checklist by construction)

| Prop | Spacing (gu) | Zone |
|---|---:|---|
| NPC pedestrian | **1 per 18** main street, 1 per 40 residential | through zone |
| Street tree | **8**, alternating 2 species | furniture zone, both sides |
| Street lamp | **26**, staggered (13 effective) | furniture zone, both sides |
| Parked car | 7 slot, fill 60% | parking lane |
| Planter / flower box | 12 | frontage zone |
| A-board / stall | 1 per shop | frontage zone |
| Bench | 40, always paired with a bin | furniture zone, facing the street |
| Bin | 50 | furniture zone |
| Fire hydrant | 60 | kerbside |
| Drain / manhole | 25, at gutter low points | gutter |
| Mailbox | 1 per block | corner |
| Bus stop + 1–2 waiting NPCs | 200 | furniture zone |
| Bollard | 1.5, plaza edges only | kerb line |
| Signal + street-name blades | every intersection | far-right corner of each approach |
| Crosswalk | every approach; mid-block every 120 | — |
| Plaza / park entrance / street bend | **no street runs 120 gu without one** | — |

Corner islands get the highest furniture density in the town: signal pole + crossed name blades
on a ball-topped finial + one lamp + one bin + one hydrant or planter.

### 9.2 Hangout geometry (the adult-RP layer)

| Requirement | Spec |
|---|---|
| Seat clusters | benches in **facing pairs**; café terraces; plaza fountain rim; a dock; a rooftop. Each must seat **4–8 avatars in a circle** |
| Plaza | one 20 × 30 gu plaza with a fountain at the town centre |
| Parks | ≥ 1 per 4 blocks; one pond with ducks |
| Landmarks | **5–7 silhouettes visible from anywhere** — clock tower, station, fire bell tower, ferris wheel, giant tree, hospital cross, lighthouse. Adults navigate and meet by landmark, not minimap |
| NPC schedules | 8–12 named NPCs on a day loop: baker opens 07:00, kids to school 08:00, park at 16:00, lanterns at 19:00 |
| Ownership | one small furnishable house; accessory slots (bow ties, scarves, hats) — the merch culture is accessory-driven |
| Seasonal dressing | awning colour swap + blossom/leaf/snow/lantern scatter, one material + one scatter switch |
| Tone | cute visuals, **adult emotional register** — tiredness, affection, payday, "five more minutes". Put it in signage and NPC lines. That is what tells adults the game is for them too |

---

## 10. Cute critters and NPCs

The cast must read as **siblings of the hero duo** while being **unambiguously original
designs**. This is both an art requirement and the IP firewall (§11).

### 10.1 The shared family rules (what makes them siblings)

These are **measured off the shipping rig**, not aspirational. Where this table
once carried invented numbers (2.2–2.6 head-heights, a 1.05 : 1 head, 0.11–0.14
eyes) the heroes never matched them, and building the crowd to the table instead
of to `ChibiRig` is exactly what made the townsfolk read as a different game.
`BUBU_SPEC` / `DUDU_SPEC` in [src/characters/CharacterRig.ts](../src/characters/CharacterRig.ts)
are the source of truth; this table is their summary.

| Rule | Value |
|---|---|
| Total height | **1.58 head-heights** (Bubu, Dudu and every townsperson, by construction) |
| Head | **width ≥ height**, ratio **1.18–1.25 : 1** (Bubu 1.20, Dudu 1.25, NPCs 1.18). Single ovoid body, no waist, no neck |
| Silhouette | head and body are `createPlushieGeometry` blobs — seeded lumps, a cheek/hip bulge, a flattened chin and a beanbag floor. **Never a bare `SphereGeometry`**: a faceted head beside a lumpy one is the loudest family break there is |
| Eyes | tiny dots, diameter **0.075–0.095 × head width**, centres **59–60% down** the head, spaced 3.5–4.3 eye-widths |
| Face coverage | eyes + mouth occupy **< 20% of face area**. The empty cheek space *is* the cuteness |
| Nose | a dot, or absent. A muzzle is a **flat accent patch**, not a snout, unless the species is a bill |
| Limbs | stubs ≤ 0.35 head-heights, **no elbow or knee joints**, mitten hands, nub feet (no separate foot mesh). Arms splay **42° out-and-down** from the shoulder line, 28% down the body from its top; hips sit on the **centreline** so the swing is a clean fore/aft arc |
| Line | Espresso `#332621`, the same espresso as the heroes |
| Material | `MeshToonMaterial` on the shared 3-step ramp; `MeshBasicMaterial` faces |
| Blush | every character has cheek blush |
| Palette | fur colours drawn only from §6.2 and §6.5, never a new hue |

### 10.2 The originality rules — SUPERSEDED IN PART (owner override, 2026-08-13)

> **Alan revoked rules 1, 2 (the species restriction) and 5 on 2026-08-13.** The cast
> is now allowed — and expected — to include bears and pandas in the hero fur families
> (cream, biscuit tan, toffee, cocoa), so the town reads as the heroes' world. See
> CLAUDE.md "Character seam" for the standing decision; the only remaining IP rule is
> that the repo is never published publicly. Rules 4, 6 and 7 stand (craft, not IP);
> rule 3 (the bow tie stays Bubu's) stands until Alan says otherwise.

Original text, kept for history:

1. **No new pandas and no new tan bears.** Those two silhouettes are reserved for the heroes.
2. **Species must differ:** the cast is rabbit, cat, duck, sparrow, squirrel, fox, hedgehog,
   frog, sheep, deer, otter, mole. Species reads through **ear shape, tail, and one accessory**
   — never through markings that mimic a licensed design.
3. **No bow tie on any NPC.** The bow tie is the cream panda's exclusive identifier.
4. **One accessory each, and it names their job** — baker's flour-dusted apron, nurse's mint
   cap, postmaster's satchel, conductor's whistle. The accessory is the character's memorable
   feature, not the face.
5. **Different value from the heroes:** no NPC fur may be within ΔE 10 of Cloud Cream `#FFF8F0`
   or Biscuit Tan `#C89878`, so the heroes stay the two most readable figures on screen.
6. **NPCs are 0.85–0.95 × hero height.** The player and companion are always the tallest
   characters in a crowd — that is how a player finds themselves in a plaza.
7. Names are original, food- or nature-derived, and stated in this project only: Mochi, Momo,
   Pom, Nono, Ollie, Tuk, Bimbo, Nana, Lulu, Pipi, Bibi, Goro, Kiki, Fumi, Jam, Tank.

### 10.3 Animals

| Class | Spec |
|---|---|
| Birds (flocks) | 6–10 looping flocks, 3-triangle bodies, wing flap by vertex shader, silhouette only above 40 gu |
| Ground birds | 2–3 per park; hop on a timer; **scatter when a chibi comes within 3 gu**. Cheapest possible "world is alive" |
| Ducks | on the pond, wake ripples, follow a spline |
| Cats | sleeping on walls and awnings, one idle loop, never pathfind |
| Squirrels | tree-base ↔ trunk loop |
| Butterflies / fireflies | butterflies at noon, fireflies at dusk, instanced billboards, ≤ 200 |
| Rule | animals use the same toon ramp and espresso line as the characters. An animal rendered with world materials will read as a prop |
| Rule | **wild animals are outdoors only.** Every row above is scenery for streets, parks and meadow — none of it belongs in a room the player walks into. Enforced and tested; the normative statement is WORLD_STANDARDS §7.3.1 |

**A wild animal indoors is not a cute accident, it is a broken wall.** The whole
read of a venue interior is "I came in from outside", and a butterfly bobbing over
the town hall's reception desk says the room has no walls — which, to the layer that
placed it, it did not. The same fault once grew meadow grass through the floorboards.

If a room genuinely wants an animal in it — a shop cat asleep on the counter, a
patient at the vet, a caged bird — that animal is **not wildlife**. It is a prop or
an NPC, placed by the venue that owns the room, sitting where the designer put it,
and it does not go through `CritterSystem`. That is the difference between an animal
that belongs there and one that got in.

### 10.4 Blink (one blink for the whole cast)

Blinking is what separates a plushie from a puppet, and it is the cheapest aliveness
cue in §9's checklist. There is exactly **one** blink in the game — the heroes, the
ninety townsfolk and the fleet all read the same closed-form curve from
[src/characters/blink.ts](../src/characters/blink.ts). Three separate curves would
drift apart and the street would read as three different games, which is the same
mistake §10.1 was written to undo.

| Rule | Value |
|---|---|
| Cadence | one blink per **4.2 s** window, jittered inside it; 16% of blinks are doubles at a 0.13 s gap |
| Shape | 0.055 s down, 0.03 s hold, 0.1 s up — **0.185 s total**, so a random frame catches a lid about 4% of the time |
| Geometry | **no lid mesh.** The eye squashes to `LID_FLOOR` 0.16 of its height and spreads 12% wider, about the eye's own centre |
| De-phasing | golden-ratio stride on the agent index, never a uniform draw — neighbours on a pavement are consecutive indices, and two people blinking in lockstep on one bench reads as a bug |
| Determinism | stateless: `blinkLid(clock, phase)` with a murmur3 hash, so it neither owns RNG state nor perturbs `NpcDirector`'s per-agent stream. Clocks are integrated on `delta`, never read off `elapsed`, so a `--freeze` capture holds the lid it caught |
| Cost | heroes: a scale on an existing mesh. Townsfolk: one branch in `npcTransform`, driven by `aFlags.w`. Vehicles: the eyes are a second geometry in the **same** `BatchedMesh`, blinked through the per-instance matrix — **zero extra draw calls** for all three |
| Proving it | `__THREE_GAME_TEST_HOOKS__.setBlinkLid(0 \| 1 \| null)` pins every eyelid in the district at once. 0.185 s in 4.2 s is not something a screenshot can catch by waiting |

---

## 11. Reference discipline (IP — non-negotiable)

"Bubu and Dudu" are existing characters owned by artist **Huang Xiao B (黄小B)**, actively
licensed and merchandised. Alan asked for the rigs to be modelled after the real characters, so
the resemblance is intentional and the publication constraint is therefore **hard**.

| Rule | Detail |
|---|---|
| **Study, never save** | Reference images may be viewed and described in prose. **Never download, never save to disk, never commit an image file.** The rigs are 100% procedural and stay that way (`ASSETS.md`) |
| **Never publish** | No public GitHub repo, no itch.io, no hosted URL, no store, no screenshot posted publicly. The repo stays **private** until Alan resolves the IP question |
| **Rig seam** | All character identity lives behind `CharacterRig` (`src/characters/CharacterRig.ts`). Gameplay code must never reference character identity — **swap rigs, not entities** |
| **The escape hatch** | If the IP answer is "no", the fix must be a *rig change only*. That means: no venue name, no NPC line, no signage, no texture, and no gameplay system may depend on the heroes being these particular characters. Test it by asking "if both heroes became original animals tomorrow, what else would I have to re-author?" The answer must be **nothing** |
| **Original cast** | §10.2 keeps the entire supporting cast original by construction, so the IP exposure never grows beyond the two heroes |
| **Asset provenance** | Every external asset (model, texture, HDRI, sound) is logged in `ASSETS.md` with source URL and licence **before** it enters the repo. CC0 preferred. Nothing with an unrecorded licence gets committed |
| **AI generation** | Tripo / Gemini / ElevenLabs are wired but dormant. Do not add API keys or generate paid assets without asking Alan |

---

## 12. Budgets and the verification hook

Art direction that blows the frame budget is not art direction. Assert these in the canvas
inspector, and publish the counters so regressions are attributable rather than absorbed.

| System | Calls | Triangles |
|---|---:|---:|
| Terrain heightfield | 1 | 32.8 k |
| Sky dome | 1 | 12 |
| Road + sidewalk ribbons | 4 | 26 k |
| Grass rings 0/1 (blades) | 14 | 130 k |
| Grass ring 2 (cards) + flowers | 10 | 26 k |
| Nature scatter chunks (~10 of 64 visible) | 10 | 120 k |
| Buildings, merged per block | 12 | 95 k |
| Interior furniture (resident rooms) | 8 | 42 k |
| NPCs + animals (8 rigs incl. outline) | 18 | 26 k |
| Player + companion | 4 | 6 k |
| Props / signage / signals | 6 | 14 k |
| **Opaque total** | **88** | **518 k** |
| Shadow pass (grass excluded) | +34 | +140 k |
| **Frame total** | **~122** | **~658 k** |

| Gate | Desktop | Mobile (`--mobile`) |
|---|---|---|
| `renderer.calls` | ≤ 140 | ≤ 80 |
| `renderer.triangles` | ≤ 700 k | ≤ 300 k |
| `geometries` / `textures` | ≤ 220 / ≤ 55 | — |
| Frame rate | 60 fps | 30 fps |
| Mobile overrides | — | `uDensity 0.45`, ring radii ×0.6, outlines **off**, shadow map 1024 |

Flag any single system exceeding **25%** of the triangle budget. Add to
`window.__THREE_GAME_DIAGNOSTICS__`: `world.grassInstances`, `world.visibleTiles`,
`sky.pmremRebuilds`, `interiorsResident`, `interiorTriangles`, `interiorDrawCalls`.

**Determinism:** every new visual state must be reachable via
`window.__THREE_GAME_TEST_HOOKS__.setState(...)`, and all placement randomness goes through
`createSeededRandom` (`src/utils/random.ts`). `Math.random()` is banned — including in furniture
layout and scatter jitter. Capture with `--freeze`.

---

## 13. Change log

| Date | Change | By |
|---|---|---|
| 2026-08-12 | Initial art bible. Scale contract, palette, hybrid grade recipe, Neutral tone mapping, analytic sky, street ROW re-split, density checklist. | art director |
| 2026-08-13 | §10.4 Blink — one shared closed-form curve for heroes, townsfolk and fleet, at zero extra draw calls. | art director |
