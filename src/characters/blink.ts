/**
 * ONE BLINK FOR THE WHOLE CAST
 * ============================
 *
 * Bubu, Dudu, the ninety townsfolk and the eighteen cars all blink off this
 * file. They have to: a street where the hero blinks and everyone around him
 * stares is worse than a street where nobody blinks at all, and three separate
 * hand-tuned cadences would drift apart the first time anyone touched one.
 *
 * THE FUNCTION IS STATELESS AND CLOSED-FORM. `blinkLid(clock, phase)` is a pure
 * function of a clock and a per-character offset — no RNG object, no timer to
 * tick, no state to save. That matters for three reasons:
 *
 *   - `NpcDirector` draws its brain rolls from a per-agent stream and documents
 *     that they must be drawn unconditionally or a veto re-phases the agent.
 *     A blink that pulled from that stream would corrupt it; a blink that
 *     needed its OWN stream would be ninety more RNG objects to allocate, seed
 *     and keep in sync. This needs neither.
 *   - The three systems store the lid in three different places (a mesh scale,
 *     a per-instance attribute, a batched matrix). A shared *function* composes
 *     with all three; a shared *class* would not.
 *   - Determinism (CLAUDE.md): same clock in, same lid out, always. There is no
 *     `Math.random` here and no hidden accumulator to diverge.
 *
 * FREEZING. The clock passed in must be integrated on `delta`, never read from
 * `elapsed`. Reduced motion and the screenshot pause both work by driving
 * `delta` to 0, so a delta-integrated clock stops dead and a capture is stable;
 * an `elapsed`-driven one would keep blinking and every baseline would flake.
 * Every call site in this repo integrates.
 */

/**
 * One blink per window, placed at a jittered offset inside it. A fixed period
 * with a random *position* looks far more alive than a random *interval*: the
 * gap between blinks still varies (0.2 s to nearly 8 s back-to-back) but the
 * long-run rate is pinned, so a character can never accidentally stare for
 * twenty seconds or machine-gun three blinks in one.
 *
 * 4.2 s is the middle of the human resting rate (~14/min). Children blink a
 * little more; cartoon characters blink a lot more, because it is one of the
 * few "this thing is alive" signals that survives being 40 pixels tall.
 */
const PERIOD = 4.2;

/** Fast down, brief hold shut, slower up — the asymmetry is the whole read. */
const DOWN = 0.055;
const HOLD = 0.03;
const UP = 0.1;
const SPAN = DOWN + HOLD + UP;

/** A second blink this soon after the first reads as one gesture, not two. */
const DOUBLE_GAP = 0.13;
/** ~16% of blinks double up. Enough to notice, rare enough to stay a surprise. */
const DOUBLE_THRESHOLD = 0.84;

/**
 * A closed eye is a LINE, not an absence: squashing a dark eye to nothing makes
 * a character look eyeless for two frames, which reads as a glitch. Call sites
 * map the lid through this floor so the shut pose keeps a visible bar.
 */
export const LID_FLOOR = 0.16;

/** Cartoon squash: an eye that closes also spreads a little. */
export const LID_SPREAD = 0.12;

/** Integer hash (murmur3 finalizer). Deterministic, and never `Math.random`. */
function hash01(value: number): number {
  let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function lidAt(u: number): number {
  if (u < 0 || u >= SPAN) return 1;
  if (u < DOWN) return 1 - u / DOWN;
  if (u < DOWN + HOLD) return 0;
  // Eased open: the lid lifts off the hold slowly and settles fast, which is
  // what stops the re-open reading as a shutter.
  const t = (u - DOWN - HOLD) / UP;
  return t * t;
}

/**
 * Test-hook override, `null` when the cast is blinking normally.
 *
 * A blink is 0.185 s inside a 4.2 s window, so a screenshot has about a 4%
 * chance of catching one — which is no way to prove the feature works, and
 * CLAUDE.md bans hooks that cannot actually reach a state. Forcing the lid here
 * rather than in each of the three call sites means one switch drives the hero,
 * the townsfolk and the fleet at once, so a capture shows the whole street
 * blinking together instead of three separate probes.
 */
let override: number | null = null;

/** `null` restores the cadence. Driven by `__THREE_GAME_TEST_HOOKS__.setBlinkLid`. */
export function setBlinkOverride(lid: number | null): void {
  override = lid === null ? null : Math.min(1, Math.max(0, lid));
}

/**
 * Eyelid openness, 1 = wide open, 0 = shut.
 *
 * @param clock  Seconds, integrated on `delta` (see the freezing note above).
 * @param phase  0..1, constant per character. Two characters with the same
 *               phase blink in lockstep, which on a crowded pavement is the one
 *               failure mode that looks obviously wrong — see `blinkPhase`.
 */
export function blinkLid(clock: number, phase: number): number {
  if (override !== null) return override;
  const t = clock + phase * PERIOD;
  const index = Math.floor(t / PERIOD);
  const local = t - index * PERIOD;
  const double = hash01(index ^ 0x5bf03635) > DOUBLE_THRESHOLD;
  const span = double ? SPAN * 2 + DOUBLE_GAP : SPAN;
  // The whole blink must land inside the window, or a blink clipped by the
  // window edge would snap the lid open mid-close.
  const start = hash01(index) * (PERIOD - span);

  let u = local - start;
  if (u < 0) return 1;
  if (double && u >= SPAN + DOUBLE_GAP) u -= SPAN + DOUBLE_GAP;
  return lidAt(u);
}

/**
 * A stable 0..1 phase from any integer identity (a rig seed, an agent index, a
 * fleet slot). Golden-ratio stride: consecutive ids land maximally far apart,
 * so neighbours on a pavement — who are almost always consecutive ids — are the
 * pairs least likely to blink together.
 */
export function blinkPhase(id: number): number {
  return ((id * 0.6180339887498949) % 1 + 1) % 1;
}
