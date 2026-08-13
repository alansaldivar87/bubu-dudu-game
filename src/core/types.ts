import type * as THREE from 'three';

/**
 * The one per-frame context object every system reads (WORLD_STANDARDS §7.2).
 *
 * Deliberately a single flat shape rather than one interface per system: the NPC
 * director, the critter system, the outline pass, the grass field and the sky all
 * needed overlapping slices of the same frame, and four near-identical context
 * types is four chances for `elapsed` to mean "seconds since load" in one system
 * and "seconds since state jump" in another. `Game` builds exactly one of these
 * per frame and hands the same object to everybody.
 *
 * Structurally compatible with `NpcFrameContext` (`systems/NpcDirector.ts`) and
 * `OutlineFrameContext` (`world/outline/WorldOutlines.ts`), which is why it can be
 * passed to both without an adapter.
 */
export interface FrameContext {
  /** Seconds since the previous frame. Zero while `paused`. */
  readonly delta: number;
  /** Seconds since world start. Frozen while `reducedMotion` (see `Game.update`). */
  readonly elapsed: number;
  /** Matrices already updated for this frame — systems tier and cull against it. */
  readonly camera: THREE.Camera;
  readonly playerX: number;
  readonly playerZ: number;
  /** Freezes gait/wind/cloud phase so repeated same-seed captures are stable. */
  readonly reducedMotion?: boolean;
  /** Screenshot pause: simulation stops, presentation still refreshes. */
  readonly paused?: boolean;
  /** Local hour 0..24. Defaults to noon — the only preset baselines are shot in. */
  readonly hour?: number;
  readonly mobile?: boolean;
}
