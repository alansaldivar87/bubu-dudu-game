# Spec: Boulevards, Curved Streets, Hills and Enforced Zoning

**Status: DESIGN SPEC — implementable.** Covers backlog items 4 and 5:

> 4. the city should have boulevards, curved streets and hills instead of a uniform grid
> 5. commercial shops need alley access and parking, enforced as zoning

Authority: [WORLD_STANDARDS.md](../WORLD_STANDARDS.md) is normative and wins over anything
here. Where this spec needs a number that document does not contain, the derivation is shown.
Where this spec asks for a normative number to change, it is called out as an amendment
request, not done silently.

Everything numeric below was measured, not estimated. The measurement harness is a standalone
Node port of `createSeededRandom` → `createGradientNoise` → `createFbm` → `cityMaskAt` /
`fieldMaskAt` / `roadDistanceAt` / `heightAt`, validated against the live field: it reproduces
the current district exactly (relief 5.63 m, min −2.12, max +3.51, worst grade 10.7 % at
(−240, −208)), which matches the coordinator's live 25×25 sample (relief 5.62, max grade
11.34 %) to within grid alignment.

---

## 0. Constraints this spec is bound by (restated, non-negotiable)

1. **The player is a girl aged 5–9.** Hills that make walking feel like work, and alleys that
   read as a scary dead end, are failures — not stylistic disagreements.
   - Every alley in this spec is a **through** route with a public street at both ends, is
     **8.00 m wide**, has **no roof or overhead cover** (sky visible from every point), is lit
     at 24.00 m pitch, and is at most **24.00 m from daylight at any point inside it**.
   - No prop in an alley exceeds **1.20 m**, so a 1.37 m chibi with a 0.76 m eyeline sees over
     everything in it. Nothing in an alley can be hidden behind.
   - No dead end anywhere in the district exceeds 20.00 m. The truncated park streets end in
     T-terminations on public streets (§2.5 explicitly permits this), not stubs.
2. **`Math.random()` is banned.** Every value in this spec is either authored (curve
   amplitudes, landform centres, zone rule) or drawn from `createSeededRandom` via a registered
   offset in `src/world/seeds.ts`. One new offset is required: `SEED_OFFSET.alleys` (alley
   dressing only — mural hue, bunting phase, bay occupancy). Zoning itself is a **pure
   function of coordinates** and draws no randomness at all, so it is unit-testable.
3. **Budgets.** The task brief quoted 300 calls / 750 k tris desktop and 150 / 300 k mobile.
   **Those are wrong** — WORLD_STANDARDS §6 gates are `≤ 140 calls / ≤ 750,000 tris` desktop
   and `≤ 90 / ≤ 300,000` mobile. This spec is costed against §6. Flagging the discrepancy so
   it does not propagate.
4. **Verification contract.** `npm run build` clean; `npm run inspect:canvas` non-blank with
   metrics in budget at desktop *and* `--mobile`; zero console errors and zero WebGL warnings.
   Every state invented here is reachable by name from
   `window.__THREE_GAME_TEST_HOOKS__.setState(...)` (§5.2 — a state that cannot be jumped to
   does not exist).
5. **The hard invariant stays hard.** `roadDistanceAt` MUST NOT call `heightAt`. Ribbons sample
   height; height never samples road *height*. Everything below respects this: `heightAt` calls
   `roadDistanceAt` (already legal today) and nothing in the new terrain code reads a ribbon.
6. **No fear content.** The park hill is a sunny lawn with a visible crest, not a cave. The
   alleys are painted, planted and lit.

---

## 1. Executive summary — what changes, in what order

| Phase | Change | Files (owner) | Risk | Reads as |
|---|---|---|---|---|
| 1 | Per-class setback + the two spines become boulevards | RoadNetwork, CityDistrict (R, C) | low | "the city has a main street" |
| 2 | Hills: 2-octave city macro, wide damp feather, 3 authored landforms, bucketed distance field | worldMap, RoadNetwork (H, R) | low | "the town sits on a hill" |
| 3 | Zoning + alleys + parking | CityDistrict, VenueCatalogue, RoadNetwork (C, R) | medium | "shops have backs" |
| 4 | Curved streets | RoadNetwork, CityDistrict (R, C) | highest | "the street bends away" |

**Where Alan's ask is scoped down (say so explicitly — this is §0 of the brief):**

- **"Boulevards" → exactly two corridors, not a network.** The two signalised spine lines
  (`x = −102`, `z = −112`) are promoted to the existing, currently-dead `arterial` profile.
  No new road class is invented. A third boulevard would need a third signalised axis and the
  signal phasing is written for two.
- **"Curved streets" → 4 of the 12 lattice lines, bowed ±4.00 m, and dead straight at every
  crossing.** Not free-form curvature. The reason is mechanical, not aesthetic: `edge.points`
  is a 4-float straight segment in `sampleEdge`, `offsetPoint`, `nearestEdge`,
  `nearestDistance`, `buildRoadMesh` and `TrafficSystem` lane construction. A curve can only be
  a polyline of straight sub-segments joined at mitred 2-leg joints, exactly like `HIGHWAYS`.
  If phase 4 must be cut further, curve only `z = −208` and `z = −16` (the district's south and
  north edge lines); they bound no commercial block, so nothing in phase 3 has to be re-checked.
- **"Hills" → relief triples (5.63 m → 15.02 m) but no street exceeds 7.51 %.** The steep
  ground (25.29 %) exists only on one park lawn that carries no street, no plot and no vehicle.
  If the authored landforms are cut, the 2-octave change plus the park hill alone still takes
  relief to 7.97 m with a measured worst street grade of 6.84 % — strictly better than today's
  10.74 %.
- **"Enforced zoning" → 4 zones and one hard rule with a deterministic downgrade path.** Not a
  simulation. The rule is: *a commercial plot must have a rear alley and two marked bays, or it
  is not a commercial plot.*

---

## A. Boulevards

### A.1 Which lattice lines become boulevards

`latticeLines()` emits 7 lines on x and 5 on z at `CITY.blockSize` = 48.00 pitch:

```
x: −246  −198  −150  [−102]  −54  −6  42
z:       −208  −160  [−112]  −64  −16
```

The two bracketed lines are exactly `CITY.centerX` and `CITY.centerZ`. `buildGraph()` already
singles them out — the `onSpine` test at ~line 756 makes their junctions `'signal'` and every
other 3+-leg junction `'stop'`. **Those two lines, and only those two, become `arterial`.**

This is not a new idea; it is the idea the code already has, minus the profile. The comment at
RoadNetwork ~line 756 states the exact blocker:

> an arterial's 25.00 ROW would put its sidewalk 12.50 out while `CityDistrict.SETBACK` stands
> buildings at 9.00

§A.3 removes that blocker. Once real arterials exist, the `onSpine` string-compare hack is
deleted and replaced with the normative §2.6 rule (signalise `arterial × arterial` and
`arterial × street`); the resulting signal node set is **identical**, which is the regression
test (`world.roads.signals` must not change).

### A.2 Profile — use `arterial` as authored, do not invent a class

`PROFILES.arterial` already exists at RoadNetwork ~line 380 and is unused. Ship it as-is:

| Band, outside in | Width | Cumulative from centre |
|---|---:|---:|
| sidewalk | 5.00 | 12.50 |
| travel | 3.20 | 7.50 |
| travel | 3.20 | 4.30 |
| median | 2.20 | 1.10 |
| travel | 3.20 | −1.10 … mirrored |
| travel | 3.20 | |
| sidewalk | 5.00 | |

- carriageway **15.00** (4 × 3.20 + 2.20 median), right-of-way **25.00**, curb 0.15,
  travel lanes 4, centre line double-yellow-solid, lane lines white-dashed.
- Sidewalk share = 10.00 / 25.00 = **40 %**, identical to `street` (7.20 / 18.00) — §2.2's
  invariant holds without touching a number.
- `paintedHalfWidth('arterial')` = 15.00 / 2 = **7.50** (the existing generic branch already
  returns this; only `'street'` is special-cased).

**Two amendment requests to WORLD_STANDARDS §2.2, both one cell:**

1. `arterial.speedLimit` **11.0 → 8.0 m/s.** 11.0 m/s is 40 km/h down the main street of a
   town whose player is five. 8.0 m/s (29 km/h) keeps vehicles distinctly faster than the
   7.0 m/s `street` and slower than the 22.0 m/s highway.
2. `arterial` median band `surface` **`concrete` → `grass`**, and the median becomes plantable.
   This is the entire visual difference between "a wide road" and "a boulevard": a 2.20 m
   planted strip takes the §3 tree pit (1.80 × 1.80) with 0.20 either side. Tree pitch 12.00 m
   → 44 trees over 528 m of boulevard, alternating species, from the existing scatter stream.

The median also earns its keep as **safety**: it is a 0.15 m raised refuge, so the 15.00 m
crossing is two 7.50 m halves. At the 5.20 m/s walk that is 1.4 s per half against an 8.0 s
walk phase — five times the margin a five-year-old needs. And it physically prevents a left
turn out of an alley mouth (§D.4), which is a real safety story told by geometry rather than
by a sign.

### A.3 The setback stops being one global constant — this is the load-bearing change

Today, [CityDistrict.ts](../../src/world/CityDistrict.ts) line 108:

```ts
const SETBACK = CITY.streetHalfWidth + CITY.sidewalkWidth;   // 5.40 + 3.60 = 9.00
```

One number, applied to every block edge on both axes. Replace it with a **per-bounding-line**
lookup:

```
setbackFor(line) = PROFILES[classOf(line)].rightOfWay / 2
```

That single expression reproduces every existing case and generalises correctly:

| Class | ROW | setback | note |
|---|---:|---:|---|
| `street` | 18.00 | **9.00** | bit-identical to today's constant |
| `arterial` | 25.00 | **12.50** | boulevard frontage stands 3.50 further back |
| `lane` (alley) | 8.00 | **4.00** | used by §D for the rear building line |
| `path` | 6.00 | 3.00 | parks only |

No extra frontage margin is added on top, because the arterial's sidewalk already reserves a
1.00 m frontage strip inside its ROW (§2.1) — the building line *is* the ROW edge. This is why
the derivation is `rightOfWay / 2` and not `carriageway/2 + sidewalk`: for `street` those two
expressions are equal (5.40 + 3.60 = 9.00 = 18.00/2), so nothing regresses, but only the first
stays correct when a class has a frontage zone.

`addStreetFurniture` (CityDistrict ~line 560) walks block edges at
`inset = CITY.sidewalkWidth / 2` — that must become `profile.sidewalk / 2`, i.e. **1.80 on a
street, 2.50 on a boulevard**, or lamps end up in the boulevard's through-zone.

### A.4 Block interiors after the change

Interior = 48.00 − setback(low side) − setback(high side):

| Bounded by | Interior |
|---|---:|
| street / street | 30.00 |
| street / boulevard | **26.50** |
| boulevard / boulevard | 23.00 (only the 4 civic blocks; see §D.2) |

Downtown cell target 30.00 → a 26.50 interior yields `max(1, round(26.5/30))` = 1 cell of
26.50, allowance 26.50 × 0.94 = 24.91, which clears the widest downtown commercial model
(17.40). No regression. Suburban blocks are unaffected — the boulevard does not reach them.

### A.5 The hidden landmine: `streetSegments` is class-blind

This is the part that will silently break if it is not landed with the rest.
`buildGraph()` line 809 packs **one** cache, `pack('street')`, and six call sites treat it as
"the city's roads":

| Site | Today | Must become |
|---|---|---|
| `roadDistanceAt` (1158) | `min(highway, street)` | `min(highway, arterial, street, lane)` |
| `roadMaskAt` (1175–1177) | `smoothstep(CITY.streetHalfWidth ± …, street)` | per-class painted half-width |
| `pavedDistanceAt` (1202) | includes `streetSegments` | add `arterialSegments`, `laneSegments` |
| `streetDistanceAt` (1218) | `streetSegments` | keep street-only; **add** `curbedDistanceAt` |
| `surfaceAt`/`bandAt` (1266) | street | per-class nearest |
| `classAt` (1341) | street vs highway | street / arterial / lane vs highway |

And in [worldMap.ts](../../src/world/worldMap.ts) ~line 245, `groundWeightsAt` paints the
concrete sidewalk band from
`smoothstep(CITY.streetHalfWidth + CITY.sidewalkWidth ± …, streetDistanceAt(x,z))` — hardcoded
9.00. On a boulevard the sidewalk runs to 12.50, so the splat would stop 3.50 m short and the
boulevard would have grass under its pavement. Replace with a new export:

```ts
/** Signed distance past the outer edge of the nearest curbed right-of-way. */
export function curbedEdgeDistanceAt(x: number, z: number): number;
// = nearestRoad(x,z).lateral − PROFILES[cls].rightOfWay/2, +Infinity if no curbed class near
```

then `concrete = smoothstep(0.8, −0.5, curbedEdgeDistanceAt(x, z)) * city`. Same shape, class
aware, one call site.

`TrafficSystem` line 258 filters `edge.profile !== 'street' && edge.profile !== 'highway'` —
add `'arterial'`. `laneOffset()` already derives from the band table, so 4-lane operation needs
no other change; verify `world.roads` lane count rises by the expected 2 × 4 = 8 directional
lanes per corridor segment.

`RoadSigns` places signal masts with a fixed arm reach of 6.40 (= 5.40 + 1.00). On a boulevard
the arm must reach 7.50 + 1.00 = **8.50**; make it `paintedHalfWidth(cls) + 1.00`.

---

## B. Curved streets

### B.1 What curvature can and cannot be, in this codebase

`RoadEdge.points` is a `Float32Array` of exactly 4 floats. `sampleEdge`, `offsetPoint`,
`nearestEdge`, `nearestDistance`, `buildRoadMesh`'s ring loft and `TrafficSystem`'s constant
`dirX`/`dirZ` lane vectors all assume it. **Do not change the edge representation.** A curved
street is a polyline of straight sub-segments, exactly like `HIGHWAYS`, subject to the routing
rules already documented at RoadNetwork ~line 462:

- a leg meeting a corner of wedge angle θ needs `trim ≈ 8.4 / tan(θ/2)`;
- consecutive waypoints must turn less than **31.79°** (`COLLINEAR_DOT = −0.85`) or the joint
  stops being a mitre and becomes a 2-leg intersection with a deck.

### B.2 The curve law (this is the whole trick)

Bow each curved line with a raised cosine whose **stationary points land exactly on the
lattice crossings**. Then every crossing is orthogonal, the trim stays 8.40, and none of the
topology math changes at all.

```
PERIOD  = 96.00              // two block pitches
STEP    = 12.00              // waypoint spacing along the nominal line
PHASE.x = 24.00              // x-lines start 24 m before their first crossing
PHASE.z =  0.00

offset(axis, value, s):
    A = AMPLITUDE[axis][value]        // 0 for a straight line
    if A == 0: return 0
    start = (axis == 'x') ? CITY.centerZ - CITY.halfZ : CITY.centerX - CITY.halfX   // −232 / −246
    v = (s - start) - PHASE[axis]
    k = floor(v / PERIOD)
    t = (v - k*PERIOD) / PERIOD
    return A * (k % 2 == 0 ? 1 : -1) * (1 - cos(2*PI*t)) / 2
```

`offset` and `d offset/ds` are both **zero at every multiple of 48.00 from the first crossing**,
and reach ±A at every mid-block point. Successive 96 m periods flip sign, so a curved line
swings left for two blocks, then right for two.

### B.3 Which lines curve, and which must stay dead straight

| Line | Amplitude A | Why |
|---|---:|---|
| `x = −150` | **+4.00** | flanks the N–S boulevard, seen from the town square |
| `x = −54` | **−4.00** | mirror flank |
| `z = −208` | **+4.00** | district's south edge, seen on the highway approach |
| `z = −16` | **−4.00** | district's north edge, seen from the meadow |
| everything else | 0 | straight |

**Banned from curving, permanently:**

1. **`x = −102` and `z = −112` (the boulevards).** Two independent reasons, either sufficient.
   (a) Sightline: these are the two corridors along which a five-year-old can always see the
   town square. (b) Mechanical: `signalAxisOf` derives a signal's axis from its edge direction.
   A curved signalised corridor can flip axis classification between adjacent junctions and
   hand two neighbouring signals conflicting greens. That is a real bug, not a taste call.
   **Rule to encode: any edge on a signalised corridor must keep its heading within 22.5° of
   its axis; the boulevards satisfy it trivially by being straight.**
2. **`x = −198` and `z = −160`** — the two lines truncated by Bellflower Park (§C.4). Combining
   truncation with curvature is unnecessary implementer burden for zero visual gain.
3. **Any line adjacent to a boulevard** — `x = −150`… wait, that line *is* adjacent and *is*
   curved: the constraint is not adjacency but the resulting block interior. See §B.4. The
   binding rule is stated there numerically; `z = −64` is excluded by it.

### B.4 Curvature budget, measured

Built with the law above at `STEP = 12.00`:

```
max lateral deviation            4.00 m
max heading anywhere             6.72°          (limit for orthogonal-ish crossings: 12°)
max turn per joint               5.59°          (mitre limit 31.79° — 5.7× headroom)
min centre-line radius           123 m
heading AT every lattice crossing 0.1227°
  → crossing angle               89.877°
  → trim  8.4/tan(θ/2)           8.418 m        (orthogonal case: 8.400 — a 1.8 cm change)
```

At R = 123 m a street bends **22.4° across one 48 m block** — plainly visible, and the far end
of a 288 m line is 4 m off the axis. The 12.00 m chord's sagitta is `c²/8R` = 0.146 m, about
one curb height: the polyline reads as a smooth curve, not as facets.

**Block interior loss.** A curved bounding line bulges up to A into or out of the block at
mid-face. Interior along the bowed axis drops by 4.00 per curved bounding line. Combined with
§A.4:

| Bounded by | Interior |
|---|---:|
| street / street | 30.00 |
| street(curved) / street | 26.00 |
| street(curved) / boulevard | 22.50 |

**Rule, and the reason `z = −64` is not curved:** the alley section in §D splits the larger
interior as `strip | 8.00 alley ROW | strip`, and a core shopfront needs a **9.00 m** strip (the
deepest venue in the high-street cast is 9.00). So every commercial block needs a larger
interior of **≥ 26.00** on at least one axis. Curving `z = −64` would give the two blocks
(−126, −40) and (−78, −40) 22.50 on *both* axes → 7.25 m strips → no alley, no commercial
zoning. With the four lines above, every one of the 24 blocks keeps a larger interior of at
least 26.00. **Verified block by block in §D.2.**

**Plot enumeration must stop reading line values as coordinates.** `CityDistrict` currently
does `x0 = streetsX[bx] + SETBACK`. With a bow, the true boundary moves. Fix without touching
the edge representation:

- `CITY_STREETS.x` / `.z` stay the **nominal** values — they remain each line's identity, and
  every existing consumer (`buildSkyline` bounds, mask extents) keeps compiling and stays
  correct, because a 4.00 m bow is well inside the city mask's 26 m feather.
- Add `cityStreetOffsetAt(axis, value, s): number` (the function in §B.2) to RoadNetwork's
  public surface.
- Plot enumeration takes the **conservative hull**: for each block edge, sample `offsetAt` at
  2.00 m along the edge's span and take the extreme excursion *into* the block. 24 samples per
  edge, deterministic, no RNG. Then `x0 = nominal + hullOffset + setbackFor(line)`.

### B.5 Cost of curvature (this is the part that bites)

`buildGraph()` is O(n²) over raw segments and `nearestDistance` is a **linear scan** invoked by
`roadDistanceAt`, which `heightAt` evaluates for 129×129 terrain vertices plus a 512×512 splat
mask — ~280 k calls per world build. Segment count is therefore a direct multiplier on load
time.

| | today | proposed |
|---|---:|---:|
| highway segments | 21 | 21 |
| street segments | 12 | **97** (4 curved lines → 88, 8 straight → 9 incl. 2 truncated pairs) |
| alley segments | 0 | **11** |
| **total** | **33** | **129** |
| `buildGraph` pairwise tests | 528 | 8,256 (still trivial, build-time only) |
| 512×512 `heightAt` bake, linear scan | **229 ms** | **573 ms** ✗ |
| 512×512 `heightAt` bake, bucketed | — | **117 ms** ✓ |

**A uniform-grid broadphase for `nearestDistance` is a prerequisite, not an optimisation.**
Spec:

```
CELL   = 24.00                       // metres
GRID   = 22 × 22 over the 512 m world, origin (−256, −256)
insert segment i into cell (r,c) iff  distanceToSegment(cellCentre, seg) < CELL * 1.7072
                                      // = cutoff 24.00 + half-diagonal 24·√2/2
query(x,z): scan only the containing cell; start `best = CELL`, return `min(best, …)`
```

Measured on the 129-segment set: **max 21, mean 3.6 segments per cell**, and **0 mismatches**
against the linear scan for every query whose true distance is under the 24.00 cutoff (512×512
exhaustive check). Every consumer of `roadDistanceAt` cares only about distances well under
24.00 (`heightAt` uses `smoothstep(16, 4, …)`; `CityDistrict` uses ≤ 8.4), so the cutoff is
safe — but the implementer MUST assert it: any call site that compares the result against a
threshold ≥ 24.00 has to be found and fixed first.

Net effect: with the broadphase, the whole of this spec makes world build **~49 % faster than
today** despite 4× the segments.

**Landed: the real cost was not the one this section budgeted for.** The broadphase held (the
build got faster, exactly as predicted, and `field.bucketMax` reads 5 against the 21 measured
here). What bit instead was a structural consequence of §B.1 that no per-line arithmetic
catches:

> `RoadEdge.points` is four floats. A curved line is therefore a **chain of straight 12.00 m
> edges**, and *every* per-edge and per-span consumer in the codebase silently changed its input
> distribution the moment four lines bowed.

Two consumers broke, and both broke by counting rather than by looking wrong:

1. **Line ends are named by the cross line's nominal value** (`cityStreetRuns`), but a bowed
   cross line is not at its nominal value. `z = −208` passes `x = −102` at `z = −212`, so the
   boulevard stopped 4.00 short of the junction it was supposed to meet, grew a dead-end stub in
   open ground (which §2.5 forbids outright), and quietly cost the district two signalised
   T-junctions — six of its signal heads. Fixed by `cityStreetEnd()`, which corrects a run's
   endpoint by the cross line's offset there. **One correction step is exact enough to be
   exact**: both bows are stationary at a lattice crossing (§B.2), so moving the sample by the
   cross line's offset changes this line's own offset by under 0.07 — two orders of magnitude
   below the 0.15 kerb it would be measured against.
2. **Street furniture charged its 2.00 m end margin at every span end.** The margin exists to
   keep corner returns and crosswalk landings clear, and before this phase every span end *was*
   an intersection deck. On a bowed line most span ends are tessellation vertices in the middle
   of open kerb — nothing to keep clear. Charging both ends took a 12.00 m piece down to 8.00 m
   usable (one slot instead of two), and the short pieces either side of every junction went
   negative and emitted nothing at all: **a quarter of the district's street furniture vanished**
   (332 → 251 props). Fixed by paying the margin at deck ends only, using the `startDeck` /
   `endDeck` flags `RoadSpan` already carries. Props land at 340.

The generalisable warning, for whoever curves the next thing: **audit every consumer that
divides by span length, indexes by edge, or names a position by a nominal lattice value.**
Neither of these produced a visibly bent road — they produced a correct-looking district with
6 missing signal heads and 81 missing props, and only a diffed diagnostics row found them.

---

## C. Hills

### C.1 The diagnosis — the district is not flat, it is long-wavelength

Measured on the current field across the city rectangle:

```
relief                       5.63 m   (min −2.12, max +3.51)
mean grade                   2.47 %
max grade                   10.79 %   at (−240, −208)
max grade on a street line  10.74 %   at (−240, −208)
max grade on a sidewalk     10.43 %   at (−244, −201)
N–S spine rise, end to end   0.65 m
E–W spine rise, end to end   3.00 m
```

Two findings, both of which change the shape of the fix:

1. **5.63 m over a 288 m district is a 2 % average slope.** The relief is real; its wavelength
   is longer than the follow camera's view. Bubu is 1.37 m tall; a 5.6 m rise spread over the
   whole town is invisible from behind her shoulder. This confirms the coordinator's read.
2. **The current 10.7 % worst grade is not a hill at all — it is a mask artefact.** The peak
   sits at the district's south-west corner, on the outermost lattice line `x = −246`, which
   lies exactly on `CITY.halfX` = 144, i.e. dead centre of `cityMaskAt`'s 26 m feather. The
   damping term `macro * (1 − 0.5·city)` shears the macro field across that 52 m ramp. Proof by
   experiment: **raising** the city damping makes it worse, not better —

   | city damping | relief | max street grade |
   |---|---:|---:|
   | 0.50 (today) | 5.63 | 10.74 % |
   | 0.65 | 5.07 | 12.01 % |
   | 0.80 | 4.50 | 13.63 % |

   So "damp the city harder to flatten the streets" is exactly backwards, and any amplitude
   tuning done without fixing the feather is tuning against an artefact.

### C.2 Answering the question directly: amplitude, wavelength, or authored landforms?

**(a) More amplitude: no.** Macro amplitude scales grade linearly. Doubling it doubles the
worst street grade with no gain in legibility, because the wavelength is still 294 m.

**(b) Shorter wavelength: actively harmful, and this is the key insight.** In an fBm with
lacunarity 2 and gain 0.5, every octave contributes *the same* peak slope: octave n has
amplitude A/2ⁿ and wavelength λ/2ⁿ, so A/λ is constant. Macro's four octaves are
9.52 m @ 294 m, 4.76 @ 147, 2.38 @ 73.5, 1.19 @ 36.8 — each worth ~6.5 % of slope, but the top
two contribute only 20 % of the amplitude. **Short wavelengths are where the grade budget goes
and where the readable relief does not come from.** The correct move is the opposite: remove
the short wavelengths inside the city.

**(c) Authored landforms: yes — this is the answer.** A named hill the town can see, plus two
broad rises, with slopes bounded analytically. For a raised-cosine dome
`H · ((1 + cos(π·d/R))/2)²`, the maximum slope is exactly

```
|∇h|max = 2.0396 · H / R          (at d/R = 1/3)
```

and both the value and the slope are **zero at d = R**. That is the design lever: place a dome
so that `R` ≤ its distance to the nearest street, and the dome leaks *exactly nothing* onto
that street. Bellflower Hill uses this.

**Recommendation = (c) + a targeted (b)-inverse, in three parts.**

### C.3 The recommended `heightAt`, as concrete numbers

```ts
// worldMap.ts — new/changed constants
const macroNoise       = createFbm(WORLD.seed, 4);   // unchanged
const macroSmoothNoise = createFbm(WORLD.seed, 2);   // NEW: same seed, first two octaves only
const CITY_DAMP_FEATHER = 64;                        // NEW (cityMaskAt keeps its 26 for splats)
const CITY_MACRO_DAMP   = 0.5;                       // UNCHANGED — do not raise it, see C.1
```

```ts
export function heightAt(x: number, z: number): number {
  const damp  = cityDampMaskAt(x, z);   // rectMask(CITY, feather 64) — grade only
  const city  = cityMaskAt(x, z);       // rectMask(CITY, feather 26) — unchanged, detail only
  const field = fieldMaskAt(x, z);

  // 1. Long-wavelength macro. Inside the district, cross-fade to the 2-octave version:
  //    identical amplitude in octaves 1-2, octaves 3-4 (λ 73.5 m and 36.8 m) removed.
  //    0.8 = scale4/scale2 = (1/(1.875·0.7)) / (1/(1.5·0.7)) — keeps octaves 1-2 at the
  //    exact absolute amplitude they already have.
  const rough  = macroNoise(x * 0.0034, z * 0.0034) * 12.5;
  const smooth = macroSmoothNoise(x * 0.0034, z * 0.0034) * 12.5 * 0.8;
  const macro  = (rough + (smooth - rough) * damp) * (1 - CITY_MACRO_DAMP * damp - 0.25 * field);

  // 2. Detail — unchanged in every respect.
  const meso  = mesoNoise(x * 0.0115, z * 0.0115) * 3.1;
  const micro = microNoise(x * 0.052, z * 0.052) * 0.55;
  const roadFlat = smoothstep(16, 4, roadDistanceAt(x, z));
  const flatten  = clamp01(Math.max(city, field * 0.9, roadFlat * 0.85));
  const detail   = (meso + micro) * (1 - flatten);

  // 3. Authored landforms. Added AFTER the city damping so the town keeps them.
  return macro + detail + landformsAt(x, z);
}

/** C¹ dome: value and slope both zero at d = R. Max slope = 2.0396·H/R. */
function dome(x: number, z: number, cx: number, cz: number, R: number, H: number): number {
  const d = Math.hypot(x - cx, z - cz) / R;
  if (d >= 1) return 0;
  const t = 0.5 + 0.5 * Math.cos(Math.PI * d);
  return H * t * t;
}

function landformsAt(x: number, z: number): number {
  return (
    dome(x, z, -210, -150, 200, 4.5)    // Sunrise Rise   — max slope 4.59 %
    - dome(x, z,  -30,  -56, 170, 3.5)  // Willow Dip     — max slope 4.20 %
    + dome(x, z, -198, -160,  48, 4.0)  // Bellflower Hill — max slope 17.0 %, park only
  );
}
```

### C.4 Bellflower Hill and the park super-block

> **Correction (landed in Phase 3).** H is **4.0**, not the 5.0 written throughout this
> section, and the spiral's geometry is not the one described below. Both changes come from
> the same measurement; see the Phase 3 block at the end of §C.6 before trusting any number
> in the next four paragraphs.

The 5.0 m dome at (−198, −160) with R = 48 is centred on the lattice node at the middle of a
**2 × 2 block park** spanning `x ∈ [−246, −150]`, `z ∈ [−208, −112]`. Its four bounding streets
sit at exactly 48.00 m, where the dome's value and slope are both zero — so it contributes
literally nothing to any street. Measured leak onto the (curved) boundary street `x = −150`:
0.0014 m of height and 0.14 % of grade.

The park's two interior lattice lines are truncated:

- `x = −198` runs `z ∈ [−232, −208]` and `z ∈ [−112, 8]`, T-terminating on `z = −208` and
  `z = −112`;
- `z = −160` runs `x ∈ [−150, 42]` only, T-terminating on `x = −150` (its western stub is
  degenerate — the park reaches the district edge — and is dropped).

§2.5 explicitly permits a park entrance or T-termination as the end of a run, and every
termination is a public junction, so **no dead end is created**. Both T-nodes have 3 legs →
`'stop'` control → stop bar and crosswalks, all from existing code paths.

Measured hill: **crest 10.92 m, prominence 6.07 m over the mean of its four boundary streets**
(W 6.13, E 3.76, S 4.15, N 5.37). 6.07 m is 4.4× Bubu's height — a landmark, visible from the
town square 107 m away.

**Getting up it at a legal grade:** — *this is the "§C.9" that eight code comments cite; the
spiral has never had a section of its own and the number is a leftover from an earlier draft.
Follow those references here.* — one authored `path`-class spiral, 2.60 m wide, from the
park's east entrance (−150, −160) around the crest, radius 48 → 12 m over 1.5 turns —
**50 edges, 204.8 m** — parametrised `r(s) = 48 − 36·s`, `θ(s) = 1.5·2π·s³`. It enters the
road graph as a `path` polyline so it gets the same corridor flattening, the same ribbon and
the same grade audit as every other route.

The angle is **cubic on purpose**: `dθ/ds = 0` at `s = 0`, so the path leaves the junction
heading due west, exactly continuing the `z = −160` street the park truncates. Parametrised
on angle instead it would leave *tangentially* — running 2.8 m off the `x = −150` carriageway
and parallel to it, laying a footpath down the middle of that street's pavement.

Two constraints on the resampler that are not aesthetic:

- The **first chord is 13.0 m** (`street.rightOfWay / 2 + 4.0`), because `buildSidewalkGraph`
  trims a shared-surface run back by the crossing road's half right-of-way and *drops it
  outright* if the trim exceeds the edge. A 6 m first chord would delete the run on the one
  path edge touching the junction — and the corner loop only links runs registered for edges
  incident to that node, so the whole 204.8 m would be drawn but unreachable on foot.
- The **turn cap is a grade control**; see the Phase 3 block in §C.6.

Measured grades are in §C.6. Note that `path` is deliberately absent from `CITY_CLASSES`, so
footpaths are not packed into the distance field and nothing is pushed away from one — which
also means `roadProfileAt`, `surfaceAt` and `pedestrianSafeAt` cannot see them. Harmless
today (a path's band is `sidewalk`, the surrounding park is `offroad`, both restable), but it
is why `world.roads.field.footpaths` exists: it is the only counter that would move if the
spiral disappeared.

### C.5 Grade budget — the numbers to gate on

| Surface | Cap | Rationale |
|---|---:|---|
| Carriageway centre line | **8.0 %** | measured over an 8.00 m central difference |
| Sidewalk centre line | **8.0 %** | same surface family; matches §2.1's `path` ≤ 8 % |
| Park path | **8.0 %** | as above |
| Terrain anywhere a player walks | **30 %** | keeps `Terrain.ts`'s "never steeper than ~30°" note true and keeps triplanar unnecessary |
| Plot pad | **0 %** | see §C.7 |

**Is the current field already out of budget?** Yes — marginally, and only at the district's
corners. The 10.74 % street peak is at (−240, −208) and the ~11.3 % district peak the
coordinator measured at (−6, 8) is *outside* the built lattice (the city spans
x ∈ [−246, 42], z ∈ [−232, 8]; the lattice only reaches z = −16). Both are feather artefacts
(§C.1), not hills. So: **no explicit road grading term is needed.** Widening the damp feather
to 64 and removing macro octaves 3–4 inside the city fixes the cause; explicit corridor
levelling would be a second mechanism for a problem that no longer exists, and it would
introduce Voronoi seams at junctions. Do not build it.

> **Correction (landed in Phase 2).** The sentence above is wrong on one point of fact, and
> the error mattered: **(−6, 8) was inside the built lattice.** The cross *streets* only
> reached z = −16, but `buildGraph` emitted each north–south line spanning the full
> `CITY.halfZ`, so `x = −6` ran 24.00 past its last cross street and terminated at
> (−6, 8) in open ground. Fourteen such stubs existed, 336 m in total.
>
> Applying only this section's prescription therefore made the peak **worse** — 11.39 %,
> up from the 10.74 % baseline — because a wider feather is a longer ramp for a stub that
> sits inside it. The fix is the one §2.5 already implied and §2.8 now states: **trim every
> lattice line to the outermost cross lines.** Street violations went 18 → 0 with it; the
> feather widening and the octave removal are still both required, but they are not
> sufficient alone.
>
> Cost of the trim, all verified benign: spans 98 → 84, crosswalks 136 → 114, stop signs
> 92 → 72, signals 44 → 42 (all 12 signalised nodes survive; two arterial crossings became
> 3-leg T-terminations and each shed one mast). Street dead ends 14 → 0, leaving only the
> three pre-existing highway termini at the world edge. City structure is untouched —
> plots 57, `plotsUnfit` 0, `venuesUnplaced` [].

### C.6 Predicted result — verify against exactly these numbers

Measured on the full proposed world (curved lattice, alleys, boulevards, all three landforms,
bucketed distance field). Probe: heights on a 2 m grid over `x ∈ [−246, 42]`, `z ∈ [−208, −16]`;
grades by central difference over an 8.00 m span, sampled at 1 m along every road centre line
and along both sidewalk centre lines at ±7.20 m lateral.

| Metric | today | **proposed** |
|---|---:|---:|
| District relief | 5.63 m | **15.02 m** (min −4.08, max +10.93) |
| Max terrain grade | 10.79 % | **25.29 %** at (−184, −168) — Bellflower Hill lawn |
| **Max carriageway grade** | **10.74 %** | **7.51 %** at (−246, −76) |
| Carriageway samples over 8 % | 8 / 1648 | **0 / 3019** |
| Max sidewalk grade | 10.43 % | **7.29 %** |
| Sidewalk samples over 8 % | 7 / 2193 | **0 / 4352** |
| N–S boulevard rise, end to end | 0.65 m | **2.09 m** |
| E–W boulevard rise, end to end | 3.00 m | **7.74 m** |
| 512² `heightAt` bake | 229 ms | **117 ms** |

The E–W boulevard climbing 7.74 m from end to end is the headline: walking the main street
from the west gate to the east gate is a five-and-a-half-Bubu descent, and the town hall
tower stays in sight the whole way.

**Fallback if the landforms are cut** (measured): 2-octave city macro + feather 64 +
Bellflower Hill only → relief **7.97 m**, max carriageway grade **6.84 %**, 0 samples over cap.
Still 1.4× today's relief with a 36 % *reduction* in worst grade.

**What Phase 2 actually landed**, via `gradeReport()` on the live world — the two grade rows
hit the predicted numbers to four decimal places, and the relief row deliberately did not:

| Metric | baseline | predicted | **Phase 2 measured** |
|---|---:|---:|---:|
| District relief | 5.64 m | 15.02 m | **10.57 m** — Bellflower Hill deferred |
| Max carriageway grade | 10.74 % | 7.51 % | **7.5069 %** |
| Carriageway + sidewalk samples over 8 % | 21 | 0 | **0** |
| Max sidewalk grade | 10.43 % | 7.29 % | **7.2854 %** |
| Max terrain grade | 10.79 % | 25.29 % | **12.83 %** (= 7.3°) |
| Max highway grade (outside the district) | 9.85 % | — | **9.08 %**, 32 samples over cap |

Relief lands at 10.57 rather than 15.02 because **Bellflower Hill is not in this phase**. Its
R = 48 equals the block pitch, which is what makes it flat at all four bounding streets — but
only if the two lattice lines through its centre are truncated into a park super-block first
(§C.4). That truncation changes node degrees, and therefore the signal set, and removes four
blocks from the plot enumerator, so it belongs with the park zone in Phase 3, not ahead of it.
Sunrise Rise (R 200, H 4.5 → 4.59 % max) and Willow Dip (R 170, H −3.5 → 4.20 %) carry the
relief until then.

#### What Phase 3 landed — and why H is 4.0, not 5.0

| Metric | Phase 2 | **Phase 3 measured** |
|---|---:|---:|
| District relief | 10.57 m | **14.03 m** (min −4.08, max +9.94) |
| Max carriageway grade | 7.5069 % | **7.5069 %** — unchanged, still at (−246, −76) |
| Max sidewalk grade | 7.2854 % | **7.2854 %** — unchanged, still at (−238.8, −35) |
| Carriageway + sidewalk samples over 8 % | 0 | **0** |
| Carriageway / sidewalk samples audited | 3039 / 4954 | **3262 / 5400** |
| Max terrain grade | 12.83 % | **21.55 %** at (−186, −170) — Bellflower Hill lawn |
| Footpath edges / length | — | **50 / 204.8 m** |

The two grade rows being *bit-identical* to Phase 2 is the result worth reading: the park's
spiral is not merely under the 8 % cap, it is under the network's pre-existing worst, so it
did not become the binding constraint anywhere.

Getting there cost two constants, and **the first cut of this phase failed the gate with 19
samples over cap** — worth recording because the mistake is not obvious:

1. **A chord is steeper than the arc it approximates.** `gradeReport` samples the *ribbon*,
   which is a polyline, not the smooth spiral the polyline stands for. A chord subtending
   angle `φ` sags inside its arc by `r·φ²/8`, so at the chord's ends the radial rate is
   inflated by `4·sagitta/L = φ/2`. The spiral's true radial fraction is only 0.129, so a
   20° joint ran its chord ends at `0.129 + 0.175` — **2.4× the design grade**. Designed
   2.70 %, built 6.4 %. `PARK_PATH_MAX_TURN` is therefore a grade control, not a smoothing
   preference; it is now 0.20 rad (11.5°), still inside `COLLINEAR_DOT`'s 31.8° so every
   vertex mitres rather than growing a two-leg deck.
2. **The park is not flat under the dome.** The city macro adds ≈ 3 % of its own across the
   park, and grade gradients add as vectors. 6.4 % of ribbon on 3 % of ground is 9.4 %, which
   is what the gate reported. H dropped 5.0 → 4.0 to buy the margin back; the hill still
   stands 4.0 m over its own rim and reads unmistakably as a landmark.

Both constants were tuned together against the same measurement and **moving either one
alone re-opens the gate**. The cross-references in `landformsAt` and `PARK_PATH_MAX_TURN`
say so at both sites.

A third defect fell out of the same audit: the resampler's terminal vertex could land 2 cm
from its anchor, and a 2 cm graph edge has an ill-conditioned bearing — which is how a
polyline with an 11.5° turn cap was measuring 21° joints. `PARK_PATH_MIN_CHORD` (1.0 m) now
drops sub-minimum vertices, except the terminal one, which replaces its predecessor so the
spiral still ends on the curve.

The 32 remaining over-cap samples are all **outside the city rectangle** — 26 on open-country
highway carriageway, 6 on boundary-street footway hanging 7.2 m past the district edge — and
are reported under `outsideDistrict`, not gated. §2.8 of WORLD_STANDARDS records why.

### C.7 What hills actually break (it is not walking)

The motor has `slopeLimitDeg` 46° (= 103 % grade) and applies **no speed penalty for grade** —
`walk` is 5.20 m/s uphill and down. So "walking feels like work" is not a risk here; on the
steepest street in the proposed town (7.51 %) she gains 0.39 m/s of altitude and loses nothing.
The real costs are elsewhere, and each needs a fix landed with the terrain:

1. **Buildings.** Kit models are placed at `heightAt(centre)`. A 15.00 m building on a 7.5 %
   grade has corners 0.56 m out. **Fix: level the pad.** Each plot gets a flat pad at
   `heightAt(plotCentre)` and a plinth skirt down to the terrain at its perimeter, capped at
   0.60 m; where the drop exceeds 0.60 m the plot is stepped, and where it exceeds 1.20 m the
   plot is rejected (`plotsUnfit`). Measured worst plot corner drop in the proposed field:
   0.61 m, so exactly one step case exists — cheap.
2. **Vehicles.** `TrafficSystem` seats a car on the ground with no pitch. A 6.00 m car on a
   7.5 % grade buries its nose 0.45 m. **Fix: sample ground at front and rear axle, pitch the
   body by `atan2(Δy, wheelbase)`.** Two extra height samples per vehicle per frame.
3. **Camera.** Verify the follow rig does not clip terrain on the hill — the two new states
   `district:hill` and `district:hilltop` exist precisely so this is testable. Both frame
   Bellflower Hill, so both land in Phase 3 with it; registering them earlier would have
   given two states that show nothing they claim to show, which CLAUDE.md bans as no-op
   hooks. Phase 2 registers `district:relief` instead — the E–W boulevard where it rides
   3.76 m up over Sunrise Rise, which is relief this phase can actually prove.
4. **Road cross-slope.** `buildRoadMesh` samples ground at *each* cross-section point, so a
   ribbon inherits the terrain's lateral roll. At ≤ 8 % that is ≤ 0.72 m across an 18.00 m ROW
   and reads as a road following the land, which is correct and desirable. It only becomes a
   problem above ~12 %, which this spec never produces. **No change required** — noted so the
   next person does not "fix" it.
5. **Scatter.** Trees on the park lawn (now 21.5 % at its steepest) are the point of the park.
   `ScatterField`'s slope gate is not the blocker — **every scatter layer rejects inside the
   city mask outright**, so Bellflower Hill landed bald. **Fixed in Phase 5** by a second,
   additive weight channel rather than by poking a hole in the city mask; see §C.8. The
   pavilion, pond and bandstand are still open (item 9 below).

### C.8 Park planting — a second weight channel, not a hole in the city mask

The obvious fix is to exempt the park rectangle from `cityMaskAt`. It is the wrong fix twice
over: the city mask is also what keeps trees out of the *streets* bounding the park, and every
wild layer's weight function is tuned for open country — feeding it park ground gives a
woodland, not a lawn.

Instead `parkMaskAt(x, z)` is a separate 0–1 field and `Layer` gains an optional `park(c)`
weight. The acceptance test sums them:

```ts
const parkWeight = layer.park && context.park > 0 ? layer.park(context) * context.park : 0;
if (roll > layer.weight(context) + parkWeight) continue;
```

The sum needs no branch and produces no seam, because `weight` is already 0 wherever `park`
is non-zero — every wild layer rejects on `city`, and a park is `city` 1.0.

Two constants, and **they are deliberately different numbers**:

- `PARK_MASK_FEATHER` = `arterial.rightOfWay / 2 + 4.0` = **16.5 m** — the keep-out from the
  park's edge, so nothing plants into the bounding streets' pavements or sight lines.
- `PARK_MASK_RAMP` = **8.0 m** — how far past the keep-out the mask takes to saturate. Reusing
  16.5 here would be the easy mistake: the rectangle is 96 m across, so its inset only reaches
  48, and ramping over another 16.5 would leave the mask below 1 outside a 30 × 30 core — a
  park whose planting never reaches full density anywhere it can be seen from the street.

Which layers get a `park` weight is a design statement, and absence is meaningful: **`rocks`,
`outcrops` and `deadwood` deliberately have none.** A municipal park does not have scree or
fallen timber in it.

| Layer | Park weight | Reads as |
|---|---|---|
| `trees` | `0.5 · (1 − 0.82·crest)`, rejected above slope 0.4 | planted, not clustered; the summit is a clearing at 18 % of the skirt's density, leaving room for the pavilion |
| `shrubs` | `0.55 · smoothstep(0.36, 0.72, bed)` | beds, from the same scrub noise the wild layer uses |
| `tufts` | flat `0.07` | a fifth of the meadow rate — park grass is mown |
| `flowers` | `(0.3 + 0.45·crest) · smoothstep(0.3, 0.66, bed)` | densest at the crest, so the landmark reads as flowering |

`crest = smoothstep(26, 12, |p − parkCentre|)`. Its inner edge is `PARK_PATH_INNER_RADIUS`, so
the tree clearing is exactly the ground the spiral encircles. `parkCrestDistance` derives the
centre from `cityParkRect()` rather than writing (−198, −160) down a third time.

Planting also needs a keep-out from the spiral itself, and this is the one place where
`path`'s absence from `CITY_CLASSES` (§C.4) bites: the distance field cannot see footpaths, so
`plantableAt` could not either. `buildGraph` now packs `pathSegments` and exports
`footpathDistanceAt`; `plantableAt` rejects within `FOOTPATH_PLANTING_CLEARANCE` =
`path.rightOfWay / 2 + 0.4` = **1.70 m**. Nothing else consumes the new pack, so the field's
class-blindness is unchanged for every other caller.

**Measured** (mobile capture, `district:hilltop`): props 4,279 → **4,346** (+67), prop
triangles 458,083 → **464,212** (+6,129), prop chunks 52 → 54, colliders 1,455 → 1,462.
`gradeReport()` is bit-identical — `samplesOverCap 0`, `maxCarriageway 0.0750690`,
`maxSidewalk 0.0728540`, 3262 / 5400 samples — and `zoningReport()` is unchanged (24 blocks,
68 plots, `violations 0`, `downgraded 0`).

#### The float32 endpoint defect this uncovered

Planting the park is what made a pre-existing graph bug visible: the first capture showed
**~10 cream quads scattered across the lawn** and gaps where the spiral drew no ribbon at all.

The cause is not in the park code. `buildGraph` decides whether a node sits at an edge's *end*
or in its *interior*, and it was testing that in the parametric coordinate `t` against a 1e-6
relative epsilon. But `edge.points` is a `Float32Array` while the node table is float64, so a
node sitting exactly on an endpoint reproduces with ~1.5e-5 m of coordinate error at
coordinates of order 200 — and dividing that by a **short** edge inflates it into a `t` error
far larger than 1e-6. On the spiral's 2.4 m chords, **24 shared vertices read as mid-edge**.
Each grew a phantom third leg direction, which promoted a mitred bend into a full
intersection; the intersection's deck laid a sidewalk patch (the cream quad), and its
approach trim swallowed the tiny edges either side, which is where the ribbon vanished.

The fix is to test the endpoint **in metres**: `ENDPOINT_EPSILON` = 1 mm, three orders of
magnitude above the float32 noise and three below the smallest real T-junction offset.

| Metric | before | **after** |
|---|---:|---:|
| `world.roads.intersections` | 71 | **47** |
| `world.roads.spans` | 161 | **188** |
| `world.roads.triangles` | 67,156 | **65,752** |

Read the 47 against the **pre-park baseline of 59**: the fix removes 12 phantom decks that
were already sitting on ordinary city streets before the park existed. Everything else is
unchanged — crosswalks 122, signals 41, stop signs 81, `roads.props` 340, curvature
`{curvedEdges 80, maxTurnDeg 28.96, maxStreetTurnDeg 5.589, maxTrim 11.92}`, footpaths
`{edges 50, length 204.8}`.

The general lesson, which applies to any future authored polyline: **a tolerance that is
relative to edge length is not a tolerance on a graph with mixed edge lengths.** The lattice's
24–48 m edges hid this for four phases.

---

## D. Zoning as an enforced rule

### D.1 The zones

`DOWNTOWN_RADIUS` (CityDistrict ~line 137, `min(96, 0.55·hypot(144,120))` = 96.00) is today
the entire zoning system: it picks a cell size and nothing else. Replace it with a **pure
function of the block centre**, returning one of four zones. No randomness; unit-testable.

```ts
export type Zone = 'civic' | 'commercial' | 'residential' | 'park';

export function zoneOfBlock(cx: number, cz: number): Zone {
  if (cx >= PARK.x0 && cx <= PARK.x1 && cz >= PARK.z0 && cz <= PARK.z1) return 'park';
  const d = Math.hypot(cx - CITY.centerX, cz - CITY.centerZ);
  if (d <= 40) return 'civic';           // the four blocks touching the boulevard crossing
  if (d <= DOWNTOWN_RADIUS) return 'commercial';   // 96.00
  return 'residential';
}
```

| Zone | Blocks | Permits | Alley | Parking rule | Frontage target | Max storeys |
|---|---:|---|---|---|---:|---:|
| `civic` | 4 | town hall, school, library, clinic, plaza, fountain, bandstand | no | none (visitors use the boulevard's kerb) | 24.00 (1 plot/block) | 4 |
| `commercial` | 7 | shops, cafés, kiosks | **required** | **required — see D.5** | 15.00 | 3 |
| `residential` | 9 | houses, small venues, garden | no | 1 driveway bay off the street | 15.00 | 2 |
| `park` | 4 | paths, pond, bandstand, the hill | no | none | — | 1 |

Cell targets per zone replace the single `TARGET_CELL_DOWNTOWN` / `TARGET_CELL_SUBURBAN` pair.
`CELL_MARGIN` 0.94 applies to **frontage only**; plot **depth** allowance is the strip depth
exactly, because a shop's rear wall stands on the alley's flush verge (a `lane` has no curb) —
that is what a real alley wall is.

### D.2 The resulting district (verified block by block)

**This table is the LANDED result, read back from `zoningReport()`, and it is not the one
this spec first predicted.** Two things moved it, and both are worth reading before trusting
any number derived from the old table:

1. **§B.4's curve bows have not landed.** Interiors here are per-class setbacks (§A.3) on the
   straight lattice, so they come out **26.50 / 30.00**, not the predicted 22.5 / 26.0. Every
   downstream figure — strip depth, frontage, the §D.5 margins — is larger than predicted, so
   the rule passes with more room, not less. Re-derive them when §B lands.
2. **The Meadow Highway is routed through the town square.** Its authored polyline starts at
   `(−126, −112)` — dead centre, on the arterial — and climbs to `(−126, −4)`, bisecting the
   `x ≈ −126` lattice column. The §D.1 highway veto therefore fires on **civic** blocks, not
   just commercial ones, and it ate two of the four. See the civic-promotion rule below.

| Block centre | d | Zone | Interior X × Z | Alley bisects | Strip depth | Plots | Blocked |
|---|---:|---|---|---|---:|---:|---:|
| (−222, −184) | 140.0 | park | 30.00 × 30.00 | — | — | 0 | 0 |
| (−174, −184) | 101.8 | park | 30.00 × 30.00 | — | — | 0 | 0 |
| (−127.75, −184) | 76.5 | civic *(promoted)* | 26.50 × 30.00 | — | — | 1 | 0 |
| (−76.25, −184) | 76.5 | **commercial** | 26.50 × 30.00 | z | **11.00** | 4 | 0 |
| (−30, −184) | 101.8 | residential | 30.00 × 30.00 | — | — | 4 | 0 |
| (18, −184) | 140.0 | residential | 30.00 × 30.00 | — | — | 4 | 0 |
| (−222, −137.75) | 122.7 | park | 30.00 × 26.50 | — | — | 0 | 0 |
| (−174, −137.75) | 76.5 | park | 30.00 × 26.50 | — | — | 0 | 0 |
| (−127.75, −137.75) | 36.4 | civic | 26.50 × 26.50 | — | — | 1 | 0 |
| (−76.25, −137.75) | 36.4 | civic | 26.50 × 26.50 | — | — | 1 | 0 |
| (−30, −137.75) | 76.5 | **commercial** | 30.00 × 26.50 | x | **11.00** | 4 | 0 |
| (18, −137.75) | 122.7 | residential | 30.00 × 26.50 | — | — | 4 | 0 |
| (−222, −86.25) | 122.7 | residential | 30.00 × 26.50 | — | — | 4 | 0 |
| (−174, −86.25) | 76.5 | **commercial** | 30.00 × 26.50 | x | **11.00** | 4 | 0 |
| (−127.75, −86.25) | 36.4 | residential *(VETO)* | 26.50 × 26.50 | — | — | 4 | 4 |
| (−76.25, −86.25) | 36.4 | civic | 26.50 × 26.50 | — | — | 1 | 0 |
| (−30, −86.25) | 76.5 | **commercial** | 30.00 × 26.50 | x | **11.00** | 4 | 0 |
| (18, −86.25) | 122.7 | residential | 30.00 × 26.50 | — | — | 4 | 0 |
| (−222, −40) | 140.0 | residential | 30.00 × 30.00 | — | — | 4 | 0 |
| (−174, −40) | 101.8 | residential | 30.00 × 30.00 | — | — | 4 | 0 |
| (−127.75, −40) | 76.5 | residential *(VETO)* | 26.50 × 30.00 | — | — | 4 | 4 |
| (−76.25, −40) | 76.5 | **commercial** | 26.50 × 30.00 | z | **11.00** | 4 | 0 |
| (−30, −40) | 101.8 | residential | 30.00 × 30.00 | — | — | 4 | 0 |
| (18, −40) | 140.0 | residential | 30.00 × 30.00 | — | — | 4 | 0 |

**4 park + 4 civic + 5 commercial + 11 residential = 24.** 68 plots, 20 of them commercial,
`downgraded 0`, `violations 0`. Strip depth is 11.00 everywhere — above the predicted 9.00
because the interiors are larger, not because the rule loosened. "Alley bisects" names the
interior dimension the alley cuts in half; the alley itself **runs along the other axis**.

**The civic-promotion rule.** The veto is not a per-block decision, so `buildBlocks` runs two
passes. Pass 1 nominates a zone from the block centre and lets the highway overrule
`commercial` **or** `civic` down to `residential`. Pass 2 counts how many civic nominations the
veto destroyed and promotes that many of the nearest un-intruded **commercial** blocks into the
civic ring — nearest first, index as the tie-break, so it is deterministic. Without it the town
hall and the school had nowhere legal to stand while commercial frontage sat empty two blocks
out. `zoningTotals().civicPromoted` counts the repairs (currently **1**; `highwayVetoed` is 2,
of which one was commercial and needed no replacement).

**This is a workaround, not a fix.** A highway climbing out of the town square is a real
world-design defect and stays on the §C backlog. The promotion rule keeps the civic core at
four blocks while that routing exists; it does not make the routing correct.

**Plot-level blocking uses the plot RECTANGLE.** The first draft tested the circumscribed
circle — `authoredHighwayDistanceAt < halfDiagonal + clearance` — and condemned the civic plot
at (−127.75, −137.75): the plot is 26.50 square so its half-diagonal is 18.74, the highway ends
25.80 away at the square, and 18.74 + 8.40 > 25.80 declared a plot the highway never approaches
unbuildable. It also disagreed with `highwayIntrudes`, which samples the block rectangle, so the
block table said "buildable" and the plot table said "yard" about the same ground.
`highwayBlocks()` now delegates to `highwayIntrudes`: **one test, one rectangle, one answer.**
8 plots are blocked, all of them in the two vetoed blocks.

### D.3 How an alley is generated

**An alley is a real `lane`-class road in the graph, not a decorative strip.** That is the
whole point: it inherits the ribbon, the distance field, the collision, the traffic-free
shared surface and the diagnostics for free.

```
For each commercial block:
  axis  = (interiorX >= interiorZ) ? 'x' : 'z'      // bisect the LARGER interior
  the alley is the straight line through the block centre along that axis,
  running from the centre line of one bounding street to the centre line of the other
  profile = 'lane'   (ROW 8.00, carriageway 6.40 shared surface, verges 0.80,
                      no curb, NO_MARKINGS, speed 3.5 m/s)
```

**Landed: 5 alleys, not 7, and they are not all parallel.** The commercial count fell to 5
(§D.2), and because the bisect rule picks the larger interior, three blocks bisect x and two
bisect z — so three alleys run north–south and two run east–west. `world.roads.field.profiles`
reads `lane: 5`; that count is the gate, and it is the same number as `zoning.alleys`.

There is no four-way alley crossing on the boulevard any more: no two alleys share a mouth, so
every mouth is a T-junction. The signal set is unchanged at **42** — the pre-alley baseline —
which is the regression gate §D.3 exists to hold. (Phase 4 moves that baseline to 41; the one
head is spent on the park, and §F.3 attributes it.)

**Phase 4 correction: the bisect rule above is wrong, and the straight lattice was hiding it.**
Picking the larger interior is a *shape* preference. Bisecting `x` puts every shop on the
block's two `x` lines, so §D.5 rule 3 — which spends no new corridor width and simply takes the
kerbside parking band the profile already has — requires that **both** fronting lines carry one.
The `arterial` profile has no parking band at all. On the straight lattice the shape answer never
once picked an axis whose fronting lines were boulevards, so the two rules never disagreed and
the omission cost nothing.

Bowing `x = −150` shaved 4.00 m off `interiorX` for the blocks at `(−176, −86.25)` and
`(−28, −86.25)`, taking them from 30.0 to 26.0 against an `interiorZ` of 26.5. The shape answer
flipped to `z`, which put four shopfronts on the boulevard `z = −112`, which has no kerb to park
at — `kerbBay` came back null and all four plots downgraded to residential. `commercialPlots`
20 → 16, `downgraded` 0 → 4. A 4-metre geometry change, two blocks away, deleted a fifth of the
commercial district.

The rule is now two tests in this order:

```
serviceable(axis) := both lines the axis fronts have a kerbside parking band
axis = serviceable(byShape) ? byShape                       // 1. legality
     : serviceable(other)   ? other                         // 2. …then shape
     : byShape                                              // neither: §D.5 failure path
```

Serviceability is a **legality test, not a preference to weigh**: an axis whose fronting lines
cannot park is not a worse plot, it is an illegal one. With neither axis serviceable the block
keeps the shape answer and its plots downgrade downstream through §D.5 as normal — never a
silent rejection, which would punch a hole in the street wall. Restores `commercialPlots 20 ·
downgraded 0` exactly.

**The alley mouths also had to be snapped onto the bowed streets.** A mouth authored at a
bounding street's nominal value can miss where that street actually runs by up to 4.00 m, and
`buildGraph` would then either weld a junction into open pavement or fail to weld one at all.
Both endpoints now go through `cityStreetOffsetAt`.

Deck cost check: a `lane` leg's trim is `3.20 + CORNER_RADIUS 3.00` = 6.20; the street legs at
a mid-block T trim at 8.40. Remaining street span per half-face = 24.00 − 8.40 − 8.40 = 7.20 m,
above `MIN_SPAN` 1.2 — no span is lost, though street furniture cadence thins on those faces
(expected, and visible in `world.roads` span counts).

**Alleys must be walkable, or the whole idea fails for the audience.** Two one-line changes:

- `pedestrianSafeAt` currently returns true only for `sidewalk`/`verge`/off-ROW. A `lane` is a
  **shared surface** by §2.1's own definition; returning false there tells NPCs the alley is a
  place to get run over. **Change: `travel` on a `lane` is pedestrian-safe.**
- `buildSidewalkGraph` skips profiles with `curbHeight <= 0`, so alleys get no walk nodes.
  **Change: for `lane` edges, emit walk nodes along the centre line at the standard 4.00 m
  sample spacing, crossing code `CROSS_NONE`.** NPCs then route through alleys, which is what
  makes them feel like part of town instead of a service corridor.

**Third change, found by the regression it caused.** `tests/townsfolk.spec.ts` gates on the
BAND under an NPC's feet and treats every `travel` band as a carriageway. That predates alleys
and it is wrong for them: a lane is 6.40 of `travel` end to end with no footway, so the moment
alleys landed the spec started convicting the delivery-yard cast of standing in traffic — two
offenders per run, at `cls 'lane'`, `band 'travel'`, `lateral 3.099`, which is the alley's own
walk node. **`npcCensus` publishes `road` (the class) alongside `surface` (the band), and the
band test applies only to classes that HAVE a footway.** A band without its class cannot answer
the question the census exists for, and a spec that has been quietly failing for two landings
is not coverage.

### D.4 Alley safety and dressing (this is the kids-UX gate)

| Rule | Value | Why |
|---|---|---|
| Width | 8.00 ROW / 6.40 running surface | 4.5× the 1.42 minimum passable gap |
| Both ends | public street junctions | never a dead end; **max 24.00 m to daylight** |
| Overhead | **none** — no arch, no bridge, no roof | sky visible from every point; keeps it lit |
| Lamps | 4.50 m, 2 per alley at the quarter points (12.00 and 36.00) | 24.00 m pitch |
| Props | ≤ 1.20 m tall, ≤ 0.90 m footprint | below a 1.37 m chibi's sightline |
| Colour | rear façades use the same 6-colour body palette as the street front | ART_BIBLE §6.1 ban 3 and §9 check 11: no `#7F7F7F`-family surface dominance; Warm Slate `#7B7382` is asphalt-only |
| Signature | 1 painted mural panel + 1 bunting run per alley | seeded from `SEED_OFFSET.alleys` |
| Left turn out of an alley onto the boulevard | blocked by the 2.20 planted median | geometry, not signage |

### D.5 The rule: a commercial plot MUST have alley access and parking

**Legality test.** A plot zoned `commercial` is legal iff all four hold:

1. **Rear alley access** — its rear boundary is coincident with an alley ROW edge for at least
   **8.00 m** (a 6.00 m loading bay plus 1.00 m clearance either side). Commercial plots landed
   at **13.25 m** frontage × **11.00 m** depth (§D.2), so this passes with 5.25 m to spare —
   the predicted 11.25–13.00 assumed §B.4's bows. Do **not** raise this
   threshold to 12.00 without re-deriving the frontage target, or every plot in the
   22.5 m-interior blocks downgrades.
2. **Frontage** — its street frontage is at least **8.00 m** and its depth at least **8.00 m**.
3. **Kerbside parking** — at least **1** marked bay of 6.00 × 2.20 fits within the plot's own
   frontage on the `street` profile's existing parking band, with 1.00 m end clearance
   (frontage ≥ 8.00 satisfies this by construction).
4. **Alley loading** — at least **1** marked bay of 6.00 × 2.20 fits on the alley surface at the
   plot's rear, on the plot's side of the alley.

**Two bays per shop**, one at the front and one at the back. No extra corridor width is spent:
the kerbside bay uses the `street` profile's 2.20 parking band, which already exists in the
10.80 carriageway; the loading bay sits **on the alley's 6.40 shared surface**, leaving 4.20 m
of clear passing width — wider than a §2.2 travel lane, at a 3.5 m/s speed limit. This is why
the alley does not need to be widened and why the building strips stay 9.00–9.25 deep.

**Bay layout.** Bays are laid from the plot's low-coordinate corner at 6.00 m pitch, alternating
sides of the alley block-to-block so opposing shops never face each other's bay. **Occupancy is
a seeded 60 %, and at least one bay in every alley is forced empty** — an alley that reads as
blocked is an alley a five-year-old will not enter, and that is the whole feature lost to a bad
dice roll. Landed: `kerbBays 20`, `alleyBays 20` — every commercial plot has both.

**Deferred to a later PR:** the §2.3 bay paint (parking-bay tick, 0.30 × 0.90) and the parked
cars themselves. `PlotBay.occupied` is computed and published now, so the geometry and the
vehicle stream can consume it without re-deriving anything; nothing yet reads it. A bay is
currently a zoning fact, not a visible one.

**Failure path — downgrade, never silently reject.** Rejecting punches a hole in the street
wall, which §3's frontage-continuity rule forbids. So:

```
if (zone == 'commercial' && !legal(plot))      plot.zone = 'residential';   diagnostics.zoning.downgraded++
if (zone == 'residential' && !pickFitting(...)) plot.use  = 'yard';          diagnostics.plotsUnfit++
```

and one hard invariant, asserted like `scaleClamped`:

```
diagnostics.zoning.violations === 0
// a plot that is still 'commercial' but has no alley edge or fewer than 2 bays
```

With the layout in §D.2 the expected result is **28 commercial plots** (7 blocks × 2 strips ×
2 plots at the 15.00 frontage target), **0 downgraded, 0 violations**. Any non-zero downgrade
count after implementation means a setback or bow number drifted from this spec.

### D.6 Consequence: the commercial core becomes a shallow-shopfront district

A commercial plot is **11.25 × 9.00** (in the 22.5 m-interior blocks) or **13.00 × 9.25** (in
the 26.0 m ones), from a 15.00 frontage target: `round(22.5/15) = round(26.0/15) = 2` plots per
strip. Allowances are `frontage × 0.94` = **10.58 / 12.22** wide, and the strip depth exactly
(**9.00 / 9.25**) because the rear wall stands on the alley's flush verge. Against ART_BIBLE
§7.5 footprints, that admits exactly the high-street cast and excludes the big boxes — which is
correct urbanism and a real change in how the core reads:

**Fits the core:** Honeycrumb Bakery 12×9 (the 13.00 plots only), Cloudcup Café 10×9, Pawmark
Post Office 11×9, Tumble & Toy 11×9, Petalpop Flower Shop 8×7, Snowtail Ice Cream 8×8,
Blueberry Police Box 6×6. The bakery being admissible on 14 of the 28 plots rather than all 28
is the designed behaviour, not a defect — `pickFitting` simply picks a narrower model on the
narrow plots.

**Goes to `civic` (4 plots at 22.5 × 26.5):** Bubu Town Hall 18×14, Little Acorn School 16×12,
Whisperwood Library 14×12, Warm Paws Clinic 14×11 — the four buildings that should face a
plaza anyway.

**Goes to `residential` / the district edge:** Fullbelly Grocer 13×10, Ember Paw Fire Station
14×12, Honeypot Bank 12×12, Berrybell Station 22×10, Sunhat Pavilion ⌀10 (the pavilion belongs
in Bellflower Park).

**Required change to `placeVenues` (owner C):** venues currently claim plots by rank alone. They
must claim by **zone eligibility then rank**, and `Plot` must carry `frontage` and `depth`
separately instead of today's single `cell = min(cellX, cellZ)` scalar. This is not cosmetic: a
13.00 × 9.25 plot reports `min` = 9.25 today, allowance 8.70, and would reject a 12 × 9 bakery
that fits it perfectly. `pickFitting(catalogue, frontage, depth, roll)` must test both axes
after yaw alignment, with the frontage margin 0.94 and the depth margin 1.00.

---

## E. Budget

Baseline: the city currently costs ~12 draw calls / ~60,000 triangles (per the coordinator's
measurement). §6.1 allocates the road rows 42,000 tris across 6 calls, street furniture 14,000
across 6, city buildings 95,000 across 12; the desktop frame gate is **≤ 140 calls /
≤ 750,000 tris**, mobile **≤ 90 / ≤ 300,000**.

### E.1 Draw calls: **+0**, desktop and mobile

Every addition merges into a batch that already exists — asphalt, curb, sidewalk, the single
merged paint mesh, the merged furniture mesh, or the 2×2 building sectors. No new material and
no new geometry family is introduced. `geometries` and `textures` counts are unchanged.

### E.2 Triangles, by owner

| Item | Owner | Desktop | Mobile |
|---|---|---:|---:|
| Boulevard: 7-band section + median curb faces over 528 m | R | +1,100 | +1,100 |
| Curved lines: 84 extra mitre rings | R | +1,000 | +1,000 |
| Alleys: 336 m of 4-band lane ribbon + 12 mouth decks | R | +3,200 | +2,800 (verges merged) |
| Bay ticks: 56 bays × 4 tris | R | +250 | 0 (markings dropped) |
| Alley lamps: 14 × ~140 | R | +2,000 | +1,000 (7 lamps) |
| Alley murals + bunting | R | +230 | +230 |
| **R subtotal** | | **+7,780** | **+6,130** |
| Building plinths on levelled pads (~60 × 16) | C | +960 | +960 |
| Bellflower Park dressing: spiral path ribbon + pavilion | C | +1,400 | +1,400 |
| — ribbon **measured** (50 edges, 204.8 m, no pavilion yet) | C | **+2,128** | **+2,128** |
| — hill planting **measured** (§C.8, +67 props) | C | — | **+6,129** |
| — phantom-deck fix **measured** (§C.8, road row 67,156 → 65,752) | R | — | **−1,404** |
| — mobile prop LOD **measured** (§E.4, prop row 464,212 → 343,540) | H | 0 | **−120,672** |
| **C subtotal** | | **+2,360** | **+2,360** |
| Terrain (resolution unchanged) | H | 0 | 0 |
| **TOTAL** | | **+10,140** | **+8,490** |

Desktop: the §6.1 frame total moves from 691,748 to ~702,000 against a 750,000 gate — **6.4 %
headroom remains**. No single system approaches the 25 % rule.

**Mobile is the tight one.** §6.2 allocates roads + curbs + sidewalks + paint **3 calls /
20,000 triangles** and furniture **4 / 6,000**. R's +6,130 lands mostly in those two rows. The
implementer **MUST report `world.roads.triangles` and the furniture row before and after on
mobile**, not just the frame total. If the road row goes over 20,000, the reclaim (in R's own
row, per §6.3 rule 8) is: drop the alley ribbon's two 0.80 m verge bands on mobile — a lane's
verges are flush with the running surface, so merging them into the travel quad is invisible
and saves ~40 % of the alley ribbon.

> **~~Open defect~~ Fixed — `district:hilltop` was over the mobile triangle budget.** Recorded
> here at **381,091 / 300,000** when Phase 5 landed. The remedy suggested below — a mobile
> draw-distance cull, or `buildScatter(density < 1)`, "both worth measuring against each
> other" — is exactly what happened, and the answer was *both*: see **§E.4**.
>
> Two things in the original entry were wrong and are worth keeping visible. First, the defect
> was never `district:hilltop`-specific; a full sweep of all 28 `setState` names found
> **10 of them over the mobile budget**, and hilltop was only the third worst. Naming one
> vantage from one capture made a systemic overrun look local. Second, the two remedies are not
> alternatives — neither one alone clears the worst state.

### E.3 CPU / world build

| | today | proposed |
|---|---:|---:|
| road segments in the analytic field | 33 | 129 |
| 512² `heightAt` bake, linear `nearestDistance` | 229 ms | 573 ms |
| 512² `heightAt` bake, 24 m bucketed broadphase | — | **117 ms** |

The broadphase is a prerequisite (§B.5). With it, world build gets **faster than today** while
carrying four times the road geometry. Publish `world.roads.distanceQueries` and
`world.roads.bucketMax` so the next person who adds 40 segments sees the cost immediately.

### E.4 Mobile prop LOD — the fix for the §E overrun

Two levers, both in [World.ts](../../src/world/World.ts), both mobile-only:

| Constant | Value | What it does |
|---|---:|---|
| `MOBILE_SCATTER_DENSITY` | `0.5` | passed to `buildScatter`, which divides each layer's grid pitch by `sqrt(density)` — so half the jittered-grid props |
| `SCATTER_CULL_RADIUS` | `200` m | per-frame visibility toggle on the 54 baked nature chunks, from `updatePresentation` |

#### Why both, and why these numbers

The sweep is the reason. Measuring one vantage and generalising is what produced the wrong
diagnosis in the first place, so every candidate was scored across all 28 states, with
`prairie` — the worst case for a *distance* cull, because its vegetation is dense in the near
field — as the deciding row:

| Configuration | world prop triangles | `prairie` frame |
|---|---:|---:|
| as landed in #20 | 464,212 | 382,098 |
| density 0.5, cull 240 m | 343,540 | 319,923 |
| density 0.4, cull 240 m | 322,491 | 315,389 |
| **density 0.5, cull 200 m** | **343,540** | **288,279** |

Two readings fall out of that table. Pushing density from 0.5 to 0.4 buys only ~6 % more,
because a growing share of what remains is the farm crop rows and fencing, which are not
jittered-grid layers and do not thin at all — paying for that in extra bald ground is a bad
trade. And the cull radius is worth far more than the last slice of density: 240 → 200 m saves
31,644 triangles at `prairie` where density 0.5 → 0.4 saves 4,534.

200 m was chosen against the fog, not against the budget. `fogNear` is 190, so 200 is the
nearest radius at which a chunk has already begun to haze out; the budget alone would have
accepted 240. The cull measures **horizontal distance to the chunk's nearest point**, not to
its centre — a chunk is 64 m across, so a centre test would blink props out while they stood
45 m nearer than the radius claims. Vertical distance is deliberately excluded: from
Bellflower Hill's crest the camera is ~11 m up, and folding that in would pull the whole ring
in by a metre for no visual reason.

One consequence to be explicit about: `density = 0.5` produces a *different* grid, not a subset
of the desktop one, so mobile and desktop no longer share prop positions. Both are seeded, so
each platform is reproducible against itself, which is all a capture baseline requires.

#### Measured result: 10 of 28 mobile states over → 0 of 28

Every state that was over budget, before and after (mobile, limit 300,000):

| state | before | after | Δ |
|---|---:|---:|---:|
| `district:alley-parking` | 412,506 | 291,527 | −120,979 |
| `prairie` | 382,098 | 288,279 | −93,819 |
| `district:hilltop` | 367,116 | 264,309 | −102,807 |
| `clinic-interior` | 362,567 | 268,901 | −93,666 |
| `school-interior` | 355,896 | 284,171 | −71,725 |
| `bakery-interior` | 329,926 | 291,738 | −38,188 |
| `plaza` | 325,001 | 255,453 | −69,548 |
| `district:facades` | 315,196 | 288,074 | −27,122 |
| `farm` | 314,990 | 282,935 | −32,055 |
| `district:alley` | 301,408 | 246,708 | −54,700 |

Worst remaining state is `bakery-interior` at 291,738 — **2.8 % of headroom**, which is thin;
the next system that adds mobile geometry must re-run this sweep rather than trusting the
spawn capture. Draw calls came down with it (worst state 101 → 93 of 150). Spawn capture:
mobile 276,178 → 272,936 triangles, and the visual metrics barely move — colour entropy
5.79 → 5.80 bits, edge density 0.351 → 0.352 — so the thinning does not read as a flattened
image at the gating vantage.

Desktop is untouched and was verified so: `props 4346`, `propTriangles 464212`,
`chunksCulled 0`, spawn 449,431 triangles — identical to the figures in §C.8.

#### The diagnostic

`world.chunksCulled` (0 on desktop, 28 at the mobile spawn) is the only counter that moves if
the cull silently stops being applied — a capture can assert the LOD *ran* instead of assuming
it. It belongs to the same rule as §F.3: a system that cannot be observed cannot be regressed
against.

> **Open defect — two desktop vantages are over 750,000 triangles.** Found by the same sweep
> and **not fixed here**: `prairie` **810,570 / 750,000** and `district:alley-parking`
> **798,731 / 750,000**. This predates both this change and #20 — desktop geometry is
> bit-identical before and after — and it has a different cause than the mobile overrun, so the
> same remedy does not transfer. At `prairie` the near-field vegetation alone is 271,741
> triangles and `outline:nature-chunk` adds 73,802; a 280 m cull recovers only 23,760 there.
> Fixing it properly means either a real LOD (impostor or reduced-detail chunk beyond ~150 m)
> or thinning desktop scatter, and the second changes the primary visual baseline for every
> capture in this repo. Track as its own change; do not bolt it onto a feature diff.

---

## F. Test hooks, states and diagnostics

Nothing here is provable without these; §5.2 says a state that cannot be jumped to does not
exist. All names must be registered in `VANTAGES`/`VENUE_STATES` in
[Game.ts](../../src/game/Game.ts) and `setState` must keep throwing on unknown names.

### F.1 New `setState` names

| Name | Camera | Proves |
|---|---|---|
| `district:boulevard` | on the E–W boulevard median at the square, looking west | 25.00 ROW, 4 lanes, planted median, the 7.74 m climb |
| `district:boulevard-cross` | at the boulevard crossing, kerb height | signal set unchanged, 15.00 m crossing in two 7.50 halves |
| `district:curve` | on `x = −150` at `z = −136`, looking north | the 22.4°-per-block bend, mitred joints, no faceting |
| `district:hill` | park east entrance (−150, −160), looking west | Bellflower Hill from the street; landmark sightline |
| `district:hilltop` | the crest (−198, −160), looking east | camera does not clip on a 21.5 % lawn; town legible below |
| `district:alley` | a quarter down the first alley, looking along it | the 6.40 shared surface is paved and open end to end |
| `district:alley-parking` | standing IN a shop's kerbside bay, looking at the shop | the enforced kerb bay exists and fronts its own plot |
| `district:civic-square` | on the pavement outside a civic plot, facing it | zoning actually moved the big buildings |

**Landed, with three corrections to the table above.**

- The alley vantage is **derived, not authored**: `(−126, −184)` is not a commercial block any
  more (§D.2), so a hard-coded point would frame someone's front lawn. All three states resolve
  their subject from `cityBlocks()` / `cityPlots()` **at `setState` time** — late, because
  touching `Zoning` at module scope walks into the circular-import trap documented at the top of
  `RoadNetwork.ts` — and each one **throws** when zoning produced nothing to look at, rather
  than leaving the pair at spawn. A state that does not visibly change the frame is the no-op
  hook CLAUDE.md bans, and it bakes a wrong screenshot into a baseline.
- **They aim the camera.** The default chase offset is `(0, 9.5, 9.5)`: 45° of pitch, looking
  down −Z. Every subject here is ground-level — a 6.40 alley, a 2.20 kerb bay — and sits on
  whichever side of the player the lattice put it. At the default offset the alley capture was
  two roofs and the parking capture was the top of a blue box. Each state now carries a `look`
  point and a `{distance, height}`, and `applyAimedVantage` puts the camera on the far side of
  the player from the subject. `alley-parking` uses height **8**, not 5: at 5 the frame looked
  straight down the street to the downtown towers and drew 848 k triangles, over the 750 k
  desktop budget.
- `district:alley-parking` originally stood at the **midpoint of plot centre and bay**, which is
  inside the building. It stands in the bay now.
- `district:hill` and `district:hilltop` remain unregistered — both frame Bellflower Hill, which
  did **not** land with the park super-block; see the phase-4 note below.

**Phase 5 registers both of them**, now that the hill exists. Like `district:park` they resolve
off `cityParkRect()` rather than off a literal, so the rectangle stays the single authority for
the park, the dome and the spiral's outer radius alike. Measured player positions after a
`setState` and two frames: `district:hill` (−153, 4.11, −160), `district:hilltop`
(−198, **9.92**, −160), against `district:park` (−156, 4.11, −160). The 5.81 gu between rim and
crest is the proof the dome landed — 4.00 of it is Bellflower Hill and the remaining 1.81 is
the city macro, which is the same ≈ 3 % of background grade that forced H down to 4.0 (§C.6).

**Phase 4 adds one name the table above does not list: `district:park`.** It stands 6.00 m
inside the super-block's east edge at `z = −160`, looking west down the line `z = −160` would
have taken had the park not swallowed it. It exists because truncation is the one part of §C.4
that can fail *silently and legibly at the same time*: a stub of carriageway left poking into
the grass still renders as road, still passes every count gate, and only a frame shows it. The
capture reads street → kerb → lawn with nothing beyond the boundary, at
`ok · nonblank · entropy 5.09 · edge 0.324 · contrast 159.1`, 286 898 triangles.

Six metres in, not on the edge: `x = −150` is a bowed line (§B) and moves up to 4.00, so a
vantage authored on the nominal boundary can land in the gutter of a street that went
somewhere else.

`district:hill` and `district:hilltop` stay unregistered for the same reason as before —
Bellflower Hill is deferred to the follow-up PR, and a state that frames flat ground while
claiming to frame a hill is the no-op hook CLAUDE.md bans.

**Capture note (harness bug fixed here).** State names are namespaced with `:`, and on NTFS a
colon in a path opens an **alternate data stream**: `desktop-district:alley.png` wrote the PNG
into a hidden stream on a zero-byte file called `desktop-district`, so the capture reported
success and left nothing openable behind. `inspect-threejs-canvas.mjs` now sanitises the state
name into the basename.

### F.2 New hooks on `window.__THREE_GAME_TEST_HOOKS__`

```ts
zoningReport(): {
  blocks: { cx, cz, zone, interiorX, interiorZ, alleyAxis: 'x'|'z'|null, plots }[];
  totals: { civic, commercial, residential, park, commercialPlots, downgraded, violations };
}
gradeReport(): {
  cap: 0.08;
  maxCarriageway: number; atCarriageway: [x, z];
  maxSidewalk: number;    atSidewalk: [x, z];
  samplesOverCap: number;   // MUST be 0
  districtRelief: number;
}
roadProfileAt(x, z): { cls: RoadClass | null; band: BandKind | null; lateral: number };
```

`gradeReport()` is the one that makes §C falsifiable: it reproduces exactly the probe used to
produce the table in §C.6 (8.00 m central difference, 1 m spacing on centre lines and on both
±7.20 m sidewalk lines), so the implementer can compare against 7.51 % / 7.29 % / 0 directly.

### F.3 New diagnostics rows on `window.__THREE_GAME_DIAGNOSTICS__`

| Namespace | Fields |
|---|---|
| `world.roads` (extend) | `profiles: {highway, arterial, street, lane, path}`, `alleys`, `curvedEdges`, `maxTurnDeg`, `maxTrim`, `bucketMax`, `distanceQueries` |
| `world.zoning` (new) | `blocks`, `civic`, `commercial`, `residential`, `park`, `plots`, `commercialPlots`, `downgraded`, `violations`, `kerbBays`, `alleyBays`, `alleys`, `highwayVetoed`, `civicPromoted`, `highwayBlocked` |
| `world.terrain` (new) | `districtRelief`, `maxStreetGrade`, `maxSidewalkGrade`, `gradeSamplesOverCap` |
| `world` (extend, §E.4) | `chunksCulled` — nature chunks the mobile draw-distance cull is hiding this frame; 0 on desktop |

Gate values for CI: `world.zoning.violations === 0`, `world.terrain.gradeSamplesOverCap === 0`,
`world.roads.curvature.maxStreetTurnDeg < 31.79`, `world.roads.signals === 41`,
`scaleClamped === 0`.

**Two of those gates moved when phase 4 landed, and both moves are attributed rather than
absorbed.**

*The curvature row is nested and split.* It ships as `world.roads.curvature`, a
`RoadCurvatureReport` — `{curvedEdges, maxTurnDeg, maxTurnRoute, maxStreetTurnDeg, maxTrim}` —
rather than the three loose fields the table names, and it is **measured off the built graph,
never predicted**. §B.4's derivation (a bow's waypoints turn at most 5.59°, a crossing stays
square because the cosine is stationary where lattice lines meet) assumed only *one* of the two
lines at a crossing bows. Where both do, the crossing moves off square, and walking the graph is
the only honest way to learn by how much.

Landed: `curvedEdges 80 · maxTurnDeg 28.96 · maxTurnRoute "hwy:0" · maxStreetTurnDeg 5.589 ·
maxTrim 11.92`. The gate is on **`maxStreetTurnDeg`**, not `maxTurnDeg`, and that split is the
point of carrying `maxTurnRoute`: the 28.96° worst turn in the district is an authored highway
corner that predates this work and has nothing to do with §B. The number §B actually controls is
**5.589°**, against the 5.59 the spec predicted — the derivation holds to three decimal places.
Gating on the undifferentiated maximum would have meant gating on `hwy:0`, which is not a curve
this spec authored and cannot regress from anything done here. `maxTrim 11.92` is likewise a
pre-existing highway × highway skew at `(88, 44)`; the worst *curve-attributable* trim is
**10.923**, on the street legs at `(−150,−112)`, `(−102,−212)`, `(−102,−12)` and `(−54,−112)`,
against 10.50 for the same crossing square — a 0.42 m widening, not a new intersection.
`curvedEdges` falling to 0 is the gate that catches the lattice quietly going straight again.

*`signals` is 41, not the 42 it was before.* This is not drift and it is not a regression: park
truncation retires the north leg of the boulevard junction at `(−198, −112)`, turning a 4-way
into a T, and a T needs three signal heads where a cross needs four. (`world.roads.signals`
counts **heads**, not signalised nodes — the district's 10–12 signalised junctions carry 41 of
them.) The attribution was measured, not reasoned: a temporary build with curvature on and the
park off returns **42**, isolating the missing head to the park rather than to the bows.

That isolation experiment is also what caught the two real regressions this phase introduced —
see §B.5's landed notes on `cityStreetEnd` and the deck-only furniture margin. Without it, a
curvature change and a park change would have shared one unexplained −7.

**`world.zoning` is published unconditionally, beside `city` rather than inside it**, because
zoning is a pure function of the lattice and answers whether or not the kit models have
streamed in. That separation is what lets a capture tell "the town hall has no plot" apart from
"the town hall's GLB has not landed yet".

Landed values, from a warmed build: `blocks 24 · civic 4 · commercial 5 · residential 11 ·
park 4 · plots 68 · commercialPlots 20 · downgraded 0 · violations 0 · kerbBays 20 ·
alleyBays 20 · alleys 5 · highwayVetoed 2 · civicPromoted 1 · highwayBlocked 8`, and from
`world.city`: `scaleClamped 0 · plotsUnfit 0 · plotsSkipped 14 · catalogMismatch 0 · plots 60 ·
venuesPlaced 20 · venuesUnplaced [] · kitBuildings 54 · minFrontage 12.455 · tallest 41.02`.

**Phase 4 holds `world.zoning` byte-identical** — every field above is unchanged after the
lattice bowed and four blocks became parkland. That is a stronger statement than it looks:
`downgraded 0` survived only because of the §D.3 serviceability rule, and it took a real
regression (20 → 16 commercial plots) to find. `world.city` moves as expected —
`plotsSkipped 13 · kitBuildings 59 · minFrontage 10.575` (was 12.455) — because a bowed street
edge trims frontage off the blocks it fronts.

**`world.roads.props` has no honest baseline for this change.** The road prop count grows as
spans stream in, so a mid-build reading is meaningless; at full build it read **332** before
phase 4 and **340** after. No warmed pre-alley reading was taken, so this PR makes no
props-regression claim either way — but see §B.5: the intermediate 251 was a real bug, not
streaming, and it is what the deck-only furniture margin fixes.

---

## G. Requests to the code owners

I own the spec and the layout data; I do not edit these files (§7.5). Each bullet is one
landable edit.

### Owner R — `RoadNetwork.ts`, `RoadMesh.ts`, `RoadSigns.ts`, `TrafficSystem.ts`

1. Add a **24.00 m uniform-grid broadphase** to `nearestDistance` (§B.5), cell membership test
   `distanceToSegment(cellCentre, seg) < CELL * 1.7072`, query cutoff 24.00. Land this
   **first**; everything else depends on it. Audit every `roadDistanceAt` consumer for a
   threshold ≥ 24.00 before landing.
2. `latticeLines()`: assign `'arterial'` to `x = CITY.centerX` and `z = CITY.centerZ`, `'street'`
   to the rest.
3. `buildGraph()`: add `arterialSegments` and `laneSegments` packs; update `roadDistanceAt`,
   `roadMaskAt`, `pavedDistanceAt`, `surfaceAt`/`bandAt` and `classAt` to be class-aware
   (§A.5 table). Export `curbedEdgeDistanceAt`.
4. `buildGraph()`: delete the `onSpine` string-compare control hack; use the §2.6 rule
   (`arterial × arterial` and `arterial × street` signalise). Verify the signal node set is
   unchanged.
5. `PROFILES.arterial`: median `surface` → `grass`, `speedLimit` 11.0 → 8.0. Land the matching
   WORLD_STANDARDS §2.2 amendment in the same commit.
6. Add `cityStreetOffsetAt(axis, value, s)` (§B.2) and emit the four curved lines as 12.00 m
   polylines. Amplitudes: `x −150: +4.00`, `x −54: −4.00`, `z −208: +4.00`, `z −16: −4.00`.
7. Truncate `x = −198` and `z = −160` at the Bellflower Park rectangle (§C.4), T-terminating on
   the park's boundary streets. Drop the degenerate western stub of `z = −160`.
8. Emit the seven alleys as `'lane'` edges (§D.3) from the zoning module's block table.
9. `pedestrianSafeAt`: a `lane`'s travel band is pedestrian-safe (shared surface).
10. `buildSidewalkGraph`: emit centre-line walk nodes for `lane` edges at 4.00 m spacing,
    `CROSS_NONE`.
11. `RoadSigns`: signal mast arm reach `paintedHalfWidth(cls) + 1.00` (8.50 on a boulevard).
12. `TrafficSystem` line 258: include `'arterial'`. Add axle-pair ground sampling and body pitch
    (§C.7 item 2).
13. Publish the new `world.roads` fields (§F.3).

### Owner C — `CityDistrict.ts`, `VenueCatalogue.ts`, `BuildingCatalog.ts`

1. Replace `const SETBACK` with `setbackFor(line) = PROFILES[classOf(line)].rightOfWay / 2`
   (§A.3). Verify the street case still yields exactly 9.00.
2. `addStreetFurniture` inset → `profile.sidewalk / 2`.
3. Plot enumeration: conservative hull from `cityStreetOffsetAt`, sampled at 2.00 m (§B.4).
4. Add `zoneOfBlock` (§D.1) and per-zone cell targets; retire `DOWNTOWN_RADIUS` as the sole
   zoning concept (keep the constant — the commercial radius is still 96.00).
5. `Plot` gains `frontage`, `depth`, `zone`; `pickFitting(catalogue, frontage, depth, roll)`
   tests both axes. `CELL_MARGIN` 0.94 applies to frontage only.
6. Implement the legality test and the downgrade path (§D.5), plus the kerbside and alley bay
   placement and marking.
7. Pad levelling with a ≤ 0.60 m plinth skirt, ≤ 1.20 m step, reject beyond (§C.7 item 1).
8. `placeVenues`: claim by zone eligibility then rank (§D.6).
9. Bellflower Park content: ~~the spiral `path` polyline~~ **landed**; ~~hill planting~~
   **landed** (§C.8 — it is a `ScatterField` change, not a `CityDistrict` one); pavilion, pond
   and bandstand still open. Note `VENUE_ZONES.pavilion` is `['park', 'residential']` but
   `Zoning.ts` skips plot enumeration for park blocks, so the pavilion needs a placement route
   that does not go through plots.
10. Publish `world.zoning` (§F.3).

### Owner H — `worldMap.ts`, `Terrain.ts`, `Game.ts`, `World.ts`

1. `heightAt` exactly as written in §C.3: `macroSmoothNoise = createFbm(WORLD.seed, 2)`,
   `cityDampMaskAt` at feather 64, the 0.8 normalisation factor, `landformsAt` with the three
   domes. **Do not raise `CITY_MACRO_DAMP` above 0.5** — §C.1 shows it makes grades worse.
2. `groundWeightsAt` concrete band → `curbedEdgeDistanceAt` (§A.5).
3. Register `SEED_OFFSET.alleys` in `src/world/seeds.ts`.
4. Register the eight `district:*` states and the three hooks (§F.1, §F.2).
5. Publish `world.terrain` (§F.3) and add the two CI gates.
6. Verify the follow camera on Bellflower Hill at `district:hilltop`; if it clips, the terrain
   raycast clamp is yours.
7. `Terrain.ts`'s "`heightAt` never produces a slope steeper than ~30 degrees" comment stays
   true (predicted max 25.29 % = 14.2°) — re-confirm after landing so the triplanar decision is
   still justified. **Confirmed:** measured max is **21.55 % = 12.2°**, at (−186, −170) on the
   Bellflower Hill lawn. Lower than predicted because H landed at 4.0, not 5.0 (§C.6).

---

## H. Landing order and the verification each phase owes

| Phase | Lands | Gate |
|---|---|---|
| 0 | R1 (broadphase) | `world.roads` unchanged; world-build time down; `inspect:canvas` identical pixels |
| 1 | R2–R5, R11–R12, C1–C2 | boulevard visible at `district:boulevard`; `world.roads.signals` unchanged; splat reaches 12.50 |
| 2 | H1–H2, H5–H7 | `gradeReport()` returns ≤ 0.0751 / ≤ 0.0729 / 0 over cap, relief 15.02 ± 0.05 |
| 3 | R8–R10, C4–C8, C10, H3 | `zoningReport()` → 7 commercial blocks, 28 plots, 0 downgraded, **0 violations** |
| 4 | R6–R7, C3, C9 | `world.roads.maxTurnDeg` 5.59, `maxTrim` 8.418, no `plotsUnfit` regression |

Every phase owes the full contract: `npm run build` with zero TS errors, real
`npm run inspect:canvas -- --url http://127.0.0.1:5188` output at desktop **and** `--mobile`
with the metrics row quoted, and a zero-error, zero-WebGL-warning console. Use `--freeze` for
repeatable captures. Nothing is reported as done on the strength of the code.

**Never publish anything from this work anywhere — including screenshots** (CLAUDE.md §8.5).
