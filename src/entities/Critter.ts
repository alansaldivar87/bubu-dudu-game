/**
 * Ground critters and butterflies.
 *
 * ART_BIBLE §9 rows 11-12 ("critters: rabbits, squirrels, ducks... butterflies in
 * the meadow"), §8.2 (idle motion). WORLD_STANDARDS §7.4.
 *
 * As with `Npc` and `Bird`, no `THREE.Object3D`: a critter is ~20 numbers and a
 * row in an `InstancedMesh`.
 */

export type Rng = () => number;

/**
 * `fish` is declared but never spawned — see `CritterSystem`. The world has no
 * water body yet, and a fish swimming through a meadow is worse than no fish.
 */
export type CritterKind = 'butterfly' | 'rabbit' | 'squirrel' | 'hedgehog' | 'duck' | 'fish';

export type CritterState = 'graze' | 'hop' | 'flee' | 'flutter' | 'rest';

export interface CritterProfile {
  readonly kind: CritterKind;
  /** Metres per second while moving. */
  readonly speed: number;
  /** Metres per second while fleeing. */
  readonly fleeSpeed: number;
  /** How far it will stray from where it spawned. */
  readonly range: number;
  /** Uniform scale on the shared body mesh. */
  readonly scale: number;
  /** Hop height in world units; 0 for a walker. */
  readonly hop: number;
  readonly bodyColor: string;
  readonly accentColor: string;
  /** True for anything drawn by the butterfly batch. */
  readonly airborne: boolean;
}

/**
 * Colours are drawn from the ART_BIBLE §6 town swatches, never from the hero
 * furs — a cream-white rabbit next to Bubu reads as a baby Bubu, which is exactly
 * the derivation `NpcAppearance` exists to prevent. These are checked against the
 * reserved list by `CritterSystem` on spawn, not trusted because they look fine.
 */
export const CRITTER_PROFILES: Record<Exclude<CritterKind, 'fish'>, CritterProfile> = {
  butterfly: {
    kind: 'butterfly',
    speed: 1.15,
    fleeSpeed: 2.4,
    range: 7,
    // Measured, not guessed: at scale 1 the 0.22 gu wingspan projects to ~4 px at
    // the meadow camera distance and vanishes into the grass. 1.45 puts it at
    // ~0.32 gu, which reads as a butterfly at 8-15 gu without becoming a bird.
    scale: 1.45,
    hop: 0,
    bodyColor: '#ffd866',
    accentColor: '#f7b2c1',
    airborne: true,
  },
  rabbit: {
    kind: 'rabbit',
    speed: 1.5,
    fleeSpeed: 4.6,
    range: 12,
    scale: 1,
    hop: 0.34,
    bodyColor: '#c6b6f0',
    accentColor: '#f7b2c1',
    airborne: false,
  },
  squirrel: {
    kind: 'squirrel',
    speed: 1.9,
    fleeSpeed: 5.2,
    range: 10,
    scale: 0.86,
    hop: 0.22,
    bodyColor: '#ffbfa0',
    accentColor: '#f2b77e',
    airborne: false,
  },
  hedgehog: {
    kind: 'hedgehog',
    speed: 0.85,
    fleeSpeed: 1.9,
    range: 6,
    scale: 0.78,
    hop: 0,
    bodyColor: '#a6e3cb',
    accentColor: '#8cd264',
    airborne: false,
  },
  duck: {
    kind: 'duck',
    speed: 1.05,
    fleeSpeed: 2.8,
    range: 9,
    scale: 0.95,
    hop: 0,
    bodyColor: '#e8eef5',
    accentColor: '#ffd866',
    airborne: false,
  },
};

export const GROUND_KINDS: readonly Exclude<CritterKind, 'fish' | 'butterfly'>[] = [
  'rabbit',
  'squirrel',
  'hedgehog',
  'duck',
];

export class Critter {
  kind: CritterKind = 'rabbit';
  x = 0;
  y = 0;
  z = 0;
  /** Ground height under the critter, cached so the hop arc rides the terrain. */
  groundY = 0;
  heading = 0;
  velocityX = 0;
  velocityZ = 0;
  speed = 0;

  /** Drives the hop arc / wing flap in the vertex shader. */
  phase = 0;
  state: CritterState = 'graze';
  timer = 0;

  homeX = 0;
  homeZ = 0;
  targetX = 0;
  targetZ = 0;
  /** Butterflies bob on their own sine, independent of forward motion. */
  bobPhase = 0;
  bobHeight = 0;

  scale = 1;
  colorPrimary = '#c6b6f0';
  colorSecondary = '#f7b2c1';
  distanceToCamera = Infinity;
  alive = false;
}

/** §7.4 caps, desktop. Halved on mobile by the system. */
export const MAX_BUTTERFLIES = 40;
export const MAX_GROUND_CRITTERS = 18;
/**
 * Spawn annulus around the player, and the distance at which they are recycled.
 *
 * The first pass used 18-55 gu and measured 4 ground critters on screen that were
 * each ~6 px tall — present in the diagnostics, invisible in the screenshot. A
 * 0.5 gu rabbit only reads inside ~30 gu, so the band was pulled in rather than
 * the rabbit scaled up: a correctly-sized animal close by beats an oversized one
 * far away, and it costs nothing extra.
 */
export const SPAWN_INNER = 7;
export const SPAWN_OUTER = 30;
export const DESPAWN_RADIUS = 44;
