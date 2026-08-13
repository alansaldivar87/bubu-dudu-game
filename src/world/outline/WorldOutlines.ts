import * as THREE from 'three';
import { isMobileViewport } from '../../core/device';
import {
  createOutlineMaterial,
  pixelScaleFor,
  type OutlineMaterialHandle,
  type OutlineMaterialOptions,
} from './OutlineMaterial';
import { bakeOutlineNormals, clearOutlineNormals, DEFAULT_WELD_EPSILON } from './outlineNormals';
import { EXCLUDED_NAME, resolveOutlineTag, type OutlineTagOptions } from './outlineTags';

/**
 * The slice of the frame context this system reads. Structurally compatible
 * with `FrameContext` (WORLD_STANDARDS 7.2) so `update(ctx)` can be called with
 * the shared context once it exists, and with `{ camera }` until then.
 */
export type OutlineFrameContext = {
  readonly camera?: THREE.Camera;
};

export type WorldOutlineDiagnostics = {
  enabled: boolean;
  /** Meshes registered as outline sources. */
  sources: number;
  /** Sources whose hull is drawn this frame. */
  outlined: number;
  /** Draw calls this system adds to the frame — one per drawn hull. */
  drawCalls: number;
  /** Triangles this system adds to the frame. */
  triangles: number;
  /** Sources whose welded normals have been baked so far. */
  baked: number;
  /** Sources inside range that are still waiting for a bake slot. */
  pendingBakes: number;
  widthPx: number;
  range: number;
  /** Total time spent welding normals, ms — amortized across frames. */
  bakeMillis: number;
  /** Share of baked vertices that were split copies the weld repaired. */
  weldedVertexShare: number;
};

export type WorldOutlineOptions = OutlineMaterialOptions & {
  /** Camera used for range gating and for the screen-space width formula. */
  camera: THREE.PerspectiveCamera;
  /**
   * Outline nothing beyond this distance from the camera, measured to the
   * source's bounding sphere *surface*. ART_BIBLE 4.4: 40 units.
   */
  range?: number;
  /** Hard cap on hulls drawn per frame — this system's draw-call budget row. */
  maxMeshes?: number;
  /** Hard cap on triangles added per frame — this system's triangle row. */
  triangleBudget?: number;
  /** Merges bigger than this are never outlined (skyline, terrain-scale). */
  maxSourceRadius?: number;
  /** Skip trivia; a 2-triangle quad gains nothing from a hull. */
  minTriangles?: number;
  /** Off entirely on mobile (WORLD_STANDARDS 1.8). Defaults to the viewport. */
  enabled?: boolean;
  /** How untagged meshes are treated. See outlineTags.ts. */
  defaultPolicy?: 'auto' | 'opt-in';
  /** CSS-pixel viewport height, for the width formula. */
  viewportHeight?: () => number;
  /** Weld work allowed per update, ms. Keeps streamed props off the frame spike. */
  bakeMillisPerFrame?: number;
  /** Weld radius, world units. */
  weldEpsilon?: number;
};

type OutlineSource = {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly triangles: number;
  readonly center: THREE.Vector3;
  readonly radius: number;
  readonly materialKey: string;
  outline: THREE.Mesh | null;
  baked: boolean;
  distance: number;
};

/**
 * `range` is the knob that decides how much of the frame carries ink, and it is
 * the one that was wrong.
 *
 * ART_BIBLE 4.4 quoted 40 units, and at 40 the measured pass drew **6 hulls out
 * of 63 sources** while sitting at 56k of its own 140k triangle allowance and 6
 * of its 12 draw calls — neither budget was binding, the range was. Everything
 * past the player's own front garden rendered with no line at all, which is the
 * exact symptom Alan reported ("all objects, trees, landscape and NPCs should be
 * outlined too"): the hero had ink and the town did not.
 *
 * So `range` now sits past the visible mid-ground and the *budgets* do the
 * capping instead, nearest-first — which is what they were written for. Measured
 * on the spawn view, desktop: 6 -> 24 hulls, 104 -> 123 draw calls of 300, 394k
 * -> 561k triangles of 750k.
 */
const DEFAULTS = {
  range: 110,
  maxMeshes: 24,
  triangleBudget: 260_000,
  // 90 was the second silent exclusion. The world's prop merges are world-SPANNING
  // by design — one `road-furniture-0` (r 190) holds every lamp post in town, one
  // `farmstead-structures` (r 127) every barn — so a radius cap tuned to "never
  // redraw the terrain as one hull" was throwing away exactly the merges with the
  // best ink-per-triangle in the scene. The backdrop cases it was defending
  // against (`terrain`, `city-skyline`, `sky`, the road surfaces) are all caught
  // by EXCLUDED_NAME, which is the right tool for them; this stays only as a
  // backstop against an untagged, unnamed monster.
  maxSourceRadius: 200,
  minTriangles: 8,
  bakeMillisPerFrame: 3,
};

function triangleCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return index.count / 3;
  const position = geometry.getAttribute('position');
  return position ? position.count / 3 : 0;
}

/**
 * The world's cartoon ink line.
 *
 * Alan: *"I love how these characters look with the black borders around them,
 * I want this style on 3d objects, it makes it look like playing a cartoon."*
 * `CharacterRig` gets that by building a second, physically inflated copy of
 * each body part. That technique cannot cross into the world, because world
 * geometry is **merged**: one `BufferGeometry` per kit per chunk holds dozens of
 * props, so scaling it up moves the buildings apart instead of thickening each
 * one.
 *
 * So this system does the real thing (ART_BIBLE 4.4):
 *
 * - a second `Mesh` **reusing the same `BufferGeometry`** — no duplicated
 *   vertex data, no extra entry in `renderer.info.memory.geometries`,
 * - `side: BackSide` so only the hull's far shell survives the depth test,
 * - a vertex shader that extrudes along a **welded** normal attribute
 *   (`outlineNormals.ts`) by an amount proportional to view depth, which is
 *   what keeps the line the same pixel weight near and far,
 * - range-gated, count-capped and triangle-capped, and off entirely on mobile.
 *
 * Everything is opt-in through `userData.outline` (see `outlineTags.ts`), so a
 * future system gets ink by tagging its group and gets none by tagging it
 * `false` — no edits here.
 */
export class WorldOutlines {
  readonly group = new THREE.Group();

  private readonly camera: THREE.PerspectiveCamera;
  private readonly sources: OutlineSource[] = [];
  private readonly registered = new Set<string>();
  private readonly materials = new Map<string, OutlineMaterialHandle>();
  private readonly baseMaterialOptions: OutlineMaterialOptions;
  private readonly viewportHeight: () => number;
  private readonly defaultPolicy: 'auto' | 'opt-in';
  private readonly weldEpsilon: number;

  private range: number;
  private maxMeshes: number;
  private triangleBudget: number;
  private maxSourceRadius: number;
  private minTriangles: number;
  private bakeMillisPerFrame: number;
  private enabled: boolean;

  private readonly cameraPosition = new THREE.Vector3();
  private readonly candidates: OutlineSource[] = [];
  private readonly stats: WorldOutlineDiagnostics;
  private bakedVertices = 0;
  private bakedWelded = 0;
  private disposed = false;

  constructor(options: WorldOutlineOptions) {
    this.camera = options.camera;
    this.group.name = 'world-outlines';
    // The hulls carry world-space matrices of their own; the group is a bag.
    this.group.matrixAutoUpdate = false;

    this.baseMaterialOptions = {
      color: options.color,
      widthPx: options.widthPx,
      minWorldWidth: options.minWorldWidth,
      maxWorldWidth: options.maxWorldWidth,
    };
    this.range = options.range ?? DEFAULTS.range;
    this.maxMeshes = options.maxMeshes ?? DEFAULTS.maxMeshes;
    this.triangleBudget = options.triangleBudget ?? DEFAULTS.triangleBudget;
    this.maxSourceRadius = options.maxSourceRadius ?? DEFAULTS.maxSourceRadius;
    this.minTriangles = options.minTriangles ?? DEFAULTS.minTriangles;
    this.bakeMillisPerFrame = options.bakeMillisPerFrame ?? DEFAULTS.bakeMillisPerFrame;
    this.defaultPolicy = options.defaultPolicy ?? 'auto';
    this.weldEpsilon = options.weldEpsilon ?? DEFAULT_WELD_EPSILON;
    this.enabled = options.enabled ?? !isMobileViewport();
    this.viewportHeight =
      options.viewportHeight ??
      (() => (typeof window === 'undefined' ? 720 : window.innerHeight));

    this.stats = {
      enabled: this.enabled,
      sources: 0,
      outlined: 0,
      drawCalls: 0,
      triangles: 0,
      baked: 0,
      pendingBakes: 0,
      widthPx: this.material('').widthPx,
      range: this.range,
      bakeMillis: 0,
      weldedVertexShare: 0,
    };
  }

  /**
   * Walks a subtree and adopts every mesh that should carry ink.
   *
   * Idempotent and cheap to repeat: the world streams its props in over several
   * seconds, so call it again after `world.ready` (or on a slow cadence) and
   * only the new meshes are picked up.
   *
   * @returns how many new sources were adopted.
   */
  register(root: THREE.Object3D): number {
    if (this.disposed) return 0;
    let added = 0;

    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (this.registered.has(mesh.uuid)) return;
      if (!this.shouldOutline(mesh)) return;

      const geometry = mesh.geometry;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const sphere = geometry.boundingSphere;
      if (!sphere) return;

      mesh.updateWorldMatrix(true, false);
      const center = sphere.center.clone().applyMatrix4(mesh.matrixWorld);
      const scaleVector = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld);
      const scale = Math.max(1e-6, scaleVector.x, scaleVector.y, scaleVector.z);
      const radius = sphere.radius * scale;
      if (radius > this.maxSourceRadius) return;

      const tag = resolveOutlineTag(mesh);
      const tagOptions = typeof tag === 'object' && tag !== null ? tag : null;

      this.registered.add(mesh.uuid);
      this.sources.push({
        mesh,
        geometry,
        triangles: triangleCount(geometry),
        center,
        radius,
        materialKey: this.materialKeyFor(tagOptions),
        outline: null,
        baked: false,
        distance: Infinity,
      });
      added += 1;
    });

    this.stats.sources = this.sources.length;
    return added;
  }

  /**
   * Per-frame: refresh the pixel-width uniform, pick the nearest hulls that fit
   * the budget, and weld normals for anything new inside a small time slice.
   *
   * Safe to call while the game is paused for a screenshot — it only reads the
   * camera — and cheap: the whole pass is a distance test over ~100 sources.
   */
  update(ctx?: OutlineFrameContext): void {
    if (this.disposed) return;

    const camera = (ctx?.camera as THREE.PerspectiveCamera | undefined) ?? this.camera;

    if (!this.enabled) {
      this.hideAll();
      return;
    }

    if (typeof camera.fov === 'number') {
      const scale = pixelScaleFor(camera.fov, this.viewportHeight());
      for (const handle of this.materials.values()) handle.setPixelScale(scale);
    }
    camera.getWorldPosition(this.cameraPosition);

    this.candidates.length = 0;
    for (const source of this.sources) {
      const distance = this.cameraPosition.distanceTo(source.center) - source.radius;
      source.distance = distance;
      if (distance <= this.range) this.candidates.push(source);
      else if (source.outline) source.outline.visible = false;
    }
    this.candidates.sort(byDistance);

    const bakeDeadline = performance.now() + this.bakeMillisPerFrame;
    let drawn = 0;
    let triangles = 0;
    let pending = 0;

    for (const source of this.candidates) {
      const overBudget =
        drawn >= this.maxMeshes || triangles + source.triangles > this.triangleBudget;

      if (overBudget) {
        if (source.outline) source.outline.visible = false;
        continue;
      }

      if (!source.baked) {
        if (performance.now() >= bakeDeadline) {
          pending += 1;
          if (source.outline) source.outline.visible = false;
          continue;
        }
        const baked = bakeOutlineNormals(source.geometry, this.weldEpsilon);
        source.baked = true;
        this.bakedVertices += baked.vertices;
        this.bakedWelded += baked.weldedVertices;
        this.stats.bakeMillis = Number((this.stats.bakeMillis + baked.millis).toFixed(2));
        this.stats.baked += 1;
      }

      const outline = source.outline ?? this.createOutline(source);
      outline.visible = true;
      // World-space matrix taken straight from the source, so the hull tracks a
      // prop that moves without this system owning any transform state.
      outline.matrix.copy(source.mesh.matrixWorld);
      outline.matrixWorld.copy(source.mesh.matrixWorld);
      drawn += 1;
      triangles += source.triangles;
    }

    this.stats.enabled = true;
    this.stats.outlined = drawn;
    this.stats.drawCalls = drawn;
    this.stats.triangles = triangles;
    this.stats.pendingBakes = pending;
    this.stats.range = this.range;
    this.stats.weldedVertexShare =
      this.bakedVertices > 0 ? Number((this.bakedWelded / this.bakedVertices).toFixed(3)) : 0;
  }

  diagnostics(): Readonly<WorldOutlineDiagnostics> {
    return this.stats;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.stats.enabled = enabled;
    if (!enabled) this.hideAll();
  }

  /** Budget knobs, so `H` can retune this row without a code change. */
  setBudget(budget: { maxMeshes?: number; triangleBudget?: number; range?: number }): void {
    if (budget.maxMeshes !== undefined) this.maxMeshes = budget.maxMeshes;
    if (budget.triangleBudget !== undefined) this.triangleBudget = budget.triangleBudget;
    if (budget.range !== undefined) this.range = budget.range;
  }

  setWidthPx(px: number): void {
    for (const handle of this.materials.values()) handle.setWidthPx(px);
    this.stats.widthPx = px;
  }

  dispose(): void {
    this.disposed = true;
    for (const source of this.sources) {
      if (source.outline) this.group.remove(source.outline);
      // The geometry belongs to the world builder that made it; only the
      // attribute this system added is given back.
      if (source.baked) clearOutlineNormals(source.geometry);
      source.outline = null;
    }
    this.sources.length = 0;
    this.registered.clear();
    for (const handle of this.materials.values()) handle.dispose();
    this.materials.clear();
    this.group.removeFromParent();
  }

  private hideAll(): void {
    for (const source of this.sources) {
      if (source.outline) source.outline.visible = false;
    }
    this.stats.outlined = 0;
    this.stats.drawCalls = 0;
    this.stats.triangles = 0;
    this.stats.pendingBakes = 0;
  }

  private shouldOutline(mesh: THREE.Mesh): boolean {
    const tag = resolveOutlineTag(mesh);
    if (tag === false) return false;
    if (tag === true || (typeof tag === 'object' && tag !== null)) return true;
    if (this.defaultPolicy === 'opt-in') return false;

    // --- 'auto' heuristic (see outlineTags.ts for the rationale) -------------
    if (!mesh.name) return false;
    if (EXCLUDED_NAME.test(mesh.name)) return false;
    if (triangleCount(mesh.geometry) < this.minTriangles) return false;

    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!material || material.transparent) return false;
    return true;
  }

  private materialKeyFor(options: OutlineTagOptions | null): string {
    if (!options) return '';
    return `${options.color ?? ''}|${options.widthPx ?? ''}`;
  }

  private material(key: string, options?: OutlineTagOptions | null): OutlineMaterialHandle {
    const existing = this.materials.get(key);
    if (existing) return existing;
    const handle = createOutlineMaterial({
      ...this.baseMaterialOptions,
      ...(options?.color !== undefined ? { color: options.color } : {}),
      ...(options?.widthPx !== undefined ? { widthPx: options.widthPx } : {}),
    });
    this.materials.set(key, handle);
    return handle;
  }

  private createOutline(source: OutlineSource): THREE.Mesh {
    const tag = resolveOutlineTag(source.mesh);
    const tagOptions = typeof tag === 'object' && tag !== null ? tag : null;
    const handle = this.material(source.materialKey, tagOptions);

    const outline = new THREE.Mesh(source.geometry, handle.material);
    outline.name = `outline:${source.mesh.name}`;
    // A hull is pure silhouette: it must not cast (it would fatten every
    // shadow) and must not receive (it is unlit flat ink).
    outline.castShadow = false;
    outline.receiveShadow = false;
    outline.matrixAutoUpdate = false;
    // The matrix is copied from the source in world space, so the group's own
    // transform must never be applied on top of it.
    outline.matrixWorldAutoUpdate = false;
    outline.renderOrder = source.mesh.renderOrder;
    outline.raycast = () => {};
    this.group.add(outline);
    source.outline = outline;
    return outline;
  }
}

function byDistance(a: OutlineSource, b: OutlineSource): number {
  return a.distance - b.distance;
}
