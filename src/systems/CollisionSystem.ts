/**
 * CollisionSystem — generic trigger dispatch (WORLD_STANDARDS §4.4 / §7.3).
 *
 * What this replaces: a `CollisionSystem` that imported `Pickup` and hard-coded one
 * circle test against it. That coupling means the collectible-card layer, venue entry
 * volumes, interior residency and quest zones each have to grow their own bespoke loop.
 *
 * Now there is exactly one seam — `TriggerVolume` from `ColliderWorld` — and collectibles
 * are just its first client. `collectPickups()` survives as a thin adapter with identical
 * behaviour so `Game.ts` keeps compiling and scoring unchanged; it is implemented ON TOP
 * of the trigger registry rather than beside it, so there is no second code path to drift.
 *
 * The registry lives in a `ColliderWorld` (triggers there are a flat list, not grid-baked,
 * so an unbaked stand-in costs nothing). `setTriggerWorld()` migrates every registered
 * volume into the real baked world once `World` hands it over, which is how venue and
 * collectible triggers end up sharing one dispatch.
 */
import * as THREE from 'three';
import {
  createColliderWorld,
  type ActorId,
  type BoxCollider,
  type ColliderWorld,
  type TriggerVolume,
} from '../physics/ColliderWorld';

/** Stable actor ids, so trigger residency is per-character rather than global. */
export const PLAYER_ACTOR: ActorId = 0;
export const COMPANION_ACTOR: ActorId = 1;
/** NPCs and critters take ids from here up; they never collide with the hero pair's. */
export const FIRST_NPC_ACTOR: ActorId = 16;

/**
 * Anything a character can walk into and consume. Declared structurally so this module
 * never imports a concrete entity again — `Pickup` satisfies it today, a collectible card
 * will satisfy it tomorrow, and neither has to know this file exists.
 */
export interface Collectible {
  readonly group: THREE.Object3D;
  /** XZ pickup radius, added to the actor's capsule radius. */
  readonly radius: number;
  readonly active: boolean;
  collect(): void;
}

/** Vertical half-extent for a collectible's trigger: tall enough that hover never gates it. */
const COLLECTIBLE_HALF_HEIGHT = 6;

interface Registration {
  handle: number;
  volume: TriggerVolume;
  /** The actor radius baked into `volume.radius`, so a tuning change re-sizes it. */
  actorRadius: number;
}

export class CollisionSystem {
  private triggers: ColliderWorld;
  /** Volumes this system registered, so they can be migrated to the baked world. */
  private readonly owned = new Set<TriggerVolume>();
  private readonly handles = new Map<TriggerVolume, number>();
  private readonly collectibles = new WeakMap<Collectible, Registration>();
  private readonly collectedThisPass: Collectible[] = [];
  private nextId = 0;

  constructor(triggers: ColliderWorld = createColliderWorld(() => 0)) {
    this.triggers = triggers;
  }

  /**
   * Point the dispatcher at the world `World` baked, so collectibles, venue entry volumes
   * and interior residency all resolve against one registry. Existing volumes migrate.
   */
  setTriggerWorld(world: ColliderWorld): void {
    if (world === this.triggers) return;
    const previous = this.triggers;
    this.triggers = world;
    for (const volume of this.owned) {
      const old = this.handles.get(volume);
      if (old !== undefined) previous.removeTrigger(old);
      this.handles.set(volume, world.addTrigger(volume));
    }
  }

  /** Register any trigger volume: venue apron, quest zone, hazard, collectible card. */
  addTrigger(volume: TriggerVolume): TriggerVolume {
    if (this.owned.has(volume)) return volume;
    this.owned.add(volume);
    this.handles.set(volume, this.triggers.addTrigger(volume));
    return volume;
  }

  removeTrigger(volume: TriggerVolume): void {
    const handle = this.handles.get(volume);
    if (handle !== undefined) this.triggers.removeTrigger(handle);
    this.handles.delete(volume);
    this.owned.delete(volume);
  }

  /** Pump one actor through every trigger; fires `onEnter` / `onExit` on the edges. */
  update(actor: ActorId, position: THREE.Vector3): void {
    this.triggers.updateTriggers(actor, position.x, position.y, position.z);
  }

  /** Drops an actor out of everything it occupies — despawn, teleport, state jump. */
  clearActor(actor: ActorId): void {
    this.triggers.clearActor(actor);
  }

  /**
   * Backwards-compatible collectible pass, now riding the trigger seam. Behaviour is
   * identical to the old hand-rolled loop: XZ circle of `actorRadius + item.radius`,
   * vertical ignored, inactive items skipped, collected items returned in list order.
   */
  collectPickups<T extends Collectible>(
    actorPosition: THREE.Vector3,
    items: readonly T[],
    actorRadius: number,
    actor: ActorId = PLAYER_ACTOR,
  ): T[] {
    for (const item of items) this.syncCollectible(item, actorRadius);

    this.collectedThisPass.length = 0;
    this.update(actor, actorPosition);

    if (this.collectedThisPass.length === 0) return [];
    // Preserve the caller's ordering rather than trigger-registration order, so score,
    // audio and HUD flashes stay in the same sequence they were before this refactor.
    const collected = items.filter((item) => this.collectedThisPass.includes(item));
    this.collectedThisPass.length = 0;
    return collected as T[];
  }

  dispose(): void {
    for (const volume of this.owned) {
      const handle = this.handles.get(volume);
      if (handle !== undefined) this.triggers.removeTrigger(handle);
    }
    this.owned.clear();
    this.handles.clear();
    this.collectedThisPass.length = 0;
  }

  private syncCollectible(item: Collectible, actorRadius: number): void {
    const existing = this.collectibles.get(item);

    if (!item.active) {
      if (existing) {
        this.removeTrigger(existing.volume);
        this.collectibles.delete(item);
      }
      return;
    }

    const position = item.group.position;
    if (existing) {
      const box = existing.volume.box;
      box.cx = position.x;
      box.cy = position.y;
      box.cz = position.z;
      if (existing.actorRadius !== actorRadius) {
        // `radius` is declared readonly on the interface; this system owns the object it
        // constructed, so re-registering is the honest way to resize it.
        this.removeTrigger(existing.volume);
        this.collectibles.delete(item);
      } else {
        return;
      }
    }

    const box: BoxCollider = {
      kind: 'box',
      cx: position.x,
      cy: position.y,
      cz: position.z,
      hx: actorRadius + item.radius,
      hy: COLLECTIBLE_HALF_HEIGHT,
      hz: actorRadius + item.radius,
      yaw: 0,
      flags: 0,
    };
    this.nextId += 1;
    const volume: TriggerVolume = {
      id: `collectible:${this.nextId}`,
      box,
      radius: actorRadius + item.radius,
      onEnter: () => {
        if (!item.active) return;
        item.collect();
        this.collectedThisPass.push(item);
        this.removeTrigger(volume);
        this.collectibles.delete(item);
      },
    };
    this.addTrigger(volume);
    this.collectibles.set(item, { handle: this.handles.get(volume) ?? -1, volume, actorRadius });
  }
}
