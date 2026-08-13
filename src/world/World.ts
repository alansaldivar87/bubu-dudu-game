import * as THREE from 'three';
import { AssetLibrary } from './AssetLibrary';
import { COMMERCIAL_MODELS, SUBURBAN_MODELS, buildCity } from './CityDistrict';
import { buildFarmsteads } from './FarmStructures';
import { NATURE_MODELS, buildScatter } from './ScatterField';
import { SkySystem } from './Sky';
import { Terrain } from './Terrain';
import { WORLD, heightAt } from './worldMap';

type Collider = { x: number; z: number; radius: number };

/** Spatial-hash cell size for prop collision, in world units. */
const COLLIDER_CELL = 16;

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

/**
 * Owns everything that is not a character: ground, sky, vegetation, the city
 * and the farm belt.
 *
 * The terrain and sky are built synchronously so the very first frame already
 * shows a lit landscape; the 120-odd Kenney models stream in behind that and
 * populate the world when they land. Nothing here knows about gameplay — the
 * game asks it for ground height and for collision resolution, nothing else.
 */
export class World {
  readonly group = new THREE.Group();
  readonly terrain: Terrain;
  readonly sky: SkySystem;
  /** Resolves once every prop has been placed; awaited by tests and captures. */
  readonly ready: Promise<void>;

  private readonly library: AssetLibrary;
  private readonly colliderCells = new Map<number, Collider[]>();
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

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    loadingManager?: THREE.LoadingManager,
  ) {
    this.group.name = 'world';
    this.terrain = new Terrain(renderer, loadingManager);
    this.group.add(this.terrain.mesh);
    scene.add(this.group);

    this.sky = new SkySystem(scene, renderer, loadingManager);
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

  /** Keeps the sun's shadow frustum on the player. */
  update(focus: THREE.Vector3): void {
    this.sky.update(focus);
  }

  /**
   * Pushes `position` out of any solid prop it has entered.
   *
   * Trees, rock outcrops, farm structures and buildings are stored as upright
   * cylinders in a spatial hash, so this stays O(nearby) no matter how many
   * thousands of props the world holds.
   */
  resolveCollisions(position: THREE.Vector3, radius: number): void {
    const minColumn = Math.floor((position.x - radius - COLLIDER_CELL) / COLLIDER_CELL);
    const maxColumn = Math.floor((position.x + radius + COLLIDER_CELL) / COLLIDER_CELL);
    const minRow = Math.floor((position.z - radius - COLLIDER_CELL) / COLLIDER_CELL);
    const maxRow = Math.floor((position.z + radius + COLLIDER_CELL) / COLLIDER_CELL);

    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const cell = this.colliderCells.get(cellKey(column, row));
        if (!cell) continue;
        for (const collider of cell) {
          const dx = position.x - collider.x;
          const dz = position.z - collider.z;
          const minimum = collider.radius + radius;
          const distanceSq = dx * dx + dz * dz;
          if (distanceSq >= minimum * minimum) continue;

          const distance = Math.sqrt(distanceSq);
          if (distance < 1e-4) {
            // Dead centre: pick a stable direction rather than dividing by zero.
            position.x += minimum;
            continue;
          }
          const push = (minimum - distance) / distance;
          position.x += dx * push;
          position.z += dz * push;
        }
      }
    }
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
    this.colliderCells.clear();
    this.terrain.dispose();
    this.sky.dispose();
    this.library.dispose();
    this.scene.remove(this.group);
  }

  private async populate(): Promise<void> {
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
    await nextFrame();
    if (this.disposed) return;

    const farm = buildFarmsteads(this.library);
    this.adopt(farm.group, farm.colliders);
    this.stats.structures = farm.structures;
    this.stats.farmTriangles = farm.triangles;

    this.stats.missingModels = this.library.missingIds.length;
    this.stats.ready = true;
  }

  private adopt(group: THREE.Object3D, colliders: readonly Collider[]): void {
    this.group.add(group);
    this.populated.push(group);
    for (const collider of colliders) {
      const column = Math.floor(collider.x / COLLIDER_CELL);
      const row = Math.floor(collider.z / COLLIDER_CELL);
      const key = cellKey(column, row);
      const cell = this.colliderCells.get(key);
      if (cell) cell.push(collider);
      else this.colliderCells.set(key, [collider]);
    }
    this.stats.colliders += colliders.length;
  }
}

function cellKey(column: number, row: number): number {
  // Offset into positive space so the pair packs into one integer key.
  return (row + 4096) * 8192 + (column + 4096);
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export { WORLD };
