import * as THREE from 'three';
import { InputController } from '../core/InputController';
import { Loop } from '../core/Loop';
import { EXPOSURE, createRenderer, resizeRenderer } from '../core/Renderer';
import { isMobileViewport } from '../core/device';
import type { FrameContext } from '../core/types';
import { Companion } from '../entities/Companion';
import { Pickup } from '../entities/Pickup';
import { Player, type ArenaBounds } from '../entities/Player';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import { COMPANION_ACTOR, CollisionSystem, PLAYER_ACTOR } from '../systems/CollisionSystem';
import { DebugTools, type DebugTuning } from '../systems/DebugTools';
import { Hud } from '../systems/Hud';
import { createSeededRandom } from '../utils/random';
import type { VenueKind } from '../world/VenueCatalogue';
import { World } from '../world/World';
import { streetAt } from '../world/streetNames';
import { CITY, WORLD } from '../world/worldMap';

/** The whole heightfield is walkable; only the terrain edge is out of bounds. */
const ARENA: ArenaBounds = {
  halfWidth: WORLD.playableHalf,
  halfDepth: WORLD.playableHalf,
};

/**
 * Where the world drops you: open meadow with the highway arc ~20 units north,
 * so the road reads as a landmark in the distance instead of underfoot.
 */
const SPAWN = { x: -8, z: 30 };

/** Right-stick orbit speed, radians per second at full deflection. */
const LOOK_YAW_RATE = 2.4;
const LOOK_PITCH_RATE = 1.4;
/** Mouse-look sensitivity, radians per pixel dragged across the canvas. */
const DRAG_YAW_RATE = 0.005;
const DRAG_PITCH_RATE = 0.003;

/**
 * Half the right-of-way: carriageway edge (5.40) plus the footway (3.60). Used to
 * derive the street vantages below from the lattice instead of hand-typing
 * coordinates that silently rot when `CITY.blockSize` moves.
 */
const ROW_HALF = CITY.streetHalfWidth + CITY.sidewalkWidth;
/** Centre of the footway slab: halfway between kerb face and building line. */
const FOOTWAY_CENTRE = (CITY.streetHalfWidth + ROW_HALF) / 2;
/** Zebra crossings sit just outside the junction box (§2: 1.20 setback, 3.60 deep). */
const CROSSWALK_CENTRE = ROW_HALF + 1.2 + 3.6 / 2;

/**
 * Landmarks the test hooks can jump to. Every entry MUST visibly change the frame —
 * a state that does not is a no-op hook and is banned by CLAUDE.md.
 */
const VANTAGES: Record<string, { x: number; z: number }> = {
  meadow: SPAWN,
  city: { x: -118, z: -112 },
  farm: { x: 88, z: 58 },
  prairie: { x: 150, z: 140 },
  // Derived from the city lattice: (centerX, centerZ) is a four-way junction.
  'street-corner': { x: CITY.centerX + FOOTWAY_CENTRE, z: CITY.centerZ + FOOTWAY_CENTRE },
  crosswalk: { x: CITY.centerX, z: CITY.centerZ + CROSSWALK_CENTRE },
  // Mid-block on the east-west highway, far enough from a junction that the
  // centre line and lane dashes run uninterrupted through the frame.
  arterial: { x: CITY.centerX - 72, z: CITY.centerZ },
  // The footway beside the main street, where the sidewalk graph is busiest.
  'npc-crowd': { x: CITY.centerX - 16, z: CITY.centerZ + FOOTWAY_CENTRE },
  // Open meadow away from every road, so grass fills the near field.
  'grass-closeup': { x: 20, z: 60 },
  // Kerb, ramp and building wall in one frame (physics builder's demo state).
  'physics-playground': { x: CITY.centerX - 12.8, z: CITY.centerZ },
};

/**
 * States that resolve against the live venue registry rather than a fixed point,
 * so they keep working when the district relayouts. `inside` puts the pair on the
 * shop floor (the interior streams at build range 14); otherwise they land on the
 * door apron facing the street.
 */
const VENUE_STATES: Record<string, { kind: VenueKind; inside: boolean }> = {
  'bakery-interior': { kind: 'bakery', inside: true },
  'clinic-interior': { kind: 'clinic', inside: true },
  'school-interior': { kind: 'school', inside: true },
  plaza: { kind: 'townhall', inside: false },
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
    // §4.2 walk speed. The old 12 was 8.8 body-heights/s against a 1.37 m Bubu,
    // which is half of why the world read at the wrong scale; 4.20 is 3.07 b-h/s.
    speed: 4.2,
    // 4.20 * 1.667 = 7.00, the §4.2 run speed exactly.
    dashMultiplier: 1.667,
    acceleration: 14,
    cameraLag: 0.16,
    // Neutral tone mapping needs the brighter key; ACESFilmic's exposure would
    // land this grade ~9% dark (ART_BIBLE §4.3).
    exposure: EXPOSURE,
    maxDpr: 2,
  };

  private readonly debugTools: DebugTools;
  private readonly mobile = isMobileViewport();
  private frame = 0;
  private score = 0;
  private elapsed = 0;
  private complete = false;
  // Route ALL gameplay randomness through this.rng (never Math.random) so the
  // seed() test hook keeps screenshot baselines and bot playtests deterministic.
  private rng = createSeededRandom(1);
  private pausedForScreenshot = false;
  private reducedMotion = false;
  private disposed = false;
  /** Rising-edge latch so a held dash startles the wildlife once, not every frame. */
  private wasDashing = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    this.renderer.toneMappingExposure = this.tuning.exposure;

    this.input = new InputController({
      moveStick: this.getElement('#touch-stick'),
      moveKnob: this.getElement('#touch-knob'),
      lookStick: this.getElement('#look-stick'),
      lookKnob: this.getElement('#look-knob'),
      dashButton: this.getElement('#dash-button'),
      jumpButton: document.getElementById('jump-button') ?? undefined,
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
    this.attachPhysicsWhenReady();
  }

  start(): void {
    this.loop.start();
  }

  /** Resolves when every streamed world prop is in the scene. */
  get worldReady(): Promise<void> {
    return this.world.ready;
  }

  dispose(): void {
    this.disposed = true;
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

  /**
   * The generators hand their colliders over during `populate()` and the grid is
   * baked at the end of it, so the entities cannot be given the real world until
   * `ready` resolves. Until then both motors run on their own terrain-only
   * fallback world — they fall and follow the heightfield, they just do not
   * collide with props yet.
   */
  private attachPhysicsWhenReady(): void {
    void this.world.ready.then(() => {
      if (this.disposed) return;
      this.player.attachPhysics(this.world.physics);
      this.companion.attachPhysics(this.world.physics);
      this.collision.setTriggerWorld(this.world.physics);
    });
  }

  private update(delta: number, elapsed: number): void {
    this.frame += 1;
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    const paused = this.pausedForScreenshot;
    // Reduced motion freezes ambient animation time so screenshots are stable.
    const animElapsed = this.reducedMotion ? 0 : elapsed;
    const animDelta = this.reducedMotion ? 0 : delta;

    if (!paused) {
      if (!this.complete) this.elapsed += delta;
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
      this.companion.update(
        delta,
        animElapsed,
        this.player.group.position,
        this.player.velocity,
        this.tuning.speed,
        ARENA,
        ground,
      );

      for (const pickup of this.pickups) {
        pickup.update(animDelta, animElapsed);
      }

      const collected = this.collision.collectPickups(
        this.player.group.position,
        this.pickups,
        0.55,
      );
      for (const pickup of collected) {
        this.score += 1;
        this.audio.pickup(pickup.index);
        this.hud.flashPickup();
      }
      // Dudu walks into venue and quest volumes too, not just Bubu.
      this.collision.update(COMPANION_ACTOR, this.companion.group.position);

      if (this.score >= this.pickups.length) {
        this.complete = true;
      }

      this.updateDashStartle();
      this.cameraRig.update(delta, this.player.group.position, this.tuning.cameraLag);
      this.keepCameraAboveGround();
    }

    const ctx = this.frameContext(paused ? 0 : delta, animElapsed, paused);
    if (!paused) {
      this.world.update(this.player.group.position, ctx);
      this.hud.update(this.score, this.pickups.length, this.elapsed, this.complete);
    }
    // ALWAYS, including on a frozen frame. Outline hulls, NPC tiering and interior
    // streaming key off player/camera position; the inspector jumps state and pauses
    // in one synchronous block, so a presentation pass that only ran while unpaused
    // would photograph systems still posed for the pre-jump vantage.
    this.world.updatePresentation(ctx);
    this.publishDiagnostics();
  }

  private readonly ground = (x: number, z: number): number => this.world.heightAt(x, z);

  /**
   * One context object per frame, handed to every system (§7.2). Matrices are
   * refreshed first because the NPC director and the outline pass both cull
   * against `camera.matrixWorld`, and the renderer would not update it until
   * after this runs.
   */
  private frameContext(delta: number, elapsed: number, paused: boolean): FrameContext {
    this.camera.updateMatrixWorld();
    return {
      delta,
      elapsed,
      camera: this.camera,
      playerX: this.player.group.position.x,
      playerZ: this.player.group.position.z,
      reducedMotion: this.reducedMotion,
      paused,
      mobile: this.mobile,
    };
  }

  /** Breaking into a run scatters the birds and bolts the ground critters. */
  private updateDashStartle(): void {
    const dashing = this.input.isDashHeld();
    if (dashing && !this.wasDashing) {
      const position = this.player.group.position;
      this.world.scareCritters(position.x, position.y, position.z, 14);
    }
    this.wasDashing = dashing;
  }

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
    this.player.teleport(x, this.world.heightAt(x, z), z);
    this.player.velocity.set(0, 0, 0);
    this.companion.snapBehind(this.player.group.position, this.ground);
    this.cameraRig.snapTo(this.player.group.position);
    this.keepCameraAboveGround();
    // Trigger residency is positional; carrying it across a teleport would fire a
    // spurious exit (or swallow a real enter) at the destination.
    this.collision.clearActor(PLAYER_ACTOR);
    this.collision.clearActor(COMPANION_ACTOR);
    // Re-pose the presentation systems for the new vantage immediately: a capture
    // pauses on the very next frame and would otherwise photograph the old one.
    this.world.updatePresentation(this.frameContext(0, this.reducedMotion ? 0 : this.elapsed, true));
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private createScene(): void {
    // World owns the ground, the daylight sky and every prop; it renders a lit
    // landscape on frame one and streams the Kenney kits in behind that.
    // The camera goes in because the outline pass range-gates and scales its ink
    // against it every frame.
    this.world = new World(this.scene, this.renderer, this.camera);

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

  /** Every state name the `setState` hook accepts. */
  private stateNames(): string[] {
    return [
      'active-play',
      'complete',
      'traffic-demo',
      ...Object.keys(VANTAGES),
      ...Object.keys(VENUE_STATES),
    ];
  }

  /**
   * Stage the vehicle fleet at the central signalised junction and put the pair on
   * the corner footway looking at it. Staging happens BEFORE the teleport so the
   * `updatePresentation` pass inside `moveTo` photographs the queued cars, not
   * their pre-stage positions. Throws before `world.ready` (no silent no-ops).
   */
  private applyTrafficDemo(): void {
    const junction = this.world.stageTrafficDemo(CITY.centerX, CITY.centerZ);
    this.moveTo(junction.x + FOOTWAY_CENTRE, junction.z + ROW_HALF + 9);
  }

  /**
   * Resolve a venue-backed state against the live registry. Throws rather than
   * silently landing you at the spawn point — a state that does not move the pair
   * is a no-op hook, and no-op hooks produce flaky baselines (CLAUDE.md).
   */
  private applyVenueState(name: string, target: { kind: VenueKind; inside: boolean }): void {
    const venues = this.world.venues;
    if (!venues) {
      throw new Error(`Test state '${name}' needs the city; await world.ready before setState`);
    }
    const venue = venues.nearest(CITY.centerX, CITY.centerZ, target.kind);
    if (!venue) {
      throw new Error(`Test state '${name}': no '${target.kind}' venue was placed in the district`);
    }
    const spot = target.inside ? venue.origin : venue.doorApron;
    this.moveTo(spot.x, spot.z);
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
        // Every biome, street feature and interior is reachable by name so captures
        // never depend on walking there. Unknown names THROW (§5.2): console.warn
        // does not fail a gate, so a typo used to silently capture the spawn point.
        if (name === 'active-play') this.resetRun();
        else if (name === 'complete') this.completeRun();
        else if (name === 'traffic-demo') this.applyTrafficDemo();
        else if (name in VENUE_STATES) this.applyVenueState(name, VENUE_STATES[name]);
        else if (name in VANTAGES) {
          const vantage = VANTAGES[name];
          this.moveTo(vantage.x, vantage.z);
        } else {
          throw new Error(
            `Unknown test state: '${name}'. Known states: ${this.stateNames().join(', ')}`,
          );
        }
      },
      states: () => this.stateNames(),
      teleport: (x: number, z: number) => {
        this.moveTo(x, z);
      },
      setNpcCount: (count: number) => {
        this.world.setNpcRenderBudget(count);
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
    const motor = this.player.diagnostics();
    const colliders = this.world.physics.diagnostics;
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
        street:
          streetAt(this.player.group.position.x, this.player.group.position.z)?.name ?? null,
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
      // Stats and per-subsystem rows are one object so `world.ready` and
      // `world.npcs.rendered` are read the same way (§5.3).
      world: { ...this.world.getStats(), ...this.world.getSubsystemStats() },
      physics: {
        stepIndex: motor.stepIndex,
        substepsLastFrame: motor.substepsLastFrame,
        grounded: motor.grounded,
        verticalVelocity: motor.verticalVelocity,
        stepUps: motor.stepUps,
        surface: motor.surface,
        colliders: colliders.colliders,
        triggers: colliders.triggers,
        queries: colliders.queries,
        baked: colliders.baked,
        companionGrounded: this.companion.grounded,
      },
    };
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}
