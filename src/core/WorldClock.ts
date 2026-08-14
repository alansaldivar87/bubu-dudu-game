/**
 * The town's time of day.
 *
 * `FrameContext.hour` has existed since the NPC director landed and nothing has
 * ever set it — `NpcDirector.update` reads `ctx.hour ?? 12`, so every schedule in
 * `Npc.ts` (`baker opens 06:00`, `park at 16:00`, `home at 19:00`) has resolved to
 * the same noon entry for the entire life of the project. This is the missing
 * input, and it is deliberately the smallest possible one: a pure function from
 * elapsed seconds to an hour, with no THREE, no scene graph and no `Date.now()`.
 *
 * Three rules this file exists to enforce:
 *
 * 1. **Derive from `Game.elapsed`, never from `animElapsed`.** `animElapsed` is
 *    `reducedMotion ? 0 : elapsed` — feeding that in would snap the town back to
 *    `startHour` the instant a capture engaged reduced motion, silently discarding
 *    whatever hour the `setState` had just set. Reduced motion instead calls
 *    `setFrozen`, which *latches* the current hour rather than resetting it.
 * 2. **Never `Date.now()`.** Same seed + same state must reproduce the same frame,
 *    and a wall clock in the simulation makes that impossible (CLAUDE.md).
 * 3. **`startHour` is noon.** Every visual baseline in the repo was shot at the
 *    `?? 12` default, so a cold boot stays pixel-identical to the day before this
 *    landed. The clock only *departs* from the baseline as play proceeds.
 */

/** 1 game hour = 60 real seconds, so a full day is 24 minutes. */
export const SECONDS_PER_GAME_HOUR = 60;

/** The hour a fresh world starts at. See rule 3 above before changing this. */
export const START_HOUR = 12;

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';

export interface WorldClockDiagnostics {
  /** Local hour, 0..24, matching `FrameContext.hour`. */
  readonly hour: number;
  /** Whole days since world start. `setHour` preserves it; it is not a wrap count. */
  readonly day: number;
  readonly phase: DayPhase;
  /** True while reduced motion holds the hour still. */
  readonly frozen: boolean;
}

export interface WorldClock {
  /** Local hour 0..24 at `elapsed` seconds. Pure and replayable. */
  hourAt(elapsed: number): number;
  /** Whole days elapsed at `elapsed` seconds. */
  dayAt(elapsed: number): number;
  readonly dayLengthSeconds: number;
  /**
   * Jump to `hour`, keeping the day index. THROWS outside 0..24 — a clamping
   * setter turns a typo in a capture script into a plausible-looking wrong image
   * (§8.3: hooks throw, they never quietly do something else).
   */
  setHour(hour: number, now: number): void;
  /** Latch (or resume from) the current hour. Reduced motion drives this. */
  setFrozen(frozen: boolean, now: number): void;
  diagnostics(elapsed: number): WorldClockDiagnostics;
}

export interface WorldClockOptions {
  readonly startHour?: number;
  readonly secondsPerHour?: number;
}

/**
 * Phase boundaries. Presentational only today — nothing renders from them yet —
 * but named here so the eventual sky pass and the business catalogue agree on
 * where "dusk" is instead of each inventing its own constants.
 */
function phaseOf(hour: number): DayPhase {
  if (hour >= 5 && hour < 8) return 'dawn';
  if (hour >= 8 && hour < 17) return 'day';
  if (hour >= 17 && hour < 20) return 'dusk';
  return 'night';
}

export function createWorldClock(options: WorldClockOptions = {}): WorldClock {
  const secondsPerHour = options.secondsPerHour ?? SECONDS_PER_GAME_HOUR;
  if (!(secondsPerHour > 0)) {
    throw new Error(`WorldClock secondsPerHour must be positive, got ${secondsPerHour}`);
  }
  const startHour = options.startHour ?? START_HOUR;
  if (!Number.isFinite(startHour) || startHour < 0 || startHour > 24) {
    throw new Error(`WorldClock startHour must be within 0..24, got ${startHour}`);
  }

  /**
   * Absolute hours (not wrapped) at `elapsed === 0`. Both `setHour` and a
   * freeze/thaw cycle work by shifting this, so time never jumps when either is
   * used: the mapping stays a straight line, it just moves.
   */
  let originHours = startHour;
  let frozen = false;
  /** Absolute hours latched at the moment of freezing. Meaningless while thawed. */
  let frozenHours = startHour;

  function absoluteAt(elapsed: number): number {
    if (frozen) return frozenHours;
    return originHours + elapsed / secondsPerHour;
  }

  function hourAt(elapsed: number): number {
    const absolute = absoluteAt(elapsed);
    // Two mods: JS `%` is remainder, not modulo, so a negative absolute hour
    // (only reachable via a negative `elapsed`, but cheap to be right about)
    // would otherwise produce a negative "hour".
    return ((absolute % 24) + 24) % 24;
  }

  function dayAt(elapsed: number): number {
    return Math.floor(absoluteAt(elapsed) / 24);
  }

  return {
    hourAt,
    dayAt,
    dayLengthSeconds: secondsPerHour * 24,
    setHour(hour: number, now: number): void {
      if (!Number.isFinite(hour) || hour < 0 || hour > 24) {
        throw new Error(`setHour expects an hour within 0..24, got ${hour}`);
      }
      const current = absoluteAt(now);
      // Keep the day index: land on the same day's `hour`, not on hour zero of
      // some other day. A capture that sets 8.5 twice must not advance the date.
      const target = Math.floor(current / 24) * 24 + hour;
      if (frozen) {
        frozenHours = target;
        // Keep the thawed line consistent with the latched value so unfreezing
        // resumes from here rather than snapping back.
        originHours += target - (originHours + now / secondsPerHour);
      } else {
        originHours += target - current;
      }
    },
    setFrozen(next: boolean, now: number): void {
      if (next === frozen) return;
      if (next) {
        frozenHours = originHours + now / secondsPerHour;
        frozen = true;
      } else {
        frozen = false;
        // Re-anchor so the resumed line passes through the latched hour at `now`.
        originHours = frozenHours - now / secondsPerHour;
      }
    },
    diagnostics(elapsed: number): WorldClockDiagnostics {
      const hour = hourAt(elapsed);
      return { hour, day: dayAt(elapsed), phase: phaseOf(hour), frozen };
    },
  };
}
