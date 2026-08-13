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
import { createTrafficSystem, type TrafficSystem } from '../systems/TrafficSystem';
import { AssetLibrary } from './AssetLibrary';
import { COMMERCIAL_MODELS, SUBURBAN_MODELS, buildCity, type CityDiagnostics } from './CityDistrict';
import { buildFarmsteads } from './FarmStructures';
import { NATURE_MODELS, buildScatter } from './ScatterField';
import { SkySystem } from './Sky';
import { Terrain } from './Terrain';
import { WorldOutlines, markNoOutline } from './outline';
import { buildRoadMesh, type RoadMeshOutput } from './RoadMesh';
import { buildRoadNetwork, signalStateAt, type RoadNetwork, type SignalState } from './RoadNetwork';
import { buildRoadSigns, type RoadSignsOutput } from './RoadSigns';
import { createTrafficControl, type TrafficControl } from './TrafficControl';
import type { PlacedBuilding, VenueRegistry } from './VenueCatalogue';
import type { InteriorSystem } from './interior/InteriorKit';
import { CITY, WORLD, heightAt } from './worldMap';

type Collider = { x: number; z: number; radius: number };

export type WorldStats = {
  props: number;
  buildings: number;
  structures: number;
  chunks: number;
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
  city: CityDiagnostics | null;
  interiors: InteriorSystem['diagnostics'] | null;
  grass: ReturnType<NonNullable<Terrain['grass']>['getStats']> | null;
  sky: ReturnType<SkySystem['diagnostics']>;
  outlines: ReturnType<WorldOutlines['diagnostics']>;
  npcs: ReturnType<NpcSystem['diagnostics']> | null;
  critters: ReturnType<CritterSystem['diagnostics']> | null;
  vehicles: ReturnType<TrafficSystem['diagnostics']> | null;
};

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
  placedBuildings: readonly PlacedBuilding[] = [];

  private roadMesh: RoadMeshOutput | null = null;
  private roadSigns: RoadSignsOutput | null = null;
  private interiors: InteriorSystem | null = null;
  private cityDiagnostics: CityDiagnostics | null = null;
  private npcs: NpcSystem | null = null;
  private critters: CritterSystem | null = null;
  private traffic: TrafficSystem | null = null;

  private readonly library: AssetLibrary;
  private readonly pendingColliders: Collider[] = [];
  private readonly stats: WorldStats = {
    props: 0,
    buildings: 0,
    structures: 0,
    chunks: 0,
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
    this.physics = createColliderWorld((x, z) => this.heightAt(x, z));
    this.outlines = new WorldOutlines(
      this.mobile ? { camera, enabled: true, range: 22, maxMeshes: 6, triangleBudget: 40000 } : { camera },
    );
    this.group.add(this.outlines.group);

    // Built before the kits are awaited so streets are in the very first frame.
    // Both are procedural and default `ground` to `worldMap.heightAt` — the same
    // sampler the terrain mesh is built from, so the ribbon lands parallel to the
    // ground rather than merely near it.
    this.roads = buildRoadNetwork();
    this.traffic = createTrafficControl(this.roads);
    this.centreNode = this.roads.nodes.findIndex(
      (node) => Math.abs(node.x - CITY.centerX) < 0.5 && Math.abs(node.z - CITY.centerZ) < 0.5,
    );
    this.library = new AssetLibrary(loadingManager);
    this.ready = this.populate();
  }

  /** Authoritative ground height — the same function the terrain mesh is built from. */
  heightAt(x: number, z: number): number {
    return heightAt(x, z);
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
    return {
      roads,
      city: this.cityDiagnostics,
      interiors: this.interiors ? this.interiors.diagnostics : null,
      grass: this.terrain.grass ? this.terrain.grass.getStats() : null,
      sky: this.sky.diagnostics(),
      outlines: this.outlines.diagnostics(),
      npcs: this.npcs ? this.npcs.diagnostics() : null,
      critters: this.critters ? this.critters.diagnostics() : null,
      vehicles: this.traffic ? this.traffic.diagnostics() : null,
    };
  }

  /** Live NPC agents, for interaction passes. Empty until the world is ready. */
  get agents(): readonly unknown[] {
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
    this.traffic?.update(ctx);

    // The world streams ~5k props in over several seconds, so one scan at startup
    // adopts almost nothing. `register` is idempotent and skips meshes it already
    // holds by uuid, so re-scanning is cheap.
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastOutlineRegister > 500) {
      this.lastOutlineRegister = now;
      this.outlines.register(this.group);
    }
    this.outlines.update(ctx);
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
    this.traffic?.dispose();
    this.interiors?.dispose();
    this.outlines.dispose();
    this.terrain.dispose();
    this.sky.dispose();
    this.library.dispose();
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
    const scatter = buildScatter(this.library);
    this.adopt(scatter.group, scatter.colliders);
    this.stats.props = scatter.props;
    this.stats.propTriangles = scatter.triangles;
    this.stats.chunks = scatter.meshes.length;
    await nextFrame();
    if (this.disposed) return;

    const city = buildCity(this.library);
    this.adopt(city.group, city.colliders);
    this.stats.buildings = city.buildings;
    this.stats.cityTriangles = city.triangles;
    this.venues = city.venues;
    this.placedBuildings = city.placedBuildings;
    this.interiors = city.interiors;
    this.cityDiagnostics = city.diagnostics;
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
    const ground = (x: number, z: number): number => this.heightAt(x, z);
    this.npcs = createNpcSystem({
      scene: this.group,
      roads: this.roads,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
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
    this.traffic = createTrafficSystem({
      scene: this.group,
      roads: this.roads,
      ground,
      seed: WORLD_SEED,
      mobile: this.mobile,
      pedestrians: () => npcs.agents,
    });
    // Both systems draw their OWN inverted-hull outlines as part of their instanced
    // batches (one extra InstancedMesh, not one per agent). Letting the world pass
    // ink them again would double the hulls and spend the outline draw-call budget
    // on geometry that is already inked. `markNoOutline` walks ancestors, so one
    // call covers every mesh in the subtree. The traffic BatchedMesh is skipped for
    // a different reason: the outline pass only ingests plain meshes, and its own
    // toon look already reads without ink at toy-car scale.
    markNoOutline(this.npcs.group);
    markNoOutline(this.critters.group);
    markNoOutline(this.traffic.group);
  }

  /**
   * Re-seats the vehicle fleet around the signalised junction nearest (x, z).
   * Backs the `traffic-demo` test state; throws before `ready` so the hook can
   * never silently no-op (CLAUDE.md).
   */
  stageTrafficDemo(x: number, z: number): { x: number; z: number } {
    if (!this.traffic) {
      throw new Error("Test state 'traffic-demo' needs the fleet; await world.ready before setState");
    }
    return this.traffic.stageDemo(x, z);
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
