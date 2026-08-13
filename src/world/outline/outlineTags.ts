import type * as THREE from 'three';

/**
 * THE CONVENTION
 * ==============
 *
 * Any system that wants the cartoon ink line asks for it with one line:
 *
 * ```ts
 * import { markOutlined } from '../world/outline';
 * markOutlined(mesh);                       // opt this mesh in
 * markOutlined(group);                      // opt a whole subtree in
 * markOutlined(mesh, { color: 0x3a2a24 });  // ...with a custom ink
 * markNoOutline(roadRibbon);                // opt out, always wins
 * ```
 *
 * `WorldOutlines.register(root)` walks the subtree once and resolves each mesh
 * with the first rule that matches, nearest ancestor first:
 *
 * | Rule | Result |
 * |---|---|
 * | `userData.outline === false` on the mesh or any ancestor | never outlined |
 * | `userData.outline === true` or an options object | outlined |
 * | otherwise, `defaultPolicy` | see below |
 *
 * `defaultPolicy: 'auto'` (the shipped default) exists so the world that is
 * already built gets ink without every other agent editing their file today. It
 * outlines a mesh only when **all** of these hold:
 *
 * - the mesh has a `name` (world batches are named; character rigs, pickups and
 *   the sky dome are anonymous and already have their own line language),
 * - the name does not match `EXCLUDED_NAME`, which encodes the ART_BIBLE 4.4
 *   exclusion list — terrain, roads, sidewalks, curbs, paint, grass, water, sky.
 *   Outlining the ground makes a colouring book, not a world,
 * - the material is opaque,
 * - the geometry's bounding radius is under `maxSourceRadius`, so a
 *   world-spanning merge (terrain, skyline) can never be redrawn as one hull.
 *
 * `defaultPolicy: 'opt-in'` turns the heuristic off entirely and is what to
 * switch to once every builder tags its own output.
 */

export const OUTLINE_USERDATA_KEY = 'outline';

export type OutlineTagOptions = {
  /** Override the espresso ink for this object (rarely needed). */
  readonly color?: THREE.ColorRepresentation;
  /** Override the line weight in CSS px for this object. */
  readonly widthPx?: number;
};

export type OutlineTag = boolean | OutlineTagOptions;

/** Opt an object (and everything under it) into the world outline pass. */
export function markOutlined<T extends THREE.Object3D>(object: T, options?: OutlineTagOptions): T {
  object.userData[OUTLINE_USERDATA_KEY] = options ?? true;
  return object;
}

/** Opt an object (and everything under it) out. Always beats a heuristic. */
export function markNoOutline<T extends THREE.Object3D>(object: T): T {
  object.userData[OUTLINE_USERDATA_KEY] = false;
  return object;
}

/**
 * Names that must never carry ink (ART_BIBLE 4.4): the ground plane and the
 * ribbons painted onto it. Matched case-insensitively against the mesh name, so
 * `city-suburban-2-3` passes and `road-asphalt` does not. `skyline` is here
 * because it is one 200-unit merge of distant blocks: an outline on it is both
 * invisible and the single most expensive hull in the scene.
 *
 * **`road` is deliberately NOT a token here.** It used to be, and it was the
 * single biggest hole in the pass: `RoadNetwork` names every one of its merges
 * `road-*`, so the bare token swallowed `road-furniture-0` (22.9k triangles of
 * lamp posts, benches, hydrants and signs — the props closest to the camera on
 * every street) and `road-signal-lamps` (8.1k of signal heads) along with the
 * surfaces it was aimed at. The surfaces are all caught by their own material
 * tokens instead: `road-asphalt` by `asphalt`, `road-paint` by `paint`,
 * `road-curb` by `curb`, `road-sidewalk` by `sidewalk`. A new road SURFACE must
 * therefore be named after its material, and anything standing ON the road gets
 * ink for free.
 */
export const EXCLUDED_NAME =
  /terrain|ground|heightfield|street-surface|asphalt|sidewalk|pavement|curb|kerb|gutter|paint|marking|crosswalk|grass|blade|turf|sky|cloud|water|pond|river|fog|shadow|outline|helper|debug|hud|skyline/i;

/**
 * Resolves the explicit tag for an object, walking up to the scene root so a
 * group-level tag covers its children.
 */
export function resolveOutlineTag(object: THREE.Object3D): OutlineTag | undefined {
  let current: THREE.Object3D | null = object;
  while (current) {
    const tag = current.userData?.[OUTLINE_USERDATA_KEY] as OutlineTag | undefined;
    if (tag !== undefined) return tag;
    current = current.parent;
  }
  return undefined;
}
