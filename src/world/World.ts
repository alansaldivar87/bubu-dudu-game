import * as THREE from 'three';
import { isMobileViewport } from '../core/device';
import type { FrameContext } from '../core/types';
import {
  ColliderFlag,
  addLegacyCircles,
  createColliderWorld,
  type ColliderWorld,
} from '../physics/ColliderWorld';
import { createCritterSystem, type CritterSystem } from '../systems/CritterSystem';
import { createNpcSystem, type NpcSystem } from '../systems/NpcDirector';
import { residentNpcSpecs } from '../characters/TownCast';
import type { Npc } from '../entities/Npc';
import { ParticleFx } from '../systems/ParticleFx';
import { createTrafficSystem, type TrafficSystem } from '../systems/TrafficSystem';
import { createRailSystem, type RailSystem } from '../systems/RailSystem';
import { createSkyTrafficSystem, type SkyTrafficSystem } from '../systems/SkyTrafficSystem';
import { indexVenueAnchors, type AnchorIndex } from './AnchorIndex';
import { AssetLibrary } from './AssetLibrary';
import { HittableProps, type HittableKind, type PunchResult } from './HittableProps';
import { COMMERCIAL_MODELS, SUBURBAN_MODELS, buildCity, type CityDiagnostics } from './CityDistrict';
import { zoningTotals, type ZoningTotals } from './Zoning';
import { buildFarmsteads } from './FarmStructures';
import { NATURE_MODELS, buildScatter } from './ScatterField';
import { SkySystem } from './Sky';
import { Terrain } from './Terrain';
import { WorldOutlines, markNoOutline } from './outline';
import { buildRoadMesh, type RoadMeshOutput } from './RoadMesh';
import {
  buildRoadNetwork,
  roadCurvatureReport,
  roadFieldStats,
  signalStateAt,
  type RoadCurvatureReport,
  type RoadNetwork,
  type SignalState,
} from './RoadNetwork';
import { createRoadSurfaceSampler, type RoadSurfaceSample, type RoadSurfaceSampler } from './RoadSurface';
import { buildRoadSigns, type RoadSignsOutput } from './RoadSigns';
import { createTrafficControl, type TrafficControl } from './TrafficControl';
import { buildingFootprintCount, clearBuildingFootprints } from './BuildingFootprints';
import type { PlacedBuilding, VenueId, VenueRegistry } from './VenueCatalogue';
import type { InteriorSystem } from './interior/InteriorKit';
import { CITY, WORLD, gradeReport, heightAt } from './worldMap';

type Collider = { x: number; z: number; radius: number };

export type WorldStats = {
  props: number;
  buildings: number;
  structures: number;
  chunks: number;
  /**
   * Nature chunks the mobile draw-distance cull is hiding this frame (§E.4).
   * Always 0 on desktop, where nothing culls. This is the only counter that
   * would move if `SCATTER_CULL_RADIUS` silently stopped being applied, so a
   * capture can assert the LOD ran rather than assuming it.
   */
  chunksCulled: number;
  propTriangles: number;
  cityTriangles: number;
  farmTriangles: number;
  colliders: number;
  missingModels: number;
  ready: boolean;
};

/** Everything the diagnostics block publishes about the world's subsystems. */
export type WorldSubsystemStats = {
  roads: {
    triangles: number;
    drawCalls: number;
    spans: number;
    intersections: number;
    crosswalks: number;
    signals: number;
    stopSigns: number;
    props: number;
    /** Bus stops actually built on the kerb (see TransitStops.ts). */
    busStops: number;
    /**
     * The analytic distance field behind every plot, plant and NPC placement:
     * how many segments it indexes, per class; the fullest broadphase cell
     * (a proxy for worst-case query cost); and how many queries have been
     * served since load. `profiles.arterial > 0` is the machine-readable proof
     * that the boulevards exist as their own class and not as wide streets.
     *
     * `footpaths` is reported separately because `path`-class edges are NOT
     * packed into the field — nothing should be pushed away from a footpath the
     * way it is pushed away from a carriageway. `footpaths.edges > 0` is the
     * only counter that proves §C.9's park spiral survived a rebuild.
     */
    field: {
      segments: number;
      profiles: Record<'highway' | 'arterial' | 'street', number>;
      footpaths: { edges: number; length: number };
      bucketMax: number;
      distanceQueries: number;
    };
    /**
     * §B/§F.3 curvature gates. `maxTurnDeg` must stay under 31.79 or a bow's
     * waypoint stops mitring and grows an intersection deck; `maxTrim` reads
     * out how far a crossing was pushed off square, against 8.40 for a right
     * angle. `curvedEdges` going to 0 means the lattice quietly went straight.
     */
    curvature: RoadCurvatureReport;
    /**
     * Live §2.6 state of the town-centre junction (Boba x Custard), from the
     * same clock the lenses, the NPC gating and TrafficControl read. Lets a
     * capture script wait for a known colour instead of guessing at phase.
     */
    centreSignal: {
      node: number;
      offsetSeconds: number;
      eastWest: SignalState;
      northSouth: SignalState;
    } | null;
  } | null;
  /**
   * The §C grade audit, computed once at world build. `gradeSamplesOverCap` is a
   * CI gate and must stay 0: it counts every 1 m sample along every carriageway
   * and footway centre line whose 8 m central-difference grade exceeds 8 %.
   */
  terrain: {
    districtRelief: number;
    maxStreetGrade: number;
    maxSidewalkGrade: number;
    maxTerrainGrade: number;
    gradeSamplesOverCap: number;
    /** Open country beyond the city rectangle: measured, not gated. */
    outsideMaxGrade: number;
    outsideSamplesOverCap: number;
  } | null;
  zoning: ZoningTotals;
  city: CityDiagnostics | null;
  /**
   * Building footprints registered for the scatter layers to plant around.
   *
   * Zero after the city has landed is the signature of the ordering bug: every
   * ground layer would then be planting as if the town hall were an empty field.
   * Read it beside `grass.blockedByBuilding` — the pair says both "the gate is
   * loaded" and "the gate is firing".
   */
  buildingFootprints: number;
  interiors: InteriorSystem['diagnostics'] | null;
  grass: ReturnType<NonNullable<Terrain['grass']>['getStats']> | null;
  sky: ReturnType<SkySystem['diagnostics']>;
  outlines: ReturnType<WorldOutlines['diagnostics']>;
  npcs: ReturnType<NpcSystem['diagnostics']> | null;
  critters: ReturnType<CritterSystem['diagnostics']> | null;
  hittables: ReturnType<HittableProps['diagnostics']> | null;
  particles: ReturnType<ParticleFx['diagnostics']>;
  vehicles: ReturnType<TrafficSystem['diagnostics']> | null;
  rail: ReturnType<RailSystem['diagnostics']> | null;
  skyTraffic: ReturnType<SkyTrafficSystem['diagnostics']> | null;
  /** Venue anchor claims (world/AnchorIndex.ts). Null until the city lands. */
  anchors: ReturnType<AnchorIndex['diagnostics']> | null;
};

/**
 * Mobile scatter thinning (§E.4). `buildScatter` divides each layer's grid pitch
 * by `sqrt(density)`, so 0.5 halves the jittered-grid prop count.
 *
 * It produces a *different* grid, not a subset of the desktop one, so mobile and
 * desktop do not share prop positions. That is what the parameter was built for
 * and it costs nothing that matters: both are seeded, so each platform is
 * reproducible against itself, which is all a capture baseline needs.
 *
 * 0.5 and not lower. Measured: 0.5 takes the world's prop triangles 464,212 ->
 * 343,540; pushing on to 0.4 only reaches 322,491, because a growing share of
 * what is left is the farm rows and fencing, which are not jittered-grid layers
 * and do not thin. The extra 6 % is not worth the extra bald ground.
 */
const MOBILE_SCATTER_DENSITY = 0.5;

/**
 * Mobile draw distance for baked nature chunks, in metres (§E.4).
 *
 * Chosen against the fog rather than against the budget. `fogNear` is 190, so
 * 200 is the nearest radius at which a prop has begun to haze out at all; the
 * budget would have been happy with 240, but `prairie` — the one vantage whose
 * vegetation is dense in the NEAR field — needs the extra 40 m of reach to pass,
 * and 200 is where that stops costing anything the fog does not already hide.
 */
const SCATTER_CULL_RADIUS = 200;

/**
 * Owns everything that is not a character: ground, sky, vegetation, the road
 * network, the city and the farm belt.
 *
 * The terrain, sky and roads are built synchronously so the very first frame
 * already shows a lit landscape with streets in it; the Kenney models stream in
 * behind that and populate the world when they land.
 *
 * Collision moved out of here. `ColliderWorld` (`src/physics/`) is now the single
 * broadphase — this class only collects `{x, z, radius}` circles from the
 * generators and bakes them into it once, at the end of `populate()`.
 */
export class World {
  readonly group = new THREE.Group();
  readonly terrain: Terrain;
  readonly sky: SkySystem;
  /** The one collision authority. Baked once `ready` resolves. */
  readonly physics: ColliderWorld;
  /** The world's cartoon ink line. Registered against `group` as props stream in. */
  readonly outlines: WorldOutlines;
  /** Road graph — the sidewalk network NPCs walk and the lattice the city sits on. */
  readonly roads: RoadNetwork;
  /** Analytic paved-surface heights (kerbs, slabs, decks) layered over `heightAt`. */
  readonly roadSurface: RoadSurfaceSampler;
  /**
   * §7.3 right-of-way seam for vehicles: "may I enter node N from edge E at t?".
   * Pure queries over `roads` — owns no state, safe to call from anywhere.
   */
  readonly traffic: TrafficControl;
  /** Resolves once every prop has been placed; awaited by tests and captures. */
  readonly ready: Promise<void>;
  readonly mobile: boolean;

  /** §7.3 seams, populated when the city lands. */
  venues: VenueRegistry | null = null;
  /**
   * Claimable stools, counters and queue spots over `venues`. Built with the city
   * and handed to the NPC director, which has queried an `AnchorRegistry` since it
   * was written without one ever being passed.
   */
  anchors: AnchorIndex | null = null;
  placedBuildings: readonly PlacedBuilding[] = [];

  private roadMesh: RoadMeshOutput | null = null;
  private roadSigns: RoadSignsOutput | null = null;
  /** Mobile only — the baked nature chunks the draw-distance cull toggles. */
  private scatterChunks: readonly THREE.Mesh[] = [];
  private lastCameraX = 0;
  private lastCameraZ = 0;
  private interiors: InteriorSystem | null = null;

  /**
   * Raises the lid on the room the player is standing in, and only that one.
   *
   * Thin pass-through rather than a public `interiors` field: the streaming
   * system owns residency and eviction, and the caller has no business reaching
   * past this into either.
   */
  setOccupiedInterior(venue: VenueId | null): void {
    this.interiors?.setOccupied(venue);
  }

  private cityDiagnostics: CityDiagnostics | null = null;
  /**
   * The grade audit rakes ~15 k terrain samples and walks every centre line, so
   * it runs once on the first diagnostics read rather than per frame or at build
   * time — nothing in gameplay depends on it, and the field it measures is a
   * pure function of the seed, so one evaluation is the whole truth.
   */
  private terrainDiagnostics: WorldSubsystemStats['terrain'] = null;
  private npcs: NpcSystem | null = null;
  private critters: CritterSystem | null = null;
  /** Live punchable trees / breakables; null until the scatter lands. */
  private hittables: HittableProps | null = null;
  /** One pooled burst cloud shared by every hit effect in the world. */
  private readonly particles: ParticleFx;
  /**
   * The vehicle fleet (§7.3). Named `fleet`, not `traffic` — `traffic` is the
   * readonly TrafficControl right-of-way seam above, and the two collided when
   * PRs #4 and #5 auto-merged.
   */
  private fleet: TrafficSystem | null = null;
  /** The elevated park railway (§7.3): viaduct, three stations, one train. */
  private rail: RailSystem | null = null;
  /** Ambient aircraft on closed-form circles above the town. */
  private skyTraffic: SkyTrafficSystem | null = null;

  private readonly library: AssetLibrary;
  private readonly surfaceScratch: RoadSurfaceSample = { delta: 0, kind: null };
  private readonly pendingColliders: Collider[] = [];
  private readonly stats: WorldStats = {
    props: 0,
    buildings: 0,
    structures: 0,
    chunks: 0,
    chunksCulled: 0,
    propTriangles: 0,
    cityTriangles: 0,
    farmTriangles: 0,
    colliders: 0,
    missingModels: 0,
    ready: false,
  };

  private readonly populated: THREE.Object3D[] = [];
  private disposed = false;
  /** Simulation clock as of the last `update()`, for the signal diagnostics row. */
  private signalElapsed = 0;
  /** Road-node id of the town-centre junction, or -1 if the lattice moved. */
  private readonly centreNode: number;
  /**
   * Wall clock, NOT a frame counter. Headless capture runs rAF at roughly 1 fps,
   * where `frame % 30` means "once every half minute" and the screenshot
   * photographs an outline system that never adopted anything.
   */
  private lastOutlineRegister = 0;

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    loadingManager?: THREE.LoadingManager,
  ) {
    this.group.name = 'world';
    this.mobile = isMobileViewport();

    this.terrain = new Terrain(renderer, loadingManager, {
      grassDensity: this.mobile ? 0.45 : 1,
      mobile: this.mobile,
    });
    this.group.add(this.terrain.mesh);
    scene.add(this.group);

    this.sky = new SkySystem(scene, renderer, loadingManager);

    // Built before the kits are awaited so streets are in the very first frame.
    // Both are procedural and default `ground` to `worldMap.heightAt` — the same
    // sampler the terrain mesh is built from, so the ribbon lands parallel to the
    // ground rather than merely near it.
    this.roads = buildRoadNetwork();
    // Analytic twin of the road mesh's height law, so kerbs, sidewalk slabs and
    // intersection decks are WALKABLE ground, not scenery you sink through.
    this.roadSurface = createRoadSurfaceSampler(this.roads);
    this.traffic = createTrafficControl(this.roads);
    this.centreNode = this.roads.nodes.findIndex(
      (node) => Math.abs(node.x - CITY.centerX) < 0.5 && Math.abs(node.z - CITY.centerZ) < 0.5,
    );
    this.physics = createColliderWorld(
      (x, z) => this.walkHeightAt(x, z),
      (x, z) => {
        const kind = this.roadSurface.sampleAt(x, z, this.surfaceScratch).kind;
        return kind === 'asphalt' ? 'road' : kind === 'sidewalk' ? 'sidewalk' : 'terrain';
      },
    );
    // Mobile gets the same reach as desktop — ink that stops 20 units out is the
    // defect, not the saving — and pays for it out of a smaller budget instead:
    // fewer, cheaper hulls, still nearest-first. Its triangle row is the tight
    // one (267k of 300k before this pass grew), so the allowance is deliberately
    // below the desktop figure rather than a scaled copy of it.
    this.outlines = new WorldOutlines(
      this.mobile
        ? { camera, enabled: true, range: 55, maxMeshes: 8, triangleBudget: 36_000 }
        : { camera },
    );
    this.group.add(this.outlines.group);

    this.particles = new ParticleFx(WORLD_SEED + 77);
    this.group.add(this.particles.points);


    this.library = new AssetLibrary(loadingManager);
    this.ready = this.populate();
  }

  /** Authoritative ground height — the same function the terrain mesh is built from. */
  heightAt(x: number, z: number): number {
    return heightAt(x, z);
  }

  /**
   * Walkable ground height: terrain PLUS any paved surface (road deck, kerb,
   * sidewalk slab) drawn over it. This is what feet stand on; `heightAt` is what
   * the dirt is. Anything that walks — player, companion, NPCs, critters —
   * samples this one.
   */
  walkHeightAt(x: number, z: number): number {
    return heightAt(x, z) + this.roadSurface.deltaAt(x, z);
  }

  getStats(): Readonly<WorldStats> {
    return this.stats;
  }

  getSubsystemStats(): WorldSubsystemStats {
    const centre = this.centreNode >= 0 ? this.roads.nodes[this.centreNode] : null;
    const roads =
      this.roadMesh && this.roadSigns
        ? {
            triangles: this.roadMesh.triangles + this.roadSigns.triangles,
            drawCalls: this.roadMesh.drawCalls + this.roadSigns.drawCalls,
            spans: this.roadMesh.spans,
            intersections: this.roadMesh.intersections,
            crosswalks: this.roadMesh.crosswalks,
            signals: this.roadSigns.signals,
            stopSigns: this.roadSigns.stopSigns,
            props: this.roadSigns.props,
            busStops: this.roadSigns.busStops,
            field: roadFieldStats(),
            curvature: roadCurvatureReport(),
            centreSignal: centre
              ? {
                  node: centre.id,
                  offsetSeconds: centre.signalOffset,
                  eastWest: signalStateAt(0, centre.signalOffset, this.signalElapsed),
                  northSouth: signalStateAt(1, centre.signalOffset, this.signalElapsed),
                }
              : null,
          }
        : null;
    if (!this.terrainDiagnostics) {
      const grades = gradeReport();
      this.terrainDiagnostics = {
        districtRelief: grades.districtRelief,
        maxStreetGrade: grades.maxCarriageway,
        maxSidewalkGrade: grades.maxSidewalk,
        maxTerrainGrade: grades.maxTerrainGrade,
        gradeSamplesOverCap: grades.samplesOverCap,
        outsideMaxGrade: grades.outsideDistrict.maxGrade,
        outsideSamplesOverCap: grades.outsideDistrict.samplesOverCap,
      };
    }
    return {
      roads,
      terrain: this.terrainDiagnostics,
      // §C.10: zoning is a pure function of the lattice, so it answers whether
      // or not the city has finished streaming its models in. Publishing it
      // beside `city` is what lets a capture tell "the town hall has no plot"
      // apart from "the town hall's GLB has not landed yet".
      zoning: zoningTotals(),
      city: this.cityDiagnostics,
      buildingFootprints: buildingFootprintCount(),
      interiors: this.interiors ? this.interiors.diagnostics : null,
      grass: this.terrain.grass ? this.terrain.grass.getStats() : null,
      sky: this.sky.diagnostics(),
      outlines: this.outlines.diagnostics(),
      npcs: this.npcs ? this.npcs.diagnostics() : null,
      critters: this.critters ? this.critters.diagnostics() : null,
      hittables: this.hittables ? this.hittables.diagnostics() : null,
      particles: this.particles.diagnostics(),
      vehicles: this.fleet ? this.fleet.diagnostics() : null,
      rail: this.rail ? this.rail.diagnostics() : null,
      skyTraffic: this.skyTraffic ? this.skyTraffic.diagnostics() : null,
      anchors: this.anchors ? this.anchors.diagnostics() : null,
    };
  }

  /**
   * Resolve a punch swing against the live props. Direction is the puncher's
   * facing; only props in that half-plane within `radius` of (x, z) react.
   */
  punchAt(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    radius: number,
    strength: number,
  ): PunchResult {
    if (!this.hittables) return { hits: 0, trees: 0, broken: 0 };
    return this.hittables.punch(x, z, dirX, dirZ, radius, strength);
  }

  /** Nearest live unbroken hittable of `kind` — test-hook seam (probes can't
   *  know scattered live-slot positions a priori). Null until populate(). */
  nearestHittable(x: number, z: number, kind: HittableKind): { x: number; z: number } | null {
    return this.hittables?.nearest(x, z, kind) ?? null;
  }

  /** Live NPC agents, for interaction passes. Empty until the world is ready. */
  get agents(): readonly Npc[] {
    return this.npcs ? this.npcs.agents : [];
  }

  /** Startle the wildlife — birds take off, ground critters bolt. */
  scareCritters(x: number, y: number, z: number, radius: number): void {
    this.critters?.scare(x, y, z, radius);
  }

  /**
   * How many townsfolk may be drawn at once. Backs the `setNpcCount` test hook and
   * any perf governor. The director keeps simulating everybody — this caps the
   * instanced batch, not the population, so lowering it cannot desync the sim.
   * A no-op before the world is ready; the director is built during `populate()`.
   */
  setNpcRenderBudget(count: number): void {
    this.npcs?.setRenderBudget(count);
  }

  /**
   * Simulation step: everything whose state advances with time.
   *
   * Split from `updatePresentation` because `--freeze` captures pause the
   * simulation but still render, and a system that only ever ran here would be
   * photographed holding a pose it took before the state jump.
   */
  update(focus: THREE.Vector3, ctx: FrameContext): void {
    const dt = ctx.reducedMotion ? 0 : ctx.delta;
    this.sky.update(focus, dt);
    this.terrain.update(focus, { elapsed: ctx.elapsed, reducedMotion: ctx.reducedMotion });
    // Deterministic function of total elapsed seconds, not a delta: replaying the
    // same elapsed value reproduces the same lens states exactly.
    this.signalElapsed = ctx.elapsed;
    this.roadSigns?.update(ctx.elapsed);
    this.hittables?.update(dt);
    this.particles.update(dt);
  }

  /**
   * Presentation step: everything that must be correct for the CURRENT camera and
   * player position, even on a frozen frame.
   *
   * The canvas inspector calls `setState(...)` and `setPausedForScreenshot(true)`
   * in a single synchronous block, so no simulation frame ever runs between the
   * teleport and the pause. Outline hulls, NPC tiering and interior streaming all
   * key off player/camera position — if they only ran on the simulation path they
   * would be photographed positioned for the pre-jump vantage.
   */
  updatePresentation(ctx: FrameContext): void {
    this.interiors?.update(ctx.playerX, ctx.playerZ);
    this.npcs?.update(ctx);
    this.critters?.update(ctx);
    this.fleet?.update(ctx);
    this.rail?.update(ctx);
    this.skyTraffic?.update(ctx);

    // The world streams ~5k props in over several seconds, so one scan at startup
    // adopts almost nothing. `register` is idempotent and skips meshes it already
    // holds by uuid, so re-scanning is cheap.
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastOutlineRegister > 500) {
      this.lastOutlineRegister = now;
      this.outlines.register(this.group);
    }
    this.outlines.update(ctx);

    if (this.scatterChunks.length > 0) {
      this.lastCameraX = ctx.camera.position.x;
      this.lastCameraZ = ctx.camera.position.z;
      this.cullScatterChunks(this.lastCameraX, this.lastCameraZ);
    }
  }

  /**
   * Mobile draw-distance cull for the baked nature chunks (§E.4).
   *
   * Horizontal distance, and measured to the chunk's NEAREST point rather than
   * its centre: a chunk is 64 m across, so a centre-distance test would blink a
   * prop out while it still stood 45 m nearer than the radius claims. The
   * nearest-point form means `SCATTER_CULL_RADIUS` is a literal promise —
   * nothing ever vanishes closer than that.
   *
   * Vertical distance is excluded on purpose. From Bellflower Hill's crest the
   * camera sits ~11 m up, and folding that into the metric would pull the whole
   * ring in by a metre for no visual reason; the world is 512 m across and 15 m
   * of relief.
   */
  private cullScatterChunks(cameraX: number, cameraZ: number): void {
    let culled = 0;
    for (const mesh of this.scatterChunks) {
      const sphere = mesh.geometry.boundingSphere;
      if (!sphere) continue;
      const dx = sphere.center.x - cameraX;
      const dz = sphere.center.z - cameraZ;
      const nearest = Math.hypot(dx, dz) - sphere.radius;
      const visible = nearest <= SCATTER_CULL_RADIUS;
      mesh.visible = visible;
      if (!visible) culled += 1;
    }
    this.stats.chunksCulled = culled;
  }

  dispose(): void {
    this.disposed = true;
    for (const object of this.populated) {
      object.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry.dispose();
      });
      this.group.remove(object);
    }
    this.populated.length = 0;
    this.pendingColliders.length = 0;
    this.npcs?.dispose();
    this.critters?.dispose();
    this.hittables?.dispose();
    this.particles.dispose();
    this.fleet?.dispose();
    this.rail?.dispose();
    this.skyTraffic?.dispose();
    this.interiors?.dispose();
    this.outlines.dispose();
    this.terrain.dispose();
    this.sky.dispose();
    this.library.dispose();
    // Module-level, so it outlives the instance that filled it: a second world
    // built in the same page would otherwise start with the first one's blocks.
    clearBuildingFootprints();
    this.scene.remove(this.group);
  }

  private async populate(): Promise<void> {
    // Roads first: procedural, no models needed, and they are the largest single
    // visible change to an empty frame.
    const roadMesh = buildRoadMesh(this.roads, this.mobile ? { sampleSpacing: 8 } : {});
    const roadSigns = buildRoadSigns(this.roads, this.mobile ? { density: 0.45 } : {});
    this.roadMesh = roadMesh;
    this.roadSigns = roadSigns;
    // Both groups are already positioned in world space — do not offset them.
    this.adopt(roadMesh.group, roadMesh.colliders);
    this.adopt(roadSigns.group, roadSigns.colliders);

    await Promise.all([
      this.library.load('nature', NATURE_MODELS),
      this.library.load('suburban', SUBURBAN_MODELS),
      this.library.load('commercial', COMMERCIAL_MODELS),
    ]);
    if (this.disposed) return;

    // Each build pass walks the whole map, so yield between them; the loop keeps
    // rendering the terrain instead of dropping a multi-hundred-millisecond frame.

    // City FIRST, ahead of the scatter it used to follow. Nothing flows between
    // the two passes in either direction — the RNG streams are independent and
    // seed-derived, so the swap does not perturb either layout — but `buildCity`
    // is what publishes the building footprints, and every ground layer after it
    // needs them to know not to plant a shrub in the bakery.
    const city = buildCity(this.library, this.physics);
    this.adopt(city.group, city.colliders);
    this.stats.buildings = city.buildings;
    this.stats.cityTriangles = city.triangles;
    this.venues = city.venues;
    // Before `populateInhabitants`, which hands this to the NPC director.
    this.anchors = indexVenueAnchors(city.venues);
    this.placedBuildings = city.placedBuildings;
    this.interiors = city.interiors;
    this.cityDiagnostics = city.diagnostics;

    // The meadow was seeded in the `Terrain` constructor, back when the map had
    // no buildings on it at all. Re-lay it now that it can see them.
    this.terrain.grass?.invalidate();
    await nextFrame();
    if (this.disposed) return;

    const scatter = buildScatter(this.library, this.mobile ? MOBILE_SCATTER_DENSITY : 1);
    this.adopt(scatter.group, scatter.colliders);
    this.stats.props = scatter.props;
    this.stats.propTriangles = scatter.triangles;
    this.stats.chunks = scatter.meshes.length;
    if (this.mobile) {
      // Only the mobile path keeps the list: on desktop nothing culls, and an
      // unused 64-entry array that a reader has to prove is unused is worse than
      // no array.
      this.scatterChunks = scatter.meshes;
      for (const mesh of scatter.meshes) {
        if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      }
      this.cullScatterChunks(this.lastCameraX, this.lastCameraZ);
    }

    // The live (punchable) slice of the scatter. Its colliders were already
    // pushed by buildScatter alongside the baked ones.
    if (scatter.hittables.length > 0) {
      this.hittables = new HittableProps(this.library, scatter.hittables, this.particles);
      this.adopt(this.hittables.group, []);
      // The outline pass can't hull an InstancedMesh per instance — one hull
      // would ink all of them at the first instance's transform.
      markNoOutline(this.hittables.group);
    }
    await nextFrame();
    if (this.disposed) return;

    const farm = buildFarmsteads(this.library);
    this.adopt(farm.group, farm.colliders);
    this.stats.structures = farm.structures;
    this.stats.farmTriangles = farm.triangles;
    await nextFrame();
    if (this.disposed) return;

    this.populateInhabitants();

    // Bake LAST: `addStatic` after `bake()` throws by design, so every generator
    // has to have handed its colliders over before this line.
    addLegacyCircles(this.physics, this.pendingColliders, ColliderFlag.Solid);
    this.physics.bake();
    this.pendingColliders.length = 0;

    this.outlines.register(this.group);
    this.stats.missingModels = this.library.missingIds.length;
    this.stats.ready = true;
  }

  private populateInhabitants(): void {
    // Walk height, not bare terrain: NPCs spend their lives on sidewalk slabs
    // 0.18 above the dirt, and critters cross the odd path.
    const ground = (x: number, z: number): number => this.walkHeightAt(x, z);
    this.npcs = createNpcSystem({
      scene: this.group,
      roads: this.roads,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
      // `anchorNode` falls back to `wanderTarget` when this is absent, which is
      // what the town has done until now: everyone "socialising" at a random
      // point on the pavement instead of at a bench.
      anchors: this.anchors ?? undefined,
      // The authored eight, seated at whichever of their venues this seed built.
      residents: residentNpcSpecs(this.venues),
    });
    this.critters = createCritterSystem({
      scene: this.group,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
    });
    // The fleet reads the SAME live agent array the NPC director simulates, so a
    // pedestrian stepping onto a crosswalk is seen by cars on the same frame.
    const npcs = this.npcs;
    this.fleet = createTrafficSystem({
      scene: this.group,
      roads: this.roads,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
      pedestrians: () => npcs.agents,
    });
    // All three systems draw their OWN inverted-hull outlines as part of their
    // instanced/batched draws (one extra InstancedMesh or BatchedMesh, not one per
    // agent). Letting the world pass ink them again would double the hulls and
    // spend the outline draw-call budget on geometry that is already inked — and
    // it could not do it anyway: `WorldOutlines.createOutline` builds a plain
    // `THREE.Mesh` around a source geometry, which an InstancedMesh or a
    // BatchedMesh (both of which answer `isMesh`) has no single copy of. So they
    // opt out here and self-ink instead. `markNoOutline` walks ancestors, so one
    // call covers every mesh in the subtree.
    markNoOutline(this.npcs.group);
    markNoOutline(this.critters.group);
    markNoOutline(this.fleet.group);

    // The park railway and the sky flight. Both run here (before the physics
    // bake) because the viaduct's piers and stair feet are solid colliders.
    // They mark their own batches no-outline internally — the rail's STATIC
    // viaduct mesh deliberately stays adoptable by the world ink pass.
    this.rail = createRailSystem({
      scene: this.group,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
    });
    for (const collider of this.rail.colliders) this.pendingColliders.push(collider);
    this.stats.colliders += this.rail.colliders.length;
    this.skyTraffic = createSkyTrafficSystem({
      scene: this.group,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
    });
  }

  /**
   * Re-seats the vehicle fleet around the signalised junction nearest (x, z).
   * Backs the `traffic-demo` test state; throws before `ready` so the hook can
   * never silently no-op (CLAUDE.md).
   */
  stageTrafficDemo(x: number, z: number): { x: number; z: number } {
    if (!this.fleet) {
      throw new Error("Test state 'traffic-demo' needs the fleet; await world.ready before setState");
    }
    return this.fleet.stageDemo(x, z);
  }

  /**
   * Parks the train mid-dwell at Berrybell and returns the framing vantage.
   * Backs the `metro-demo` test state; throws before `ready` (CLAUDE.md — no
   * silent no-op hooks).
   */
  stageRailDemo(): { x: number; z: number; look: { x: number; z: number } } {
    if (!this.rail) {
      throw new Error("Test state 'metro-demo' needs the railway; await world.ready before setState");
    }
    return this.rail.stageDemo();
  }

  /**
   * Snaps all three aircraft over the park and returns the framing vantage.
   * Backs the `sky-demo` test state; throws before `ready`.
   */
  stageSkyDemo(): { x: number; z: number; look: { x: number; z: number } } {
    if (!this.skyTraffic) {
      throw new Error("Test state 'sky-demo' needs the sky traffic; await world.ready before setState");
    }
    return this.skyTraffic.stageDemo();
  }

  /**
   * Seats a microbus mid-dwell at the served bus stop nearest (x, z), queue half
   * boarded. Backs the `bus-dwell` test state; throws before `ready` so the
   * hook can never silently no-op (CLAUDE.md).
   */
  stageBusDwell(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number } {
    if (!this.fleet) {
      throw new Error("Test state 'bus-dwell' needs the fleet; await world.ready before setState");
    }
    return this.fleet.stageBusDwell(x, z);
  }

  /**
   * Plants a fare marker at the street kerb nearest (x, z) and rolls the
   * honeypot taxi in toward it. Backs the `taxi-hail` test state; throws before
   * `ready` so the hook can never silently no-op (CLAUDE.md).
   */
  stageTaxiHail(x: number, z: number): { x: number; z: number; dirX: number; dirZ: number } {
    if (!this.fleet) {
      throw new Error("Test state 'taxi-hail' needs the fleet; await world.ready before setState");
    }
    return this.fleet.stageTaxiHail(x, z);
  }

  private adopt(group: THREE.Object3D, colliders: readonly Collider[]): void {
    this.group.add(group);
    this.populated.push(group);
    for (const collider of colliders) this.pendingColliders.push(collider);
    this.stats.colliders += colliders.length;
  }
}

/** Seeds every procedural system in the world; `hooks.seed()` does not re-run them. */
const WORLD_SEED = 1337;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export { WORLD };
