import * as THREE from 'three';
import { InputController } from '../core/InputController';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { Companion } from '../entities/Companion';
import { Pickup } from '../entities/Pickup';
import { Player, type ArenaBounds } from '../entities/Player';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import { CollisionSystem } from '../systems/CollisionSystem';
import { DebugTools, type DebugTuning } from '../systems/DebugTools';
import { Hud } from '../systems/Hud';
import { createSeededRandom } from '../utils/random';
import { World } from '../world/World';
import { WORLD } from '../world/worldMap';

/** The whole heightfield is walkable; only the terrain edge is out of bounds. */
const ARENA: ArenaBounds = {
  halfWidth: WORLD.playableHalf,
  halfDepth: WORLD.playableHalf,
};

/**
 * Where the world drops you: open meadow with the highway ~24 units south, so
 * the road reads as a landmark in the distance instead of underfoot.
 */
const SPAWN = { x: -8, z: 30 };

/** Right-stick orbit speed, radians per second at full deflection. */
const LOOK_YAW_RATE = 2.4;
const LOOK_PITCH_RATE = 1.4;
/** Mouse-look sensitivity, radians per pixel dragged across the canvas. */
const DRAG_YAW_RATE = 0.005;
const DRAG_PITCH_RATE = 0.003;

/** Landmarks the test hooks can jump to, one per biome. */
const VANTAGES: Record<string, { x: number; z: number }> = {
  meadow: SPAWN,
  city: { x: -118, z: -112 },
  farm: { x: 88, z: 58 },
  prairie: { x: 150, z: 140 },
};

/** Pickups are spread one per landmark so the run crosses every biome. */
const PICKUP_SPOTS: readonly (readonly [number, number])[] = [
  [-2, 34],
  [-46, 28],
  [62, -78],
  [116, 74],
  [80, 58],
  [-118, -112],
  [-170, -58],
  [150, 140],
];

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  // Far plane has to clear half a kilometre of terrain plus the skyline.
  private readonly camera = new THREE.PerspectiveCamera(52, 1, 0.4, 900);
  private readonly input: InputController;
  private readonly lookInput = new THREE.Vector2();
  private readonly lookDrag = new THREE.Vector2();
  private readonly player = new Player();
  private readonly companion = new Companion();
  private readonly pickups: Pickup[] = [];
  private readonly collision = new CollisionSystem();
  private readonly audio = new AudioSystem();
  private readonly hud = new Hud();
  // Pulled back and flattened from the arena framing: a steeper angle frames the
  // ground at the player's feet, which hides the horizon an open world is for.
  private readonly cameraRig = new CameraRig(this.camera, new THREE.Vector3(0, 8.5, 17));
  private world!: World;
  private readonly loop = new Loop(
    (delta, elapsed) => this.update(delta, elapsed),
    () => this.render(),
  );

  private readonly tuning: DebugTuning = {
    // Arena pace (5.8) makes a 512-unit world feel like wading; this crosses a
    // biome in a reasonable time while still reading as a stroll up close.
    speed: 12,
    dashMultiplier: 2.1,
    acceleration: 14,
    cameraLag: 0.16,
    exposure: 1.05,
    maxDpr: 2,
  };

  private readonly debugTools: DebugTools;
  private frame = 0;
  private score = 0;
  private elapsed = 0;
  private complete = false;
  // Route ALL gameplay randomness through this.rng (never Math.random) so the
  // seed() test hook keeps screenshot baselines and bot playtests deterministic.
  private rng = createSeededRandom(1);
  private pausedForScreenshot = false;
  private reducedMotion = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    this.renderer.toneMappingExposure = this.tuning.exposure;

    this.input = new InputController({
      moveStick: this.getElement('#touch-stick'),
      moveKnob: this.getElement('#touch-knob'),
      lookStick: this.getElement('#look-stick'),
      lookKnob: this.getElement('#look-knob'),
      dashButton: this.getElement('#dash-button'),
      lookSurface: canvas,
    });

    this.debugTools = new DebugTools(this.tuning, () => {
      this.renderer.toneMappingExposure = this.tuning.exposure;
      resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    });

    this.createScene();
    this.hud.setTarget(this.pickups.length);
    this.moveTo(SPAWN.x, SPAWN.z);
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    this.installTestHooks();
    this.publishDiagnostics();
  }

  start(): void {
    this.loop.start();
  }

  /** Resolves when every streamed world prop is in the scene. */
  get worldReady(): Promise<void> {
    return this.world.ready;
  }

  dispose(): void {
    this.loop.stop();
    this.input.dispose();
    this.audio.dispose();
    this.debugTools.dispose();
    this.world.dispose();
    for (const pickup of this.pickups) pickup.dispose();
    this.companion.dispose();
    this.player.dispose();
    this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
  }

  private update(delta: number, elapsed: number): void {
    this.frame += 1;
    if (this.pausedForScreenshot) {
      this.publishDiagnostics();
      return;
    }
    if (!this.complete) this.elapsed += delta;

    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    // Reduced motion freezes ambient animation time so screenshots are stable.
    const animDelta = this.reducedMotion ? 0 : delta;
    const animElapsed = this.reducedMotion ? 0 : elapsed;
    const ground = this.ground;
    // Camera first: movement is resolved against the heading you can already see.
    this.updateCameraLook(delta);
    this.player.update(
      delta,
      animElapsed,
      this.input,
      this.tuning,
      ARENA,
      ground,
      this.cameraRig.yaw,
    );
    // Push out of trees, rocks and buildings before anything reads the position.
    this.world.resolveCollisions(this.player.group.position, 0.5);
    this.companion.update(
      delta,
      animElapsed,
      this.player.group.position,
      this.player.velocity,
      this.tuning.speed,
      ARENA,
      ground,
    );
    this.world.resolveCollisions(this.companion.group.position, 0.5);

    for (const pickup of this.pickups) {
      pickup.update(animDelta, animElapsed);
    }

    const collected = this.collision.collectPickups(this.player.group.position, this.pickups, 0.55);
    for (const pickup of collected) {
      this.score += 1;
      this.audio.pickup(pickup.index);
      this.hud.flashPickup();
    }

    if (this.score >= this.pickups.length) {
      this.complete = true;
    }

    this.cameraRig.update(delta, this.player.group.position, this.tuning.cameraLag);
    this.keepCameraAboveGround();
    this.world.update(this.player.group.position);
    this.hud.update(this.score, this.pickups.length, this.elapsed, this.complete);
    this.publishDiagnostics();
  }

  private readonly ground = (x: number, z: number): number => this.world.heightAt(x, z);

  /**
   * Right stick (or a mouse drag on the canvas) orbits the chase camera:
   * push/drag right to look right, up to tilt the view up.
   */
  private updateCameraLook(delta: number): void {
    const stick = this.input.readLook(this.lookInput);
    const drag = this.input.consumeLookDrag(this.lookDrag);
    this.cameraRig.orbit(
      -(stick.x * LOOK_YAW_RATE * delta + drag.x * DRAG_YAW_RATE),
      stick.y * LOOK_PITCH_RATE * delta + drag.y * DRAG_PITCH_RATE,
    );
  }

  /** Stops the chase camera from dipping into a hillside behind the player. */
  private keepCameraAboveGround(): void {
    const floor = this.world.heightAt(this.camera.position.x, this.camera.position.z) + 3;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
  }

  /** Teleports the pair to a world position and re-seats camera and companion. */
  private moveTo(x: number, z: number): void {
    this.player.group.position.set(x, this.world.heightAt(x, z) + 0.06, z);
    this.player.velocity.set(0, 0, 0);
    this.companion.snapBehind(this.player.group.position);
    this.companion.group.position.y = this.world.heightAt(
      this.companion.group.position.x,
      this.companion.group.position.z,
    );
    this.cameraRig.snapTo(this.player.group.position);
    this.keepCameraAboveGround();
    this.world.update(this.player.group.position);
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private createScene(): void {
    // World owns the ground, the daylight sky and every prop; it renders a lit
    // landscape on frame one and streams the Kenney kits in behind that.
    this.world = new World(this.scene, this.renderer);

    this.scene.add(this.player.group);
    this.scene.add(this.companion.group);
    this.createPickups();
  }

  private createPickups(): void {
    PICKUP_SPOTS.forEach(([x, z], index) => {
      // Hover height is terrain-relative, so a pickup on a hill still floats
      // just above the grass rather than inside it.
      const pickup = new Pickup(index, new THREE.Vector3(x, this.world.heightAt(x, z) + 0.9, z));
      this.pickups.push(pickup);
      this.scene.add(pickup.group);
    });
  }

  private installTestHooks(): void {
    // Deterministic hooks consumed by tests/visual-regression.template.ts and
    // bot playtests. Keep these real when evolving the game: silent no-op hooks
    // produce flaky screenshot baselines.
    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        this.rng = createSeededRandom(value);
      },
      setState: (name: string) => {
        // Every biome is reachable by name so captures never depend on walking
        // there — silent no-op hooks produce flaky baselines (CLAUDE.md).
        if (name === 'active-play') this.resetRun();
        else if (name === 'complete') this.completeRun();
        else if (name in VANTAGES) {
          const vantage = VANTAGES[name];
          this.moveTo(vantage.x, vantage.z);
        } else console.warn(`Unknown test state: ${name}`);
      },
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
      },
      hideDebugUi: (hidden: boolean) => {
        this.debugTools.setHidden(hidden);
      },
      setCameraOffset: (x: number, y: number, z: number) => {
        this.cameraRig.setOffset(x, y, z);
        this.cameraRig.snapTo(this.player.group.position);
      },
    };
  }

  private resetRun(): void {
    this.score = 0;
    this.elapsed = 0;
    this.complete = false;
    this.moveTo(SPAWN.x, SPAWN.z);
    for (const pickup of this.pickups) {
      pickup.reset();
      pickup.group.rotation.y = this.rng() * Math.PI * 2;
    }
    this.hud.setTarget(this.pickups.length);
    this.hud.update(this.score, this.pickups.length, this.elapsed, this.complete);
  }

  private completeRun(): void {
    for (const pickup of this.pickups) {
      if (pickup.active) pickup.collect();
    }
    this.score = this.pickups.length;
    this.complete = true;
    this.hud.update(this.score, this.pickups.length, this.elapsed, this.complete);
  }

  private publishDiagnostics(): void {
    const info = this.renderer.info;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.elapsed,
      score: this.score,
      targetScore: this.pickups.length,
      complete: this.complete,
      player: {
        position: {
          x: this.player.group.position.x,
          y: this.player.group.position.y,
          z: this.player.group.position.z,
        },
        speed: this.player.velocity.length(),
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, this.tuning.maxDpr),
      },
      world: this.world.getStats(),
    };
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}
