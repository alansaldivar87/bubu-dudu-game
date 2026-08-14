import * as THREE from 'three';
import {
  curbedEdgeDistanceAt,
  footwayCentre,
  highwayDistanceAt,
  pavedDistanceAt,
  roadCentreLines,
  roadDistanceAt,
  roadMaskAt,
  roadProfile,
} from './RoadNetwork';
import { clamp01, createFbm, smoothstep } from './noise';

/**
 * The single source of truth for world layout.
 *
 * Terrain vertices, the ground splat mask, prop scattering and the city/farm
 * placers all read from the same analytic functions here, so the shader and the
 * CPU can never disagree about where a road or a field is. Everything is a pure
 * function of `WORLD.seed`.
 *
 * Roads live in [RoadNetwork.ts](./RoadNetwork.ts) since landing L1
 * (WORLD_STANDARDS §7.5) and are re-exported below unchanged, so every consumer of
 * `CITY_STREETS` / `roadDistanceAt` / `roadMaskAt` keeps importing them from here.
 *
 * The import above is one half of a deliberate cycle: `RoadNetwork` needs `CITY`
 * and `cityMaskAt` to clip the street lattice to the district. It is safe because
 * neither module touches the other's bindings at module-evaluation time — see the
 * header of `RoadNetwork.ts`. Do not add a top-level call to a road function here.
 */
export const WORLD = {
  seed: 1337,
  /** World is `size` x `size` units centred on the origin. */
  size: 512,
  half: 256,
  /** Keep characters just inside the terrain edge. */
  playableHalf: 242,
  /** Terrain grid segments per axis (128 -> 32,768 triangles). */
  segments: 128,
  /** Splat mask resolution: 1 texel per world unit. */
  maskResolution: 512,
  /** Macro colour-variation map; low frequency, so low resolution is plenty. */
  variationResolution: 128,
} as const;

/**
 * §1.7 lattice cascade — landed.
 *
 * `blockSize` 48 is what makes a block a block: interior = 48 - 2 x SETBACK 9.00
 * = 30.00, which is two 15.00 suburban cells or one 30.00 downtown cell. At the
 * legacy pitch of 32 the interior was 14.00 — one cell, so every "block" was a
 * single building sitting in an intersection, and the streets never ran long
 * enough to show a centre line between junctions.
 *
 * `halfX/halfZ` grow with the pitch so the block *count* is unchanged (7 x 5
 * lattice lines -> 6 x 4 = 24 blocks), which is the whole point of the cascade:
 * the district gets bigger, not busier.
 *
 * `CityDistrict.ts` (owner C) derives its cells from the live `CITY_STREETS`
 * lattice against a target cell size and hard-codes no pitch of its own — its
 * header states it is correct at 32 *and* at 48 and names owner R (this file) as
 * the one who lands the change. `DOWNTOWN_RADIUS` there is
 * `min(96, 0.55 * hypot(halfX, halfZ))`, which saturates at exactly the §1.7
 * value of 96.00 at this map size.
 *
 * DEVIATION, deliberate: §1.7 asks for `centerX: -110`, reasoning that the west
 * edge then lands at -254, inside `WORLD.half` 256. That checks the *centre
 * line* but not the right-of-way: the ribbon is 9.00 either side of it, so a
 * -254 street hangs its west kerb at -263, seven metres off the terrain. -102 is
 * the smallest round shift that keeps the whole ROW on the mesh
 * (-246 - 9 = -255 > -256, east +42 + 9 = +51). Everything §1.7 actually asserts
 * about the lattice still holds; the city vantage (-118, -112) stays inside the
 * district, and the +x field plots (x >= 8, z >= 62) still do not overlap it.
 */
export const CITY = {
  centerX: -102,
  centerZ: -112,
  halfX: 144,
  halfZ: 120,
  /** Street spacing; also the city block size used by the building placer. */
  blockSize: 48,
  /**
   * §1.7 / §2.2: half the `street` carriageway. 10.80 = 2 x 2.20 parking +
   * 2 x 3.20 travel, so this is 5.40 and NOT the legacy 4.4 — the ribbon in
   * `RoadMesh.ts` is built to the standard, and the terrain's asphalt splat has
   * to be the same width or the paint sits on a stripe of grass.
   *
   * `CityDistrict.SETBACK` is derived (`streetHalfWidth + sidewalkWidth`), so
   * buildings step back to 9.00 = ROW/2 and nothing stands in the sidewalk.
   */
  streetHalfWidth: 5.4,
  sidewalkWidth: 3.6,
} as const;

export type FieldPlot = {
  centerX: number;
  centerZ: number;
  halfX: number;
  halfZ: number;
  /** 0 = ploughed soil rows, 1 = standing crop, 2 = pasture (grass + fences). */
  kind: 0 | 1 | 2;
};

export const FIELDS: readonly FieldPlot[] = [
  { centerX: 116, centerZ: 74, halfX: 48, halfZ: 34, kind: 1 },
  { centerX: 168, centerZ: 6, halfX: 34, halfZ: 40, kind: 0 },
  { centerX: 74, centerZ: 148, halfX: 44, halfZ: 30, kind: 1 },
  { centerX: 158, centerZ: -92, halfX: 38, halfZ: 32, kind: 0 },
  { centerX: 34, centerZ: 84, halfX: 26, halfZ: 22, kind: 2 },
] as const;

/** Farmstead anchors: barn / silo / windmill clusters beside their fields. */
export const FARMSTEADS = [
  // North of the Meadow/Ridgeline fork: the yard (barn r7, silo at +12 local)
  // needs ~15 units of clearance from the junction deck at (88, 44).
  { x: 74, z: 66, rotation: 0.35 },
  { x: 176, z: 62, rotation: -0.8 },
  { x: 30, z: 132, rotation: 1.9 },
  { x: 156, z: -46, rotation: 2.6 },
] as const;

// --- Roads (moved to RoadNetwork.ts by landing L1) ---------------------------

/**
 * The road seam. These are re-exported verbatim so the six existing importers of
 * `worldMap.ts` compile untouched; only `RoadNetwork.ts` may change their bodies.
 */
export { CITY_STREETS } from './RoadNetwork';
export { highwayDistanceAt, roadDistanceAt, roadMaskAt };
export { plantableAt, pedestrianSafeAt, surfaceAt } from './RoadNetwork';

// --- Noise fields -----------------------------------------------------------

const macroNoise = createFbm(WORLD.seed, 4);
/**
 * The same macro field with octaves 3 and 4 removed — same seed, so octaves 1
 * and 2 are numerically identical, not merely similar.
 *
 * In an fBm with lacunarity 2 and gain 0.5 every octave contributes the SAME
 * peak slope: octave n has amplitude A/2ⁿ and wavelength λ/2ⁿ, so A/λ is
 * constant. Macro's four octaves are 9.52 m @ 294 m, 4.76 @ 147, 2.38 @ 73.5
 * and 1.19 @ 36.8 — each worth roughly 6.5 % of grade, but the top two carry
 * only 20 % of the amplitude. The short wavelengths are where the grade budget
 * goes and are not where readable relief comes from, so inside the district
 * they are dropped and the amplitude is bought back as authored landforms.
 */
const macroSmoothNoise = createFbm(WORLD.seed, 2);
const mesoNoise = createFbm(WORLD.seed + 17, 4);
const microNoise = createFbm(WORLD.seed + 91, 3);
const moistureNoise = createFbm(WORLD.seed + 233, 3);
const patchNoise = createFbm(WORLD.seed + 617, 3);

/** Soft axis-aligned rectangle falloff: 1 inside, 0 outside the feather band. */
function rectMask(
  x: number,
  z: number,
  centerX: number,
  centerZ: number,
  halfX: number,
  halfZ: number,
  feather: number,
): number {
  const dx = Math.abs(x - centerX);
  const dz = Math.abs(z - centerZ);
  return (
    smoothstep(halfX + feather, halfX - feather, dx) *
    smoothstep(halfZ + feather, halfZ - feather, dz)
  );
}

export function cityMaskAt(x: number, z: number): number {
  return rectMask(x, z, CITY.centerX, CITY.centerZ, CITY.halfX, CITY.halfZ, 26);
}

/**
 * The city mask again, on a 64 m feather instead of 26 — used ONLY to damp the
 * macro field. The splat and the detail damping keep the 26.
 *
 * The district's worst grade was never a hill: it was this feather. The damping
 * term shears the macro field across the ramp, so a 26 m band was carrying the
 * whole 0→0.5 transition and produced 10.74 % at (−240, −208), on the outermost
 * lattice line, which sits dead centre of the old feather. Proof that this is
 * the cause and not the amplitude: raising the damping makes the peak WORSE
 * (0.50 → 10.74 %, 0.65 → 12.01 %, 0.80 → 13.63 %) while lowering the relief.
 * Hence a wider ramp and a damping constant that stays at 0.5.
 */
const CITY_DAMP_FEATHER = 64;
/** Do not raise: see `cityDampMaskAt`. Higher damping means steeper streets. */
const CITY_MACRO_DAMP = 0.5;

export function cityDampMaskAt(x: number, z: number): number {
  return rectMask(
    x,
    z,
    CITY.centerX,
    CITY.centerZ,
    CITY.halfX,
    CITY.halfZ,
    CITY_DAMP_FEATHER,
  );
}

export function fieldMaskAt(x: number, z: number): number {
  let strongest = 0;
  for (const plot of FIELDS) {
    const mask = rectMask(x, z, plot.centerX, plot.centerZ, plot.halfX, plot.halfZ, 12);
    if (mask > strongest) strongest = mask;
  }
  return strongest;
}

/** Which field plot (if any) owns this point — drives which crop gets scattered. */
export function fieldPlotAt(x: number, z: number): FieldPlot | null {
  let best: FieldPlot | null = null;
  let bestMask = 0.35;
  for (const plot of FIELDS) {
    const mask = rectMask(x, z, plot.centerX, plot.centerZ, plot.halfX, plot.halfZ, 12);
    if (mask > bestMask) {
      bestMask = mask;
      best = plot;
    }
  }
  return best;
}

/** > 0 in the drier east/south prairie, < 0 in the lush meadow. */
export function drynessAt(x: number, z: number): number {
  return -moistureNoise(x * 0.0026, z * 0.0026) + (x + z) * 0.0011;
}

// --- Height -----------------------------------------------------------------

/**
 * Terrain height. Rolling hills everywhere, damped to near-flat under the city,
 * the fields and the roads so buildings sit level and crop rows stay readable.
 */
export function heightAt(x: number, z: number): number {
  const damp = cityDampMaskAt(x, z);
  const city = cityMaskAt(x, z);
  const field = fieldMaskAt(x, z);

  // Long-wavelength macro. Inside the district it cross-fades to the 2-octave
  // version. 0.8 = scale4 / scale2 = (1/(1.875·0.7)) / (1/(1.5·0.7)): `createFbm`
  // normalises by the octave-amplitude sum, so without this the two-octave field
  // would come back 25 % hotter and the cross-fade would be a step, not a fade.
  // With it, octaves 1–2 hold the exact absolute amplitude they already had.
  const rough = macroNoise(x * 0.0034, z * 0.0034) * 12.5;
  const smooth = macroSmoothNoise(x * 0.0034, z * 0.0034) * 12.5 * 0.8;
  const macro = (rough + (smooth - rough) * damp) * (1 - CITY_MACRO_DAMP * damp - 0.25 * field);

  const meso = mesoNoise(x * 0.0115, z * 0.0115) * 3.1;
  const micro = microNoise(x * 0.052, z * 0.052) * 0.55;
  const roadFlat = smoothstep(16, 4, roadDistanceAt(x, z));
  // Detail damping: paved and worked ground loses the small-scale bumps first.
  const flatten = clamp01(Math.max(city, field * 0.9, roadFlat * 0.85));
  const detail = (meso + micro) * (1 - flatten);

  // Landforms are added AFTER the city damping, on purpose: they are the relief
  // the town is meant to keep. Damping them would defeat the whole exchange —
  // short noise wavelengths out, authored shape in.
  return macro + detail + landformsAt(x, z);
}

/**
 * Raised-cosine dome, squared so it is C¹: both the value and the slope are
 * exactly zero at `d = R`.
 *
 * That is the design lever. Max slope is analytic — `2.0396 · H / R`, attained
 * at `d/R = 1/3` — so a dome can be placed with `R` no greater than its distance
 * to the nearest street and it leaks *precisely nothing* onto that street. No
 * clamping, no corridor levelling, no seams.
 */
function dome(x: number, z: number, cx: number, cz: number, R: number, H: number): number {
  const d = Math.hypot(x - cx, z - cz) / R;
  if (d >= 1) return 0;
  const t = 0.5 + 0.5 * Math.cos(Math.PI * d);
  return H * t * t;
}

/**
 * The authored relief. Three landforms: two broad ones the boulevards climb and
 * descend, and one steep one nothing drives over.
 *
 * **Bellflower Hill is the steep one, and it is legal only because of where it
 * is.** At 2.0396 · 4.0 / 48 = 17.0 % it is over twice the 8 % cap, so a
 * street crossing it would be an instant §C.5 violation. It does not cross one:
 * its radius is EXACTLY the block pitch, so it is inscribed in Bellflower Park's
 * 96 × 96 super-block and reaches value 0 *and slope 0* on all four bounding
 * lattice lines. The two interior lines that used to run through its centre were
 * truncated out of the super-block in §C.4 — until that landed, this dome would
 * have laid a 21.2 % grade across two live streets, which is why it is arriving
 * three landings after the other two.
 *
 * The park's corners are flat: a circle of R = 48 inscribed in a 96 square
 * touches the edge midpoints and leaves the four corners at d = 67.9, well past
 * the dome's support. That is deliberate — it gives the spiral path (§C.9) an
 * outer run at near-zero grade and keeps the park readable as *a lawn with a
 * hill in it* rather than as a dome that fills its plot edge to edge.
 *
 * **H is 4.0 and not 5.0 because of the path, not because of the hill.** The
 * spiral's grade is `|dh/dr| · radialFraction`, and both terms scale with H. At
 * H = 5.0 the ribbon measured 6.4 % where the surrounding terrain already
 * contributes ~3 %, and `gradeReport` convicted 19 samples. See the note on
 * `PARK_PATH_MAX_TURN` in RoadNetwork.ts for the other half of that fix — the
 * two constants were tuned together and moving either one alone re-opens the gate.
 */
function landformsAt(x: number, z: number): number {
  return (
    // Sunrise Rise — max slope 2.0396 · 4.5 / 200 = 4.59 %.
    dome(x, z, -210, -150, 200, 4.5) -
    // Willow Dip — max slope 2.0396 · 3.5 / 170 = 4.20 %.
    dome(x, z, -30, -56, 170, 3.5) +
    // Bellflower Hill — max slope 2.0396 · 4.0 / 48 = 17.0 %, all of it inside
    // the park. `cityParkRect()` is the authority on the rectangle; this is the
    // circle inscribed in it, and the two must not drift apart.
    dome(x, z, -198, -160, 48, 4.0)
  );
}

// --- Grade audit ------------------------------------------------------------

/**
 * §C.5 grade cap. 8 % is `path`'s limit in WORLD_STANDARDS §2.1, applied to
 * every surface a player walks or drives on.
 */
const GRADE_CAP = 0.08;
/** Central-difference span. Matches the spec's probe so the numbers compare. */
const GRADE_SPAN = 8.0;
/** Spacing along a centre line. */
const GRADE_STEP = 1.0;

export interface GradeReport {
  readonly cap: number;
  /**
   * Everything below is scoped to the CITY RECTANGLE, because that is what §C
   * budgets: its baseline table measures "max grade on a street line", its
   * predicted table probes the district, and its cap table is about the town a
   * child walks around in. Highways crossing open country were never in that
   * budget and cannot be brought into it without corridor levelling, which §C.5
   * rules out. They are measured anyway, under `outsideDistrict`, so scoping the
   * gate is a stated choice rather than a quiet one.
   */
  readonly maxCarriageway: number;
  readonly atCarriageway: readonly [number, number];
  readonly carriagewaySamples: number;
  readonly maxSidewalk: number;
  readonly atSidewalk: readonly [number, number];
  readonly sidewalkSamples: number;
  /** MUST be 0. The CI gate. */
  readonly samplesOverCap: number;
  /** The same audit beyond the city rectangle — reported, not gated. */
  readonly outsideDistrict: {
    readonly maxGrade: number;
    readonly at: readonly [number, number];
    readonly samples: number;
    readonly samplesOverCap: number;
  };
  readonly districtRelief: number;
  readonly reliefMin: number;
  readonly reliefMax: number;
  readonly maxTerrainGrade: number;
  readonly atTerrain: readonly [number, number];
}

/** Grade along a heading, by central difference over `GRADE_SPAN`. */
function gradeAlong(x: number, z: number, dirX: number, dirZ: number): number {
  const h = GRADE_SPAN * 0.5;
  const ahead = heightAt(x + dirX * h, z + dirZ * h);
  const behind = heightAt(x - dirX * h, z - dirZ * h);
  return Math.abs(ahead - behind) / GRADE_SPAN;
}

/**
 * Walks every road centre line and both of its footway centre lines, and rakes
 * the district on a 2 m grid, reproducing §C.6's probe exactly.
 *
 * Deliberately a probe and not a constraint: §C.5 concluded that explicit
 * corridor levelling is the wrong fix, because the grades that broke the budget
 * were a mask artefact rather than terrain. Levelling would be a second
 * mechanism for a problem the feather width already solves, and it would put
 * Voronoi seams at every junction. So this measures and reports; if it ever
 * returns a non-zero `samplesOverCap`, the landform placement is wrong, not the
 * roads.
 */
export function gradeReport(): GradeReport {
  let maxCarriageway = 0;
  let atCarriageway: [number, number] = [0, 0];
  let maxSidewalk = 0;
  let atSidewalk: [number, number] = [0, 0];
  let carriagewaySamples = 0;
  let sidewalkSamples = 0;
  let samplesOverCap = 0;
  let outsideMax = 0;
  let outsideAt: [number, number] = [0, 0];
  let outsideSamples = 0;
  let outsideOverCap = 0;

  const inDistrict = (x: number, z: number): boolean =>
    Math.abs(x - CITY.centerX) <= CITY.halfX && Math.abs(z - CITY.centerZ) <= CITY.halfZ;

  for (const line of roadCentreLines()) {
    // Highways have no footway (`sidewalk` width 0), so only their carriageway
    // is audited; `footwayCentre` would otherwise invent a walk in the verge.
    const profile = roadProfile(line.cls);
    let walk = 0;
    for (const band of profile.bands) if (band.kind === 'sidewalk') walk = footwayCentre(line.cls);

    const pts = line.points;
    for (let i = 2; i < pts.length; i += 2) {
      const ax = pts[i - 2];
      const az = pts[i - 1];
      const bx = pts[i];
      const bz = pts[i + 1];
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 1e-6) continue;
      const dirX = (bx - ax) / length;
      const dirZ = (bz - az) / length;
      // Left normal, so ±`walk` are the two footways.
      const nX = -dirZ;
      const nZ = dirX;

      for (let s = 0; s <= length; s += GRADE_STEP) {
        const x = ax + dirX * s;
        const z = az + dirZ * s;
        const g = gradeAlong(x, z, dirX, dirZ);
        if (!inDistrict(x, z)) {
          outsideSamples += 1;
          if (g > GRADE_CAP) outsideOverCap += 1;
          if (g > outsideMax) {
            outsideMax = g;
            outsideAt = [x, z];
          }
        } else {
          carriagewaySamples += 1;
          if (g > GRADE_CAP) samplesOverCap += 1;
          if (g > maxCarriageway) {
            maxCarriageway = g;
            atCarriageway = [x, z];
          }
        }
        if (walk === 0) continue;
        for (const side of [-1, 1] as const) {
          const wx = x + nX * walk * side;
          const wz = z + nZ * walk * side;
          const wg = gradeAlong(wx, wz, dirX, dirZ);
          if (!inDistrict(wx, wz)) {
            outsideSamples += 1;
            if (wg > GRADE_CAP) outsideOverCap += 1;
            if (wg > outsideMax) {
              outsideMax = wg;
              outsideAt = [wx, wz];
            }
            continue;
          }
          sidewalkSamples += 1;
          if (wg > GRADE_CAP) samplesOverCap += 1;
          if (wg > maxSidewalk) {
            maxSidewalk = wg;
            atSidewalk = [wx, wz];
          }
        }
      }
    }
  }

  let reliefMin = Infinity;
  let reliefMax = -Infinity;
  let maxTerrainGrade = 0;
  let atTerrain: [number, number] = [0, 0];
  const x0 = CITY.centerX - CITY.halfX;
  const x1 = CITY.centerX + CITY.halfX;
  const z0 = CITY.centerZ - CITY.halfZ;
  const z1 = CITY.centerZ + CITY.halfZ;
  for (let z = z0; z <= z1; z += 2) {
    for (let x = x0; x <= x1; x += 2) {
      const h = heightAt(x, z);
      if (h < reliefMin) reliefMin = h;
      if (h > reliefMax) reliefMax = h;
      const g = slopeAt(x, z);
      if (g > maxTerrainGrade) {
        maxTerrainGrade = g;
        atTerrain = [x, z];
      }
    }
  }

  return {
    cap: GRADE_CAP,
    maxCarriageway,
    atCarriageway,
    carriagewaySamples,
    maxSidewalk,
    atSidewalk,
    sidewalkSamples,
    samplesOverCap,
    outsideDistrict: {
      maxGrade: outsideMax,
      at: outsideAt,
      samples: outsideSamples,
      samplesOverCap: outsideOverCap,
    },
    districtRelief: reliefMax - reliefMin,
    reliefMin,
    reliefMax,
    maxTerrainGrade,
    atTerrain,
  };
}

/** Approximate surface normal, used to keep props upright-ish on slopes. */
export function slopeAt(x: number, z: number): number {
  const step = 1.5;
  const dx = heightAt(x + step, z) - heightAt(x - step, z);
  const dz = heightAt(x, z + step) - heightAt(x, z - step);
  return Math.hypot(dx, dz) / (2 * step);
}

// --- Ground splat mask ------------------------------------------------------

export type GroundWeights = {
  grass: number;
  soil: number;
  asphalt: number;
  concrete: number;
};

/**
 * Ground material weights, painted in layers so they always sum to 1:
 * grass base -> field soil -> city concrete -> asphalt on top.
 */
export function groundWeightsAt(x: number, z: number, out: GroundWeights): GroundWeights {
  const asphalt = roadMaskAt(x, z);
  const city = cityMaskAt(x, z);

  let concrete = 0;
  if (city > 0.02) {
    const paved = pavedDistanceAt(x, z);
    // The sidewalk is real geometry now (`RoadMesh.ts`): this band exists only to
    // put the right colour UNDER the ribbon and to carry the 1.00 of feather where
    // the sidewalk apron sinks into the terrain. Outer edge = ROW/2 = 9.00.
    // 0.80, not 2.00: the ribbon's apron ends 0.35 outside the ROW, so anything
    // past ~9.35 is concrete the sidewalk does not cover, and it showed up in the
    // eye-level city capture as a band of gravel running along the kerb line.
    //
    // `curbedEdgeDistanceAt`, NOT `pavedDistanceAt`: only the kerbed classes have
    // a sidewalk, so measuring from the combined paved distance laid this band
    // down both highway shoulders, where no ribbon ever covers it. That unclad
    // band ran straight through the city vantage at (-118, -112) — a highway
    // merge — and was the grey aggregate apron filling the near field of the city
    // capture. It returns distance past the ROW EDGE rather than the centre line,
    // which is what lets one threshold serve both the 9.00 street and the 12.50
    // boulevard instead of hardcoding the street's half-width here.
    const sidewalk = smoothstep(0.8, -0.5, curbedEdgeDistanceAt(x, z));
    // The old `lots` term paved >50% of every block and was the grey apron that
    // made the district read as an airfield. What is left is an occasional
    // courtyard, deep inside a block and only on the top decile of the patch
    // field, so blocks read as ground with a paved pocket rather than as concrete
    // with buildings on it.
    //
    // Retuned for the §1.7 pitch. At blockSize 32 a block interior was 14.00
    // wide, so `paved` never got far past 12 and the distance term held the
    // plaza down on its own. At 48 the interior is 30.00 and `paved` reaches 24
    // in the middle of every block, which saturated that term and paved roughly
    // half of every block again — the grey apron, back by arithmetic. The
    // thresholds below are re-derived against the new interior: a courtyard now
    // needs to be 18.00+ from any carriageway (only the middle third of a block
    // qualifies) AND in the top decile of the patch field.
    const plaza =
      smoothstep(0.7, 0.84, patchNoise(x * 0.02, z * 0.02)) * smoothstep(18.0, 23.0, paved);
    concrete = clamp01(Math.max(sidewalk, plaza * 0.85) * city);
  }
  concrete = clamp01(concrete * (1 - asphalt));

  const field = fieldMaskAt(x, z);
  // Pasture plots stay grass; only tilled plots paint soil.
  const plot = fieldPlotAt(x, z);
  const tilled = plot && plot.kind !== 2 ? field : field * 0.12;
  const soil = clamp01(tilled * (1 - asphalt - concrete));

  out.asphalt = asphalt;
  out.concrete = concrete;
  out.soil = soil;
  out.grass = clamp01(1 - asphalt - concrete - soil);
  return out;
}

/**
 * RGBA splat mask consumed by the terrain shader.
 * R = grass, G = soil, B = asphalt, A = concrete.
 */
export function createGroundMaskTexture(): THREE.DataTexture {
  const resolution = WORLD.maskResolution;
  const data = new Uint8Array(resolution * resolution * 4);
  const weights: GroundWeights = { grass: 0, soil: 0, asphalt: 0, concrete: 0 };
  const step = WORLD.size / resolution;

  for (let row = 0; row < resolution; row += 1) {
    // +0.5 samples texel centres so the mask lines up with the terrain UVs.
    const z = -WORLD.half + (row + 0.5) * step;
    for (let column = 0; column < resolution; column += 1) {
      const x = -WORLD.half + (column + 0.5) * step;
      groundWeightsAt(x, z, weights);
      const offset = (row * resolution + column) * 4;
      data[offset] = Math.round(weights.grass * 255);
      data[offset + 1] = Math.round(weights.soil * 255);
      data[offset + 2] = Math.round(weights.asphalt * 255);
      data[offset + 3] = Math.round(weights.concrete * 255);
    }
  }

  const texture = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Low-frequency colour tint that breaks up the 1k ground textures over half a
 * kilometre: greener in the moist meadow, straw-yellow across the dry prairie.
 */
export function createGroundVariationTexture(): THREE.DataTexture {
  const resolution = WORLD.variationResolution;
  const data = new Uint8Array(resolution * resolution * 4);
  const step = WORLD.size / resolution;

  for (let row = 0; row < resolution; row += 1) {
    const z = -WORLD.half + (row + 0.5) * step;
    for (let column = 0; column < resolution; column += 1) {
      const x = -WORLD.half + (column + 0.5) * step;
      const dryness = clamp01(drynessAt(x, z) * 0.5 + 0.5);
      const patch = patchNoise(x * 0.008, z * 0.008) * 0.5 + 0.5;

      // Meadow green -> prairie straw, with a little per-patch luminance drift.
      const red = THREE.MathUtils.lerp(0.72, 1.06, dryness) + (patch - 0.5) * 0.16;
      const green = THREE.MathUtils.lerp(1.02, 0.94, dryness) + (patch - 0.5) * 0.1;
      const blue = THREE.MathUtils.lerp(0.78, 0.6, dryness) + (patch - 0.5) * 0.08;

      const offset = (row * resolution + column) * 4;
      data[offset] = Math.round(clamp01(red * 0.5) * 255);
      data[offset + 1] = Math.round(clamp01(green * 0.5) * 255);
      data[offset + 2] = Math.round(clamp01(blue * 0.5) * 255);
      data[offset + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // NOT sRGB. This map stores linear MULTIPLIERS (~1.0 tints, halved to fit 0..1
  // and doubled back in the shader), never colours. Flagging it sRGB made the GPU
  // run a decode over data that was never encoded, so the ~1.0 tints arrived as
  // ~0.3 and multiplied the whole natural ground down to a third of its
  // brightness -- the single largest cause of the "North Korea" read.
  // `Terrain.ts` used to re-force this from the outside; the authority is here.
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** World XZ -> [0,1] UV, matching the terrain plane's own UVs. */
export function worldToUv(x: number, z: number): { u: number; v: number } {
  return {
    u: (x + WORLD.half) / WORLD.size,
    v: (z + WORLD.half) / WORLD.size,
  };
}
