import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';
import { AssetLibrary, GeometryBatch, KitId, ModelAsset } from './AssetLibrary';
import {
  BACKDROP_CATALOG,
  COMMERCIAL_BUILDING_IDS,
  COMMERCIAL_CATALOG,
  KIT_SCALE,
  SUBURBAN_BUILDING_IDS,
  SUBURBAN_CATALOG,
  TOWER_CATALOG,
  catalogDrift,
  pickFitting,
  type KitEntry,
} from './BuildingCatalog';
import { createInteriorSystem, type InteriorSystem } from './interior/InteriorKit';
import {
  doorGap,
  placeVenues,
  wallHeight,
  type PlacedBuilding,
  type VenueRegistry,
  type VenueSlot,
} from './VenueCatalogue';
import {
  CITY,
  CITY_STREETS,
  WORLD,
  heightAt,
  highwayDistanceAt,
  roadDistanceAt,
} from './worldMap';
import { cityLineClass, roadProfile } from './RoadNetwork';

/**
 * The city district.
 *
 * ## What changed, and why it had to
 *
 * The district used to place Kenney models at **3.6x** and then, when a model was
 * too wide for its cell, quietly rescale it:
 *
 * ```ts
 * if (footprint > allowance) scale *= allowance / footprint;   // deleted
 * ```
 *
 * That single line is what made the town look like a model village. It fired on
 * the widest and most characterful models first, so the biggest houses ended up
 * the *smallest* objects on the street, and no amount of raising `BLOCK_SCALE`
 * could fix it — raising the constant just made the clamp fire harder. A two-storey
 * house came out around 3.5 units tall standing next to a 1.49-unit Dudu: a door
 * you could not walk through and a first-floor window at ankle height.
 *
 * The replacement is one rule: **pick to fit, never shrink to fit.** Every kit
 * model is placed at exactly `KIT_SCALE` (7.50) or not at all. `BuildingCatalog`
 * knows every model's footprint at that scale, so the placer filters to the models
 * that fit the plot and chooses among the survivors. When nothing fits, the plot
 * becomes a yard — which is what a real street does too. `CityOutput.scaleClamped`
 * counts any model placed at a scale other than 7.50 and **must read 0**.
 *
 * ## Where the buildings come from
 *
 * Two sources, deliberately:
 *
 * - **Named venues** (`VenueCatalogue`) are procedural, and they carry the things
 *   a Kenney box cannot: a door hole you can actually walk through, a shopfront you
 *   can see into, an awning, a fascia sign, a blade sign and a prop cluster at the
 *   kerb. They claim plots nearest the town centre, so the view from the middle of
 *   town is bakery / ice cream / cafe / flowers.
 * - **Kit models** fill the rest as mass and skyline. Every sixth plot is reserved
 *   for them so the town is not a wall of identical shopfronts, and downtown plots
 *   prefer towers, which is where the district's vertical scale comes from.
 *
 * ## Draw calls
 *
 * Batched into **2x2 sectors**, not per block. Per-block batching bought frustum
 * culling at 3 draw calls per block — 72 calls at this lattice — against a 22-call
 * budget row. Sectors cost 12 calls (4 sectors x suburban/commercial/venue), plus
 * one skyline and up to three resident interiors. The district is ~60k triangles,
 * so drawing a sector the camera cannot see costs vertex work we can afford and
 * draw calls we cannot.
 *
 * ## Lattice independence
 *
 * Nothing here hard-codes a block pitch. Cells per block are derived from the live
 * `CITY_STREETS` lattice against a target cell size, so this file is correct at the
 * current `blockSize: 32` *and* at the §1.7 `blockSize: 48` that `worldMap.ts`
 * (owner R) still has to land. See the integration note in the report.
 */

const NATURE_DRESSING = ['planter', 'tree-large', 'tree-small'] as const;

export const SUBURBAN_MODELS: readonly string[] = [
  ...SUBURBAN_BUILDING_IDS,
  ...NATURE_DRESSING,
  'fence',
  'fence-low',
  'driveway-long',
  'path-stones-long',
];

export const COMMERCIAL_MODELS: readonly string[] = [
  ...COMMERCIAL_BUILDING_IDS,
  'detail-parasol-a',
  'detail-parasol-b',
];

/**
 * Setback from a lattice line's centre — half its right-of-way, so a plot edge
 * lands exactly on the façade line the ribbon was lofted to.
 *
 * This is a FUNCTION, not the old `CITY.streetHalfWidth + CITY.sidewalkWidth`
 * constant: with the boulevard landed, the two lines through the city centre are
 * `arterial` (ROW 25.00, setback 12.50) and the rest are `street` (18.00 / 9.00).
 * A single 9.00 would have driven plots 3.50 into the boulevard's pavement.
 */
function setbackFor(axis: 'x' | 'z', value: number): number {
  return roadProfile(cityLineClass(axis, value)).rightOfWay / 2;
}

/** Half the pavement on a lattice line — the centre of the walkable strip. */
function sidewalkHalfFor(axis: 'x' | 'z', value: number): number {
  const profile = roadProfile(cityLineClass(axis, value));
  for (const b of profile.bands) if (b.kind === 'sidewalk') return b.width / 2;
  return CITY.sidewalkWidth / 2;
}

/**
 * Half the highway right-of-way (§1.6: 16.8), measured from its centre-line —
 * the keep-out band around the highway where it crosses the lattice.
 */
const HIGHWAY_PLOT_CLEARANCE = 8.4;

/**
 * Target plot sizes (§1.7). A suburban cell of 15.00 swallows the widest house in
 * the kit (13.71) with 1.29 to spare; a downtown cell of 30.00 swallows the widest
 * commercial block (17.40) and every tower.
 */
const TARGET_CELL_SUBURBAN = 15.0;
const TARGET_CELL_DOWNTOWN = 30.0;
/** Keep a hand's breadth of plot around a model so nothing kisses the kerb. */
const CELL_MARGIN = 0.94;
/**
 * A venue may overhang its plot by 1.20 each side onto the 3.60 sidewalk, leaving
 * 2.40 walkable — comfortably over the 1.42 minimum passable gap.
 */
const VENUE_OVERHANG = 2.4;
/**
 * §1.7 asks for 96.00. Taken literally against the *current* 96x80 half-extents it
 * would swallow the whole lattice (the furthest block centre is 93.3 out) and make
 * every block downtown — the uniformity that made the map read as one grey grid.
 * Derived instead, it lands on exactly 96.00 at the §1.7 map size and leaves an
 * outer suburban ring at the current one.
 */
const DOWNTOWN_RADIUS = Math.min(96, 0.55 * Math.hypot(CITY.halfX, CITY.halfZ));
/** One plot in six is held back from the venues so the kit still gets a look-in. */
const KIT_RESERVE_STRIDE = 6;
/** Interiors built up front, so the town centre is furnished in a cold screenshot. */
const EAGER_INTERIORS = 3;

export type CityCollider = { x: number; z: number; radius: number };

export type CityDiagnostics = {
  /** Kit models placed at a scale other than KIT_SCALE. MUST be 0. */
  scaleClamped: number;
  /** Plots where no model in the catalogue fit; they became yards. */
  plotsUnfit: number;
  /** Plots deliberately left empty for variety. */
  plotsSkipped: number;
  /** Catalogue rows whose measured GLB size drifted more than 0.06 units. */
  catalogMismatch: number;
  plots: number;
  venuesPlaced: number;
  venuesUnplaced: readonly string[];
  kitBuildings: number;
  /** Smallest plot allowance the placer had to work with. */
  minAllowance: number;
  /** Tallest thing standing in the district, world units. */
  tallest: number;
  interiorTriangles: number;
  drawCalls: number;
};

export type CityOutput = {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  colliders: CityCollider[];
  triangles: number;
  buildings: number;
  /** §7.3 seam: every building in the district, for NPCs and quest wiring. */
  placedBuildings: PlacedBuilding[];
  venues: VenueRegistry;
  interiors: InteriorSystem;
  diagnostics: CityDiagnostics;
};

type KitBatchName = Exclude<KitId, 'nature'>;

type SectorBatches = {
  suburban: GeometryBatch;
  commercial: GeometryBatch;
  venue: GeometryBatch;
};

type Plot = {
  x: number;
  z: number;
  yaw: number;
  /** Smaller of the two cell dimensions — what a footprint has to fit inside. */
  cell: number;
  downtown: boolean;
  sector: number;
  rank: number;
  seed: number;
};

/** Yaw that turns a model's +Z front towards (dx, dz), snapped to the grid. */
function faceYaw(dx: number, dz: number): number {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? Math.PI / 2 : -Math.PI / 2;
  return dz >= 0 ? 0 : Math.PI;
}

function cellHash(bx: number, bz: number, cx: number, cz: number): number {
  let hash = 2166136261;
  for (const value of [bx, bz, cx, cz]) {
    hash ^= value + 0x9e3d;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function sectorOf(x: number, z: number): number {
  return (x < CITY.centerX ? 0 : 1) + (z < CITY.centerZ ? 0 : 2);
}

/**
 * A chain of circles down the long axis of a footprint.
 *
 * One circle of radius `max(w, d) / 2` — what the district used to push — bulges
 * past the corners of a long building and puts an invisible wall out in the road.
 * A chain tracks the box closely enough that the pavement stays walkable.
 */
function boxChain(
  out: CityCollider[],
  x: number,
  z: number,
  yaw: number,
  width: number,
  depth: number,
): void {
  const long = Math.max(width, depth);
  const short = Math.min(width, depth);
  const radius = short / 2;
  const count = Math.max(1, Math.round(long / short));
  const alongX = width >= depth;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0 : -long / 2 + radius + (i * (long - short)) / (count - 1);
    const lx = alongX ? t : 0;
    const lz = alongX ? 0 : t;
    out.push({ x: x + lx * cos + lz * sin, z: z - lx * sin + lz * cos, radius });
  }
}

export function buildCity(library: AssetLibrary): CityOutput {
  const group = new THREE.Group();
  group.name = 'city-district';
  const meshes: THREE.Mesh[] = [];
  const colliders: CityCollider[] = [];
  const placedBuildings: PlacedBuilding[] = [];

  const sectors: SectorBatches[] = [0, 1, 2, 3].map(() => ({
    suburban: new GeometryBatch('uv'),
    commercial: new GeometryBatch('uv'),
    venue: new GeometryBatch('color'),
  }));

  const diagnostics: CityDiagnostics = {
    scaleClamped: 0,
    plotsUnfit: 0,
    plotsSkipped: 0,
    catalogMismatch: 0,
    plots: 0,
    venuesPlaced: 0,
    venuesUnplaced: [],
    kitBuildings: 0,
    minAllowance: Infinity,
    tallest: 0,
    interiorTriangles: 0,
    drawCalls: 0,
  };

  // --- 1. Enumerate plots from the live lattice ------------------------------

  const plots: Plot[] = [];
  const { x: streetsX, z: streetsZ } = CITY_STREETS;

  for (let bz = 0; bz < streetsZ.length - 1; bz += 1) {
    for (let bx = 0; bx < streetsX.length - 1; bx += 1) {
      const x0 = streetsX[bx] + setbackFor('x', streetsX[bx]);
      const x1 = streetsX[bx + 1] - setbackFor('x', streetsX[bx + 1]);
      const z0 = streetsZ[bz] + setbackFor('z', streetsZ[bz]);
      const z1 = streetsZ[bz + 1] - setbackFor('z', streetsZ[bz + 1]);
      const interiorX = x1 - x0;
      const interiorZ = z1 - z0;
      if (interiorX < 6 || interiorZ < 6) continue;

      const blockCentreX = (x0 + x1) / 2;
      const blockCentreZ = (z0 + z1) / 2;
      const downtown =
        Math.hypot(blockCentreX - CITY.centerX, blockCentreZ - CITY.centerZ) < DOWNTOWN_RADIUS;
      const target = downtown ? TARGET_CELL_DOWNTOWN : TARGET_CELL_SUBURBAN;
      const cellsX = Math.max(1, Math.min(3, Math.round(interiorX / target)));
      const cellsZ = Math.max(1, Math.min(3, Math.round(interiorZ / target)));
      const cellX = interiorX / cellsX;
      const cellZ = interiorZ / cellsZ;
      const single = cellsX === 1 && cellsZ === 1;

      for (let cz = 0; cz < cellsZ; cz += 1) {
        for (let cx = 0; cx < cellsX; cx += 1) {
          const centreX = x0 + (cx + 0.5) * cellX;
          const centreZ = z0 + (cz + 0.5) * cellZ;
          // A cell in a subdivided block faces out of the block; a block that *is*
          // one cell faces the middle of town, so from the town square you are
          // looking at shopfronts and not at back walls.
          // The highway climbs through the lattice on its way north (see
          // HIGHWAYS in RoadNetwork.ts): a plot its right-of-way intrudes
          // into stays a yard. Half the cell diagonal is the farthest any
          // footprint corner can sit from the plot centre.
          const halfDiagonal = Math.hypot(cellX, cellZ) / 2;
          if (highwayDistanceAt(centreX, centreZ) < halfDiagonal + HIGHWAY_PLOT_CLEARANCE) {
            diagnostics.plotsSkipped += 1;
            continue;
          }
          const yaw = single
            ? faceYaw(CITY.centerX - centreX, CITY.centerZ - centreZ)
            : faceYaw(centreX - blockCentreX, centreZ - blockCentreZ);
          plots.push({
            x: centreX,
            z: centreZ,
            yaw,
            cell: Math.min(cellX, cellZ),
            downtown,
            sector: sectorOf(centreX, centreZ),
            rank: Math.hypot(centreX - CITY.centerX, centreZ - CITY.centerZ),
            seed: cellHash(bx, bz, cx, cz),
          });
        }
      }
    }
  }

  plots.sort((a, b) => a.rank - b.rank);
  diagnostics.plots = plots.length;

  // --- 2. Venues claim the good plots ----------------------------------------

  const slotToPlot = new Map<VenueSlot, Plot>();
  const offered: VenueSlot[] = [];
  plots.forEach((plot, index) => {
    if (index % KIT_RESERVE_STRIDE === KIT_RESERVE_STRIDE - 1) return;
    const slot: VenueSlot = {
      x: plot.x,
      z: plot.z,
      yaw: plot.yaw,
      allowance: plot.cell + VENUE_OVERHANG,
      rank: plot.rank,
    };
    slotToPlot.set(slot, plot);
    offered.push(slot);
  });

  const venueResult = placeVenues(offered, createSeededRandom(WORLD.seed + 4201));
  diagnostics.venuesPlaced = venueResult.placements.length;
  diagnostics.venuesUnplaced = venueResult.unplaced;

  const claimed = new Set<Plot>();
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  let triangles = 0;

  for (const placement of venueResult.placements) {
    const plot = slotToPlot.get(placement.slot);
    if (!plot) continue;
    claimed.add(plot);

    const spec = placement.venue.spec;
    const batch = sectors[plot.sector].venue;
    euler.set(0, placement.venue.yaw, 0);
    quaternion.setFromEuler(euler);
    position.set(plot.x, heightAt(plot.x, plot.z) - 0.02, plot.z);
    matrix.compose(position, quaternion, one);
    batch.add(placement.shell.exterior, matrix);
    batch.add(placement.shell.interiorShell, matrix);

    colliders.push(...placement.venue.colliders);
    const height = wallHeight(spec) + spec.footprint.depth * 0.18;
    diagnostics.tallest = Math.max(diagnostics.tallest, height);
    diagnostics.minAllowance = Math.min(diagnostics.minAllowance, placement.slot.allowance);

    placedBuildings.push({
      id: spec.id,
      kit: 'procedural',
      modelId: null,
      kind: spec.kind,
      x: plot.x,
      z: plot.z,
      yaw: placement.venue.yaw,
      scale: 1,
      size: new THREE.Vector3(spec.footprint.width, height, spec.footprint.depth),
      door: {
        x: placement.venue.doorApron.x,
        z: placement.venue.doorApron.z,
        yaw: placement.venue.doorApron.yaw,
        width: doorGap(spec),
      },
      venue: spec.id,
      storeys: spec.storeys,
    });
  }
  triangles += venueResult.triangles;

  // --- 3. Kit models fill everything else ------------------------------------

  for (const plot of plots) {
    if (claimed.has(plot)) continue;
    const rng = createSeededRandom(WORLD.seed + 3301 + plot.seed);
    const skipRoll = rng();
    const towerRoll = rng();
    const modelRoll = rng();
    const jitterX = (rng() - 0.5) * plot.cell * 0.08;
    const jitterZ = (rng() - 0.5) * plot.cell * 0.08;

    // Gaps read as yards and car parks; a solid grid looks synthetic.
    if (skipRoll < (plot.downtown ? 0.1 : 0.2)) {
      diagnostics.plotsSkipped += 1;
      continue;
    }

    const allowance = plot.cell * CELL_MARGIN;
    diagnostics.minAllowance = Math.min(diagnostics.minAllowance, allowance);

    let entry: KitEntry | null = null;
    const kit: KitBatchName = plot.downtown ? 'commercial' : 'suburban';
    if (plot.downtown) {
      if (towerRoll < 0.42) entry = pickFitting(TOWER_CATALOG, allowance, modelRoll);
      if (!entry) entry = pickFitting(COMMERCIAL_CATALOG, allowance, modelRoll);
    } else {
      entry = pickFitting(SUBURBAN_CATALOG, allowance, modelRoll);
    }
    if (!entry) {
      diagnostics.plotsUnfit += 1;
      continue;
    }

    const asset = library.get(kit, entry.id);
    if (!asset) {
      diagnostics.plotsUnfit += 1;
      continue;
    }
    if (catalogDrift(entry, asset) > 0.06) diagnostics.catalogMismatch += 1;

    // The invariant, asserted rather than assumed: nothing is ever rescaled to fit.
    if (Math.max(entry.width, entry.depth) > allowance) diagnostics.scaleClamped += 1;

    const px = plot.x + jitterX;
    const pz = plot.z + jitterZ;
    placeModel(sectors[plot.sector][kit], asset, px, pz, KIT_SCALE, plot.yaw, matrix, quaternion, euler, position);
    boxChain(colliders, px, pz, plot.yaw, entry.width, entry.depth);
    diagnostics.kitBuildings += 1;
    diagnostics.tallest = Math.max(diagnostics.tallest, entry.height);

    placedBuildings.push({
      id: `kit-${entry.id}-${placedBuildings.length}`,
      kit,
      modelId: entry.id,
      kind: 'filler',
      x: px,
      z: pz,
      yaw: plot.yaw,
      scale: KIT_SCALE,
      size: new THREE.Vector3(entry.width, entry.height, entry.depth),
      door: null,
      venue: null,
      storeys: entry.storeys,
    });
  }

  // --- 4. Pavement dressing ---------------------------------------------------

  addStreetFurniture(library, sectors, streetsX, streetsZ, colliders);

  // --- 5. Bake the sectors ----------------------------------------------------

  sectors.forEach((batches, index) => {
    for (const name of ['suburban', 'commercial', 'venue'] as const) {
      const batch = batches[name];
      const geometry = batch.build();
      if (!geometry) continue;
      const material = library.material(name === 'venue' ? 'nature' : name);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `city-${name}-sector-${index}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      meshes.push(mesh);
      triangles += batch.triangles;
    }
  });

  const skyline = buildSkyline(library, createSeededRandom(WORLD.seed + 5107));
  if (skyline) {
    group.add(skyline.mesh);
    meshes.push(skyline.mesh);
    triangles += skyline.triangles;
    diagnostics.kitBuildings += skyline.buildings;
    colliders.push(...skyline.colliders);
  }

  // --- 6. Interiors -----------------------------------------------------------

  const interiors = createInteriorSystem(
    group,
    venueResult.registry.all(),
    library.material('nature'),
    WORLD.seed + 3301,
    (x, z) => heightAt(x, z) - 0.02,
  );

  const nearest = [...venueResult.registry.all()]
    .sort(
      (a, b) =>
        Math.hypot(a.origin.x - CITY.centerX, a.origin.z - CITY.centerZ) -
        Math.hypot(b.origin.x - CITY.centerX, b.origin.z - CITY.centerZ),
    )
    .slice(0, EAGER_INTERIORS);
  for (const venue of nearest) {
    const build = interiors.forceBuild(venue.spec.id);
    if (!build) continue;
    meshes.push(build.furniture);
    colliders.push(...build.colliders);
  }
  diagnostics.interiorTriangles = interiors.diagnostics.triangles;
  triangles += interiors.diagnostics.triangles;
  diagnostics.drawCalls = meshes.filter((mesh) => mesh.visible).length;

  return {
    group,
    meshes,
    colliders,
    triangles,
    buildings: placedBuildings.length,
    placedBuildings,
    venues: venueResult.registry,
    interiors,
    diagnostics,
  };
}

function placeModel(
  batch: GeometryBatch,
  asset: ModelAsset,
  x: number,
  z: number,
  scale: number,
  yaw: number,
  matrix: THREE.Matrix4,
  quaternion: THREE.Quaternion,
  euler: THREE.Euler,
  position: THREE.Vector3,
): void {
  euler.set(0, yaw, 0);
  quaternion.setFromEuler(euler);
  // Sink a touch: the city terrain is flattened but not perfectly level.
  position.set(x, heightAt(x, z) - 0.12, z);
  matrix.compose(position, quaternion, new THREE.Vector3(scale, scale, scale));
  // Kit models are modelled around their own footprint centre; re-centre on XZ
  // anyway so a mis-authored piece cannot drift into the street.
  matrix.multiply(
    new THREE.Matrix4().makeTranslation(
      -(asset.min.x + asset.size.x / 2),
      0,
      -(asset.min.z + asset.size.z / 2),
    ),
  );
  batch.add(asset, matrix);
}

/**
 * Planters and street trees down the middle of the pavement.
 *
 * At `KIT_SCALE` a kit tree is a real street tree rather than the shrub it was at
 * 5.6 — the canopy overhangs the kerb, which is exactly what a canopy does. The
 * trunk gets a collider so you cannot walk through it.
 */
function addStreetFurniture(
  library: AssetLibrary,
  sectors: readonly SectorBatches[],
  streetsX: readonly number[],
  streetsZ: readonly number[],
  colliders: CityCollider[],
): void {
  const random = createSeededRandom(WORLD.seed + 6113);
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  const scaleVector = new THREE.Vector3(KIT_SCALE, KIT_SCALE, KIT_SCALE);
  for (let bz = 0; bz < streetsZ.length - 1; bz += 1) {
    for (let bx = 0; bx < streetsX.length - 1; bx += 1) {
      const x0 = streetsX[bx] + setbackFor('x', streetsX[bx]);
      const x1 = streetsX[bx + 1] - setbackFor('x', streetsX[bx + 1]);
      const z0 = streetsZ[bz] + setbackFor('z', streetsZ[bz]);
      const z1 = streetsZ[bz + 1] - setbackFor('z', streetsZ[bz + 1]);
      if (x1 - x0 < 6 || z1 - z0 < 6) continue;

      // Centre of the pavement: the block edge minus half THAT line's sidewalk.
      // The boulevard's is 5.00 against a street's 3.60, so one shared inset put
      // every planter on a boulevard 0.70 short of the middle of the walk.
      const ix0 = sidewalkHalfFor('x', streetsX[bx]);
      const ix1 = sidewalkHalfFor('x', streetsX[bx + 1]);
      const iz0 = sidewalkHalfFor('z', streetsZ[bz]);
      const iz1 = sidewalkHalfFor('z', streetsZ[bz + 1]);
      const edges: readonly [number, number, number, number][] = [
        [x0, z0 - iz0, x1, z0 - iz0],
        [x0, z1 + iz1, x1, z1 + iz1],
        [x0 - ix0, z0, x0 - ix0, z1],
        [x1 + ix1, z0, x1 + ix1, z1],
      ];

      for (const [ax, az, bxEnd, bzEnd] of edges) {
        const length = Math.hypot(bxEnd - ax, bzEnd - az);
        const count = Math.max(1, Math.round(length / 12));
        for (let i = 0; i < count; i += 1) {
          const t = (i + 0.5) / count;
          const px = ax + (bxEnd - ax) * t;
          const pz = az + (bzEnd - az) * t;
          const roll = random();
          const modelRoll = random();
          const yawRoll = random();
          if (roll > 0.5) continue;

          const modelId = NATURE_DRESSING[Math.floor(modelRoll * NATURE_DRESSING.length)];
          const asset = library.get('suburban', modelId);
          if (!asset) continue;

          euler.set(0, yawRoll * Math.PI * 2, 0);
          quaternion.setFromEuler(euler);
          position.set(px, heightAt(px, pz) - 0.06, pz);
          matrix.compose(position, quaternion, scaleVector);
          sectors[sectorOf(px, pz)].suburban.add(asset, matrix);
          // Trunk only. A canopy collider would wall off the pavement.
          colliders.push({ x: px, z: pz, radius: modelId === 'planter' ? 1.1 : 0.75 });
        }
      }
    }
  }
}

/**
 * The margin outside the street lattice, so the city has a silhouette from the
 * meadow instead of ending at a hard edge. Towers near the lattice, low-detail
 * blocks further out; all at `KIT_SCALE`, because a skyline that is secretly
 * half-size is what makes a distance read wrong.
 */
function buildSkyline(
  library: AssetLibrary,
  random: () => number,
): { mesh: THREE.Mesh; triangles: number; buildings: number; colliders: CityCollider[] } | null {
  const batch = new GeometryBatch('uv');
  const colliders: CityCollider[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  let buildings = 0;

  const latticeMinX = CITY_STREETS.x[0];
  const latticeMaxX = CITY_STREETS.x[CITY_STREETS.x.length - 1];
  const latticeMinZ = CITY_STREETS.z[0];
  const latticeMaxZ = CITY_STREETS.z[CITY_STREETS.z.length - 1];
  const step = 14;

  for (let z = CITY.centerZ - CITY.halfZ; z <= CITY.centerZ + CITY.halfZ; z += step) {
    for (let x = CITY.centerX - CITY.halfX; x <= CITY.centerX + CITY.halfX; x += step) {
      const roll = random();
      const modelRoll = random();
      const yawRoll = random();
      const jitterX = (random() - 0.5) * 4;
      const jitterZ = (random() - 0.5) * 4;

      const inLattice =
        x > latticeMinX - 6 && x < latticeMaxX + 6 && z > latticeMinZ - 6 && z < latticeMaxZ + 6;
      if (inLattice || roll > 0.55) continue;

      const px = x + jitterX;
      const pz = z + jitterZ;
      if (roadDistanceAt(px, pz) < 12) continue;

      // Near the lattice the margin reads as more city, so it gets real towers.
      const nearCity =
        Math.hypot(px - CITY.centerX, pz - CITY.centerZ) < DOWNTOWN_RADIUS + 40;
      const catalog = nearCity ? TOWER_CATALOG : BACKDROP_CATALOG;
      const entry = catalog[Math.floor(modelRoll * catalog.length)];
      const asset = library.get('commercial', entry.id);
      if (!asset) continue;

      euler.set(0, Math.round(yawRoll * 4) * (Math.PI / 2), 0);
      quaternion.setFromEuler(euler);
      position.set(px, heightAt(px, pz) - 0.12, pz);
      matrix.compose(position, quaternion, new THREE.Vector3(KIT_SCALE, KIT_SCALE, KIT_SCALE));
      matrix.multiply(
        new THREE.Matrix4().makeTranslation(
          -(asset.min.x + asset.size.x / 2),
          0,
          -(asset.min.z + asset.size.z / 2),
        ),
      );
      batch.add(asset, matrix);
      buildings += 1;
      boxChain(colliders, px, pz, 0, entry.width, entry.depth);
    }
  }

  const geometry = batch.build();
  if (!geometry) return null;

  const mesh = new THREE.Mesh(geometry, library.material('commercial'));
  mesh.name = 'city-skyline';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return { mesh, triangles: batch.triangles, buildings, colliders };
}
