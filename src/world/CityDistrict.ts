import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';
import { AssetLibrary, GeometryBatch, KitId, ModelAsset } from './AssetLibrary';
import { CITY, CITY_STREETS, WORLD, heightAt, roadDistanceAt } from './worldMap';

const LETTERS = 'abcdefghijklmnopqrstu'.split('');

export const SUBURBAN_MODELS: readonly string[] = [
  ...LETTERS.map((letter) => `building-type-${letter}`),
  'planter',
  'tree-large',
  'tree-small',
  'fence',
  'fence-low',
  'driveway-long',
  'path-stones-long',
];

const COMMERCIAL_MIDRISE = 'abcdefghijklmn'.split('').map((letter) => `building-${letter}`);
const COMMERCIAL_TOWERS = 'abcde'.split('').map((letter) => `building-skyscraper-${letter}`);
const COMMERCIAL_LOW_DETAIL = [
  ...'abcdefghijklmn'.split('').map((letter) => `low-detail-building-${letter}`),
  'low-detail-building-wide-a',
  'low-detail-building-wide-b',
];

export const COMMERCIAL_MODELS: readonly string[] = [
  ...COMMERCIAL_MIDRISE,
  ...COMMERCIAL_TOWERS,
  ...COMMERCIAL_LOW_DETAIL,
  'detail-parasol-a',
  'detail-parasol-b',
];

/** Kenney city kits are authored ~1 unit per storey; scale up to the chibi rigs. */
const BLOCK_SCALE = 3.6;
const TOWER_SCALE = 5.2;
const SKYLINE_SCALE = 7.5;

/** Street half-width plus pavement: the setback from a street centre-line. */
const SETBACK = CITY.streetHalfWidth + CITY.sidewalkWidth;
/** Cells per block axis; a block is `CITY.blockSize` minus two setbacks. */
const CELLS_PER_BLOCK = 2;
/** Everything inside this radius of the centre is downtown, outside is suburb. */
const DOWNTOWN_RADIUS = 62;

export type CityCollider = { x: number; z: number; radius: number };

export type CityOutput = {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  colliders: CityCollider[];
  triangles: number;
  buildings: number;
};

type BlockBatches = { suburban: GeometryBatch; commercial: GeometryBatch };

/**
 * The city: a street-grid district of Kenney city-kit buildings.
 *
 * One merged mesh per kit per block (24 blocks -> at most 48 meshes) rather than
 * one mesh for the whole district, so frustum culling can discard the blocks
 * behind the camera. Buildings are pushed to their block's outer cells and
 * turned to face the nearest street, which is what makes a grid read as a city
 * rather than as scattered boxes.
 */
export function buildCity(library: AssetLibrary): CityOutput {
  const random = createSeededRandom(WORLD.seed + 3301);
  const group = new THREE.Group();
  group.name = 'city-district';
  const meshes: THREE.Mesh[] = [];
  const colliders: CityCollider[] = [];

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  const scaleVector = new THREE.Vector3();
  let triangles = 0;
  let buildings = 0;

  const place = (
    batches: BlockBatches,
    kit: Exclude<KitId, 'nature'>,
    asset: ModelAsset,
    x: number,
    z: number,
    scale: number,
    yaw: number,
  ): void => {
    euler.set(0, yaw, 0);
    quaternion.setFromEuler(euler);
    // Sink a touch: the city terrain is flattened but not perfectly level.
    position.set(x, heightAt(x, z) - 0.12, z);
    scaleVector.setScalar(scale);
    matrix.compose(position, quaternion, scaleVector);
    // Kit models are modelled around their own footprint centre; re-centre on XZ
    // anyway so a mis-authored piece cannot drift into the street.
    matrix.multiply(
      new THREE.Matrix4().makeTranslation(
        -(asset.min.x + asset.size.x / 2),
        0,
        -(asset.min.z + asset.size.z / 2),
      ),
    );
    batches[kit].add(asset, matrix);
  };

  const { x: streetsX, z: streetsZ } = CITY_STREETS;

  for (let bz = 0; bz < streetsZ.length - 1; bz += 1) {
    for (let bx = 0; bx < streetsX.length - 1; bx += 1) {
      const batches: BlockBatches = {
        suburban: new GeometryBatch('uv'),
        commercial: new GeometryBatch('uv'),
      };

      const x0 = streetsX[bx] + SETBACK;
      const x1 = streetsX[bx + 1] - SETBACK;
      const z0 = streetsZ[bz] + SETBACK;
      const z1 = streetsZ[bz + 1] - SETBACK;
      const blockCenterX = (x0 + x1) / 2;
      const blockCenterZ = (z0 + z1) / 2;
      const cellX = (x1 - x0) / CELLS_PER_BLOCK;
      const cellZ = (z1 - z0) / CELLS_PER_BLOCK;
      if (cellX < 3 || cellZ < 3) continue;

      const distanceToCentre = Math.hypot(
        blockCenterX - CITY.centerX,
        blockCenterZ - CITY.centerZ,
      );
      const downtown = distanceToCentre < DOWNTOWN_RADIUS;
      const kit: Exclude<KitId, 'nature'> = downtown ? 'commercial' : 'suburban';

      for (let cz = 0; cz < CELLS_PER_BLOCK; cz += 1) {
        for (let cx = 0; cx < CELLS_PER_BLOCK; cx += 1) {
          const centreX = x0 + (cx + 0.5) * cellX;
          const centreZ = z0 + (cz + 0.5) * cellZ;
          const skip = random();
          const modelRoll = random();
          const towerRoll = random();
          const jitterX = (random() - 0.5) * cellX * 0.1;
          const jitterZ = (random() - 0.5) * cellZ * 0.1;
          // Gaps read as yards and parking lots; a solid grid looks synthetic.
          if (skip < (downtown ? 0.14 : 0.26)) continue;

          let modelId: string;
          let scale: number;
          if (downtown && towerRoll < 0.3 - distanceToCentre * 0.003) {
            modelId = COMMERCIAL_TOWERS[Math.floor(modelRoll * COMMERCIAL_TOWERS.length)];
            scale = TOWER_SCALE;
          } else if (downtown) {
            modelId = COMMERCIAL_MIDRISE[Math.floor(modelRoll * COMMERCIAL_MIDRISE.length)];
            scale = BLOCK_SCALE;
          } else {
            modelId = `building-type-${LETTERS[Math.floor(modelRoll * LETTERS.length)]}`;
            scale = BLOCK_SCALE;
          }

          const asset = library.get(kit, modelId);
          if (!asset) continue;

          // Shrink to fit the cell rather than letting a wide model overhang.
          const footprint = Math.max(asset.size.x, asset.size.z) * scale;
          const allowance = Math.min(cellX, cellZ) * 0.94;
          if (footprint > allowance) scale *= allowance / footprint;

          // Face the nearest street: outward from the block centre on the axis
          // the cell is furthest along.
          const outX = centreX - blockCenterX;
          const outZ = centreZ - blockCenterZ;
          const yaw =
            Math.abs(outX) > Math.abs(outZ)
              ? Math.atan2(-Math.sign(outX), 0)
              : Math.atan2(0, -Math.sign(outZ));

          const px = centreX + jitterX;
          const pz = centreZ + jitterZ;
          place(batches, kit, asset, px, pz, scale, yaw);
          buildings += 1;
          colliders.push({
            x: px,
            z: pz,
            radius: (Math.max(asset.size.x, asset.size.z) * scale) / 2,
          });
        }
      }

      addStreetFurniture(library, batches, random, x0, x1, z0, z1);

      for (const [name, batch] of Object.entries(batches) as [
        Exclude<KitId, 'nature'>,
        GeometryBatch,
      ][]) {
        const geometry = batch.build();
        if (!geometry) continue;
        const mesh = new THREE.Mesh(geometry, library.material(name));
        mesh.name = `city-${name}-${bx}-${bz}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        group.add(mesh);
        meshes.push(mesh);
        triangles += batch.triangles;
      }
    }
  }

  const skyline = buildSkyline(library, random);
  if (skyline) {
    group.add(skyline.mesh);
    meshes.push(skyline.mesh);
    triangles += skyline.triangles;
    buildings += skyline.buildings;
    colliders.push(...skyline.colliders);
  }

  return { group, meshes, colliders, triangles, buildings };
}

/** Pavement dressing: planters and street trees along the block edges. */
function addStreetFurniture(
  library: AssetLibrary,
  batches: BlockBatches,
  random: () => number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
): void {
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scaleVector = new THREE.Vector3();
  const position = new THREE.Vector3();
  const models = ['tree-large', 'tree-small', 'planter'];
  const edges: readonly [number, number, number, number][] = [
    [x0, z0 - 2.4, x1, z0 - 2.4],
    [x0, z1 + 2.4, x1, z1 + 2.4],
    [x0 - 2.4, z0, x0 - 2.4, z1],
    [x1 + 2.4, z0, x1 + 2.4, z1],
  ];

  for (const [ax, az, bx, bz] of edges) {
    const length = Math.hypot(bx - ax, bz - az);
    const count = Math.max(1, Math.round(length / 7));
    for (let i = 0; i < count; i += 1) {
      const t = (i + 0.5) / count;
      const px = ax + (bx - ax) * t;
      const pz = az + (bz - az) * t;
      const roll = random();
      const modelRoll = random();
      const yawRoll = random();
      if (roll > 0.45) continue;

      const asset = library.get('suburban', models[Math.floor(modelRoll * models.length)]);
      if (!asset) continue;
      const scale = asset.id === 'planter' ? 3.4 : 5.6;
      quaternion.setFromEuler(new THREE.Euler(0, yawRoll * Math.PI * 2, 0));
      position.set(px, heightAt(px, pz) - 0.06, pz);
      scaleVector.setScalar(scale);
      matrix.compose(position, quaternion, scaleVector);
      batches.suburban.add(asset, matrix);
    }
  }
}

/**
 * A ring of low-detail blocks filling the district margin outside the street
 * lattice, so the city has a silhouette when seen from the meadow instead of
 * ending in a hard edge. These are the kit's 40-90 triangle background pieces.
 */
function buildSkyline(
  library: AssetLibrary,
  random: () => number,
): { mesh: THREE.Mesh; triangles: number; buildings: number; colliders: CityCollider[] } | null {
  const batch = new GeometryBatch('uv');
  const colliders: CityCollider[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scaleVector = new THREE.Vector3();
  let buildings = 0;

  const latticeMinX = CITY_STREETS.x[0];
  const latticeMaxX = CITY_STREETS.x[CITY_STREETS.x.length - 1];
  const latticeMinZ = CITY_STREETS.z[0];
  const latticeMaxZ = CITY_STREETS.z[CITY_STREETS.z.length - 1];
  const step = 9;

  for (let z = CITY.centerZ - CITY.halfZ; z <= CITY.centerZ + CITY.halfZ; z += step) {
    for (let x = CITY.centerX - CITY.halfX; x <= CITY.centerX + CITY.halfX; x += step) {
      const roll = random();
      const modelRoll = random();
      const scaleRoll = random();
      const yawRoll = random();
      const jitterX = (random() - 0.5) * 3;
      const jitterZ = (random() - 0.5) * 3;

      const inLattice =
        x > latticeMinX - 4 && x < latticeMaxX + 4 && z > latticeMinZ - 4 && z < latticeMaxZ + 4;
      if (inLattice || roll > 0.5) continue;

      const px = x + jitterX;
      const pz = z + jitterZ;
      if (roadDistanceAt(px, pz) < 10) continue;

      const asset = library.get(
        'commercial',
        COMMERCIAL_LOW_DETAIL[Math.floor(modelRoll * COMMERCIAL_LOW_DETAIL.length)],
      );
      if (!asset) continue;

      const scale = SKYLINE_SCALE * (0.6 + scaleRoll * 0.7);
      quaternion.setFromEuler(new THREE.Euler(0, Math.round(yawRoll * 4) * (Math.PI / 2), 0));
      position.set(px, heightAt(px, pz) - 0.12, pz);
      scaleVector.setScalar(scale);
      matrix.compose(position, quaternion, scaleVector);
      matrix.multiply(
        new THREE.Matrix4().makeTranslation(
          -(asset.min.x + asset.size.x / 2),
          0,
          -(asset.min.z + asset.size.z / 2),
        ),
      );
      batch.add(asset, matrix);
      buildings += 1;
      colliders.push({ x: px, z: pz, radius: (Math.max(asset.size.x, asset.size.z) * scale) / 2 });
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
