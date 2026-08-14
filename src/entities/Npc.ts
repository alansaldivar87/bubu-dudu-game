/**
 * One townsperson: brain state + the instance slot it renders through.
 *
 * WORLD_STANDARDS §7.3. There is deliberately no `THREE.Object3D` here. An NPC is
 * ~30 numbers; the mesh is a row in an `InstancedMesh` owned by `NpcDirector`.
 * §6.3 rule 6 bans the alternative ("a naive `ChibiRig` per NPC is ~40 draw calls")
 * and that ban is only enforceable if the agent type itself has no scene graph.
 */

import type { NpcAppearance, NpcRole, PaletteBook } from '../characters/NpcAppearance';
import { makeAppearance, NPC_ROLES } from '../characters/NpcAppearance';
import type { VenueKind } from '../world/VenueCatalogue';

export type Rng = () => number;

/** §7.3. `wait` is specifically "stopped at a kerb for a signal", not idling. */
export type Activity = 'walk' | 'idle' | 'chat' | 'browse' | 'sit' | 'wait';

export interface ScheduleEntry {
  /** Local hour, 0..24. The entry runs until the next entry's hour. */
  readonly hour: number;
  readonly activity: Activity;
  /** Which anchor family this entry wants; resolved by the director. */
  readonly destination: 'home' | 'work' | 'social' | 'roam';
}

export interface NpcSpec {
  readonly id: number;
  readonly appearance: NpcAppearance;
  /**
   * §7.3: 1.4-2.2 m/s, and NEVER above 4.20 (that is the player's walk; an NPC
   * that outpaces the player reads as a vehicle). Clamped on construction.
   */
  readonly walkSpeed: number;
  readonly schedule: readonly ScheduleEntry[];
  /** Sidewalk-graph node ids. -1 until the director assigns them. */
  readonly homeNode: number;
  readonly workNode: number;
  /** §1.5: capsule radius 0.55 x sizeScale, height 1.40 x sizeScale. */
  readonly radius: number;
  readonly height: number;
  /**
   * Set only on the eight AUTHORED residents (`characters/TownCast.ts`).
   * `undefined` on every anonymous agent, and that asymmetry is the whole point:
   * a resident is seated at her venue before the crowd is placed, sorts ahead of
   * the crowd for render slots, and greets the player. Nothing reads `name` for
   * display — no on-screen name text ships in this PR (GAME_DESIGN §12.1).
   */
  readonly resident?: {
    readonly name: string;
    readonly title: string;
    readonly venue: VenueKind;
  };
  /**
   * Where a resident belongs, in world units — her venue's door apron and, when
   * the shell registered them, the anchors she works and socialises at. The
   * director turns these into sidewalk nodes (it owns the nav graph; `World`
   * does not), which is why they are points and not node ids.
   */
  readonly seat?: {
    readonly door: { readonly x: number; readonly z: number };
    /** Door-apron yaw — the way you face stepping out of the shop. */
    readonly face?: number;
    readonly work?: { readonly x: number; readonly z: number };
    readonly social?: { readonly x: number; readonly z: number };
  };
  /** Resolved from `seat.social`. -1 (or absent) falls back to the anchor search. */
  readonly socialNode?: number;
}

/** Distance tier. §7.3: T0 <12, T1 12-40, T2 40-90, T3 >90 or off-screen. */
export type NpcTier = 0 | 1 | 2 | 3;

export const MAX_NPC_SPEED = 4.2;
/** §7.3 tier radii, in world units. */
export const TIER_RADII: readonly [number, number, number] = [12, 40, 90];
/** §7.3 brain rates, Hz, indexed by tier. */
export const TIER_BRAIN_HZ: readonly [number, number, number, number] = [60, 10, 2, 0.5];

const MAX_PATH = 96;

/**
 * The agent.
 *
 * Public mutable fields rather than getters: this is hot data touched by the
 * director, the steering pass and the instance packer every frame, and 90 of them
 * go through three passes per tick. Accessors here cost more than they document.
 */
export class Npc {
  readonly spec: NpcSpec;

  // --- kinematics ----------------------------------------------------------
  x = 0;
  y = 0;
  z = 0;
  /** Radians. The rigs are modelled facing -Z, so heading = atan2(-vx, -vz). */
  heading = 0;
  velocityX = 0;
  velocityZ = 0;
  speed = 0;

  // --- animation -----------------------------------------------------------
  /** Integrated, never `elapsed * frequency` — see `CharacterRig.animate`. */
  gaitPhase = 0;
  breathPhase = 0;
  /** Blink clock, also integrated — see `characters/blink.ts` on freezing. */
  blinkClock = 0;
  /** Constant per agent, from `blinkPhase(index)`. Keeps the crowd off-beat. */
  blinkPhase = 0;

  // --- brain ---------------------------------------------------------------
  activity: Activity = 'walk';
  activityTimer = 0;
  /** Seconds of brain-time owed, so a tiered NPC catches up in one big step. */
  brainDebt = 0;

  // --- navigation ----------------------------------------------------------
  readonly path = new Int32Array(MAX_PATH);
  pathLength = 0;
  pathIndex = 0;
  goalNode = -1;
  /** Lateral offset inside the 2.60 through zone, so a run is not a queue. */
  lateral = 0;
  /** Seconds still owed at a kerb before stepping into a crossing. */
  crossingWait = 0;
  /** True while the current path edge cuts a carriageway. */
  crossing = false;

  // --- greeting (residents only) -------------------------------------------
  /**
   * Seconds left in the current greeting, 0 when not greeting. Counts down; the
   * mitten flap and the bob are driven off it, so one number is the whole state.
   */
  greetTimer = 0;
  /**
   * Seconds until this resident may greet again. It suppresses the REPEAT bob
   * and squeak only — a resident on cooldown still turns to face the player and
   * holds a soft idle, because a townsperson who ignores you reads as rejection
   * to a five-year-old (GAME_DESIGN §12).
   */
  greetCooldown = 0;
  /** Heading the greeting is easing toward — the bearing to the player. */
  greetHeading = 0;

  // --- rendering -----------------------------------------------------------
  tier: NpcTier = 3;
  /** Row in the LOD instance buffer, or -1 when not rendered this frame. */
  slot = -1;
  distanceToCamera = Infinity;

  constructor(spec: NpcSpec) {
    this.spec = spec;
  }

  get id(): number {
    return this.spec.id;
  }

  get appearance(): NpcAppearance {
    return this.spec.appearance;
  }

  setPath(length: number): void {
    this.pathLength = length;
    this.pathIndex = 0;
  }

  clearPath(): void {
    this.pathLength = 0;
    this.pathIndex = 0;
    this.goalNode = -1;
  }

  get hasPath(): boolean {
    return this.pathIndex < this.pathLength;
  }

  /**
   * Which activity the schedule wants at this hour. Entries are authored in
   * ascending hour order; the last entry at or before `hour` wins, wrapping to
   * the final entry before midnight.
   */
  scheduledActivity(hour: number): ScheduleEntry {
    const schedule = this.spec.schedule;
    let chosen = schedule[schedule.length - 1];
    for (const entry of schedule) {
      if (entry.hour <= hour) chosen = entry;
      else break;
    }
    return chosen;
  }
}

// ---------------------------------------------------------------------------
// Spec construction
// ---------------------------------------------------------------------------

/**
 * ART_BIBLE §9.2 asks for "8-12 named NPCs on a day loop: baker opens 07:00, kids
 * to school 08:00, park at 16:00, lanterns at 19:00". These are those loops. The
 * anonymous crowd shares them; only the named cast is distinguishable, which is
 * the cheap way to make a town feel scheduled.
 */
const SCHEDULES: Record<string, readonly ScheduleEntry[]> = {
  earlyTrade: [
    { hour: 0, activity: 'sit', destination: 'home' },
    { hour: 6, activity: 'walk', destination: 'work' },
    { hour: 7, activity: 'browse', destination: 'work' },
    { hour: 15, activity: 'walk', destination: 'social' },
    { hour: 19, activity: 'walk', destination: 'home' },
    { hour: 22, activity: 'sit', destination: 'home' },
  ],
  daytime: [
    { hour: 0, activity: 'sit', destination: 'home' },
    { hour: 8, activity: 'walk', destination: 'work' },
    { hour: 9, activity: 'idle', destination: 'work' },
    { hour: 16, activity: 'walk', destination: 'social' },
    { hour: 20, activity: 'walk', destination: 'home' },
  ],
  school: [
    { hour: 0, activity: 'sit', destination: 'home' },
    { hour: 8, activity: 'walk', destination: 'work' },
    { hour: 14, activity: 'walk', destination: 'social' },
    { hour: 16, activity: 'chat', destination: 'social' },
    { hour: 18, activity: 'walk', destination: 'home' },
  ],
  strolling: [
    { hour: 0, activity: 'idle', destination: 'home' },
    { hour: 7, activity: 'walk', destination: 'roam' },
    { hour: 12, activity: 'browse', destination: 'roam' },
    { hour: 13, activity: 'walk', destination: 'roam' },
    { hour: 21, activity: 'walk', destination: 'home' },
  ],
};

const ROLE_SCHEDULE: Record<NpcRole, keyof typeof SCHEDULES> = {
  baker: 'earlyTrade',
  nurse: 'daytime',
  postmaster: 'earlyTrade',
  shopkeep: 'earlyTrade',
  gardener: 'earlyTrade',
  student: 'school',
  commuter: 'daytime',
  conductor: 'daytime',
  busker: 'strolling',
  elder: 'strolling',
  child: 'school',
  vendor: 'daytime',
};

/** §1.5 NPC collision capsule. */
export const NPC_BASE_RADIUS = 0.55;
export const NPC_BASE_HEIGHT = 1.4;

export function createNpcSpec(id: number, rng: Rng, book: PaletteBook): NpcSpec {
  const role = NPC_ROLES[Math.floor(rng() * NPC_ROLES.length) % NPC_ROLES.length];
  // The appearance seed is derived from the id, not from `rng`, so an NPC's face
  // never changes when the population count changes.
  const appearance = makeAppearance((Math.imul(id + 1, 2654435761) >>> 0) ^ 0x5eed, role, book);
  const walkSpeed = Math.min(MAX_NPC_SPEED, 1.4 + rng() * 0.8);
  return {
    id,
    appearance,
    walkSpeed,
    schedule: SCHEDULES[ROLE_SCHEDULE[role]],
    homeNode: -1,
    workNode: -1,
    radius: NPC_BASE_RADIUS * appearance.sizeScale,
    height: NPC_BASE_HEIGHT * appearance.sizeScale,
  };
}

/** `homeNode` / `workNode` are assigned once the director has a sidewalk graph. */
export function withNodes(spec: NpcSpec, homeNode: number, workNode: number): NpcSpec {
  return { ...spec, homeNode, workNode };
}
