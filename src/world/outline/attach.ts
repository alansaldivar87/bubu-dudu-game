import * as THREE from 'three';
import { WorldOutlines, type WorldOutlineOptions } from './WorldOutlines';

/**
 * Zero-touch wiring for the outline pass.
 *
 * The preferred wiring is three explicit lines in `World`/`Game` (see the
 * INTEGRATION NOTE in this agent's report) — this exists because those files
 * belong to the integrator, and because it is the only way to prove the pass on
 * the running dev server before that wiring lands.
 *
 * ## The seam
 *
 * `scene.onBeforeRender`, patched on `THREE.Scene.prototype`. Three calls it
 * from inside `WebGLRenderer.render` at
 * `node_modules/three/src/renderers/WebGLRenderer.js:1642` — after
 * `scene.updateMatrixWorld()` (1627) and *before* `currentRenderList.init()`
 * (1657) and `projectObject()` (1673). That ordering is what makes it usable:
 * hulls shown, hidden or re-positioned in the hook are picked up by the render
 * list built immediately afterwards, in the same frame. The world matrices this
 * system writes also survive, because the hulls carry
 * `matrixWorldAutoUpdate = false` and the scene walk has already been and gone.
 *
 * It also runs on the render path rather than the update path, so it is correct
 * while the game is paused for a screenshot: `--freeze` returns early from
 * `Game.update()` but `Loop.tick` still renders every frame.
 *
 * NOTE FOR OTHER AGENTS: patching `WebGLRenderer.prototype.render` does **not**
 * work in three r0.184 — the constructor assigns `this.render = function (...)`
 * as an own property (`WebGLRenderer.js:1601`), so the prototype entry is never
 * consulted. This cost a debugging round; the counters on
 * `globalThis.__WORLD_OUTLINES_PROBE__` are what caught it.
 *
 * The scene is identified by the `world` group rather than by "the first scene
 * rendered", because `PMREMGenerator.fromScene` also renders a `Scene` through a
 * `PerspectiveCamera` while the sky's environment map is built.
 *
 * Idempotent: calling it twice returns the same system.
 */
export function attachWorldOutlines(
  options: Omit<WorldOutlineOptions, 'camera'> & { camera?: THREE.PerspectiveCamera } = {},
): Promise<WorldOutlines> {
  const globalScope = globalThis as unknown as Record<string, unknown>;
  const existing = globalScope.__WORLD_OUTLINES__ as WorldOutlines | undefined;
  if (existing) return Promise.resolve(existing);

  return new Promise<WorldOutlines>((resolve) => {
    type SceneHook = (
      renderer: THREE.WebGLRenderer,
      scene: THREE.Scene,
      camera: THREE.Camera,
      renderTarget: THREE.WebGLRenderTarget | null,
    ) => void;

    const prototype = THREE.Scene.prototype as unknown as { onBeforeRender: SceneHook };
    const original = prototype.onBeforeRender;

    let system: WorldOutlines | null = null;
    let gameScene: THREE.Object3D | null = null;
    let worldGroup: THREE.Object3D | null = null;
    let lastRegister = -Infinity;

    // Cheap liveness counters. Without them, "no outlines appeared" is ambiguous
    // between "the patch never ran" and "the patch ran and found nothing", which
    // is the difference between a wiring bug and a policy bug.
    const probe = { hooks: 0, perspectiveScenes: 0, attached: false };
    globalScope.__WORLD_OUTLINES_PROBE__ = probe;

    prototype.onBeforeRender = function patchedOnBeforeRender(
      this: THREE.Scene,
      renderer: THREE.WebGLRenderer,
      scene: THREE.Scene,
      camera: THREE.Camera,
      renderTarget: THREE.WebGLRenderTarget | null,
    ): void {
      const perspective = camera as THREE.PerspectiveCamera;
      probe.hooks += 1;

      if (perspective.isPerspectiveCamera) {
        probe.perspectiveScenes += 1;

        if (!system) {
          const world = this.getObjectByName('world');
          if (world) {
            gameScene = this;
            worldGroup = world;
            system = new WorldOutlines({ ...options, camera: perspective });
            this.add(system.group);
            globalScope.__WORLD_OUTLINES__ = system;
            probe.attached = true;
            resolve(system);
          }
        }

        if (system && this === gameScene) {
          // The world streams ~9k props in over several seconds, so one scan at
          // startup adopts nothing. Rescan on a wall-clock cadence rather than a
          // frame count: headless capture runs rAF at roughly 1 fps, where
          // "every 30 frames" means "once every half minute" and the capture
          // photographs an empty system.
          const now = performance.now();
          if (now - lastRegister > 500) {
            system.register(worldGroup ?? this);
            lastRegister = now;
          }
          system.update({ camera });
        }
      }

      original.call(this, renderer, scene, camera, renderTarget);
    };
  });
}
