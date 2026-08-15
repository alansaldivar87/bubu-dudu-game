/**
 * The opening shot — use case A of the owner's two-intro brief (2026-08-14):
 *
 *   "start the scenes from dark to clarity in slow motion using ease, so the
 *    camera also is going from behind above to a close up to the back of the
 *    user in a reasonable distance. While this is happening, the beautiful
 *    beary name in 3D ... with the name of the city."
 *
 * Three things eased against one clock, so they read as one move:
 *
 *   * the curtain, dark → clear (`PlaceTitles.setIntroVeil`),
 *   * the camera arm, high-and-wide → the normal chase arm (`CameraRig.setArm`),
 *   * the town's name, up in big 3D letters (`PlaceTitles.announce(_, 'grand')`).
 *
 * WHERE IT ENDS is not a number in this file. `begin()` reads the rig's LIVE
 * radius and pitch and eases to exactly those, so the last cinematic frame and
 * the first played frame are the same camera — no pop, and no cinematic constant
 * to keep in step with the rig's default offset.
 *
 * THE HARNESS. A dark curtain over the canvas would be photographed by
 * `canvas.screenshot()` and read as a blank canvas, failing the CLAUDE.md
 * verification contract for reasons that have nothing to do with the change
 * under test. Three defences, all of them real rather than a special case:
 *   * `intro` is published on `__THREE_GAME_DIAGNOSTICS__`, and both the
 *     inspector and the Playwright specs wait for `intro.active === false`;
 *   * every mutating test hook calls `finish()` first, so a capture that jumps
 *     state never races the timeline;
 *   * `?intro=off` skips it outright.
 *
 * ACCESSIBILITY. Calm mode (OS `prefers-reduced-motion` OR the in-game Motion
 * setting) drops the dolly and the blur entirely and plays a short cross-fade:
 * a 3.8 s camera flight is exactly the vestibular trigger GAME_DESIGN §12.7
 * exists to remove. The card still shows — that is information, not motion.
 */

import * as THREE from 'three';
import type { CameraRig } from './CameraRig';
import type { PlaceTitles } from './PlaceTitles';
import type { Place } from '../world/places';

/**
 * Seconds of camera flight.
 *
 * "Slow motion" as asked, bounded by the patience of a five-year-old who wants
 * to move: 3.8 s is long enough to read as a reveal and short enough that the
 * first touch of the stick is not fighting a cinematic. Any input ends it early.
 */
const DOLLY_SECONDS = 3.8;

/** How long the screen stays fully dark before the reveal starts. */
const DARK_HOLD = 0.35;
/** Seconds of dark → clarity, after the hold. */
const REVEAL_SECONDS = 2.4;

/** When the title card starts, seconds in. Late enough that it lands on a lit town. */
const CARD_AT = 0.8;

/**
 * How much wider the opening arm is than the arm it lands on.
 *
 * 1.6 x the default 19.0 is 30.4 — just inside the rig's own 32 ceiling, so the
 * shot is the widest a player could ever zoom to and not one unit wider.
 */
const ARM_SPREAD = 1.6;
/** Opening elevation. High enough to see the boulevard grid, under the rig's 72° cap. */
const START_PITCH = THREE.MathUtils.degToRad(58);

/** Calm-mode reveal: a cross-fade, no flight, no blur. */
const CALM_REVEAL = 0.4;
const CALM_TOTAL = 2.6;

/** Blur under the curtain at full dark, CSS pixels. Softens the world into focus. */
const CURTAIN_BLUR_PX = 14;

export type IntroPhase = 'waiting' | 'playing' | 'done';

export interface IntroDiagnostics {
  /** True until the curtain is gone and the camera has landed. */
  active: boolean;
  phase: IntroPhase;
  /** Seconds into the flight. 0 while waiting for the world to finish streaming. */
  t: number;
}

export interface IntroDeps {
  readonly rig: CameraRig;
  readonly titles: PlaceTitles;
  /** Where the camera should be looking while the arm eases — the player. */
  readonly target: () => THREE.Vector3;
  /** The card to show: town name over the region the player spawned in. */
  readonly place: () => Place;
}

export class IntroSequence {
  private phase: IntroPhase;
  private t = 0;
  private cardShown = false;
  /** Seconds spent waiting for `world.ready`, so a slow clone still opens. */
  private waited = 0;
  private startRadius = 0;
  private startPitch = START_PITCH;
  private endRadius = 0;
  private endPitch = 0;
  /** True once the chase arm has been latched — see `begin()`. */
  private landedArm = false;
  private reducedMotion = false;
  private readonly skip = () => this.finish();

  /**
   * How long the curtain will wait for the world before starting anyway.
   *
   * The town streams 165 GLBs; opening on a half-built world would reveal props
   * popping in, which is the thing the curtain exists to hide. But a cold cache
   * on a slow machine must never leave a child looking at a dark screen, so the
   * wait is capped and the reveal starts regardless.
   */
  private static readonly MAX_WAIT = 2.5;

  constructor(private readonly deps: IntroDeps, enabled: boolean) {
    this.phase = enabled ? 'waiting' : 'done';
    if (enabled) {
      this.deps.titles.setIntroVeil(1, CURTAIN_BLUR_PX);
      // Any deliberate input ends the shot. A five-year-old who has already
      // grabbed the stick is telling you she is done watching.
      window.addEventListener('pointerdown', this.skip, { passive: true });
      window.addEventListener('keydown', this.skip, { passive: true });
    }
  }

  get active(): boolean {
    return this.phase !== 'done';
  }

  get diagnostics(): IntroDiagnostics {
    return { active: this.active, phase: this.phase, t: Number(this.t.toFixed(3)) };
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
  }

  /**
   * Start the flight. Called once the world has finished streaming (or once the
   * wait cap expires), never from the constructor: the camera has to be planted
   * at the wide vantage on the SAME frame the reveal starts, and at construction
   * the player has not been placed yet.
   */
  private begin(): void {
    this.phase = 'playing';
    this.t = 0;
    // LATCHED on the first flight, not re-read on every one. `begin()` reads the
    // arm the game booted with, but a replay reads whatever the last flight left
    // behind — and a replay mid-flight reads a wide arm, so the spread compounds
    // (measured: a restart at t≈0.4 asked for radius 48, clamped to the rig's 32
    // ceiling, and would then have "landed" the chase arm at 30 instead of 19).
    if (!this.landedArm) {
      this.endRadius = this.deps.rig.zoomRadius;
      this.endPitch = this.deps.rig.pitchAngle;
      this.landedArm = true;
    }
    this.startRadius = this.endRadius * ARM_SPREAD;
    this.startPitch = START_PITCH;
    if (!this.reducedMotion) {
      this.deps.rig.setArm(this.startRadius, this.startPitch);
      // Plant it: without the snap the rig would spend the first second of the
      // shot lag-crawling out to the wide arm, which reads as a mistake.
      this.deps.rig.snapTo(this.deps.target());
    }
  }

  /** One unpaused frame. Returns nothing — every effect lands on rig or titles. */
  update(delta: number, worldReady: boolean): void {
    if (this.phase === 'done') return;

    if (this.phase === 'waiting') {
      this.waited += delta;
      if (!worldReady && this.waited < IntroSequence.MAX_WAIT) return;
      this.begin();
    }

    this.t += delta;
    if (this.reducedMotion) {
      this.updateCalm();
      return;
    }

    // Curtain: hold dark, then ease to clarity. The blur rides the same curve,
    // so the town resolves rather than simply brightening.
    const reveal = clamp01((this.t - DARK_HOLD) / REVEAL_SECONDS);
    const darkness = 1 - easeOutCubic(reveal);
    this.deps.titles.setIntroVeil(darkness, darkness * CURTAIN_BLUR_PX);

    // Camera: high and behind → the normal over-the-shoulder distance.
    // easeInOutCubic, so it neither starts nor stops abruptly.
    const flight = clamp01(this.t / DOLLY_SECONDS);
    const eased = easeInOutCubic(flight);
    this.deps.rig.setArm(
      THREE.MathUtils.lerp(this.startRadius, this.endRadius, eased),
      THREE.MathUtils.lerp(this.startPitch, this.endPitch, eased),
    );

    if (!this.cardShown && this.t >= CARD_AT) {
      this.cardShown = true;
      this.deps.titles.announce(this.deps.place(), 'grand');
    }

    // The card outlasts the flight; the shot is over when both are.
    if (this.t >= Math.max(DOLLY_SECONDS, CARD_AT + 3.8)) this.finish();
  }

  /** Calm mode: cross-fade only. No flight, no blur, no scale. */
  private updateCalm(): void {
    const darkness = 1 - clamp01(this.t / CALM_REVEAL);
    this.deps.titles.setIntroVeil(darkness, 0);
    if (!this.cardShown) {
      this.cardShown = true;
      this.deps.titles.announce(this.deps.place(), 'grand');
    }
    if (this.t >= CALM_TOTAL) this.finish();
  }

  /**
   * End the shot NOW, at its destination — not wherever it happened to be.
   *
   * Called by a skip, by every mutating test hook, and by the timeline itself.
   * Idempotent, because all three can happen on the same frame.
   */
  finish(): void {
    if (this.phase === 'done') return;
    const wasPlaying = this.phase === 'playing';
    this.phase = 'done';
    this.deps.titles.setIntroVeil(0, 0);
    this.deps.titles.clear();
    // Land the arm exactly where the flight was headed. `waiting` never touched
    // it, so there is nothing to restore in that case.
    if (wasPlaying && !this.reducedMotion) {
      this.deps.rig.setArm(this.endRadius, this.endPitch);
      this.deps.rig.snapTo(this.deps.target());
    }
    this.dispose();
  }

  /** Replay from the top — the `intro` capture state, and a future "watch again". */
  restart(): void {
    this.dispose();
    this.phase = 'waiting';
    this.t = 0;
    this.waited = IntroSequence.MAX_WAIT; // the world is already up; do not wait again
    this.cardShown = false;
    this.deps.titles.setIntroVeil(1, this.reducedMotion ? 0 : CURTAIN_BLUR_PX);
    window.addEventListener('pointerdown', this.skip, { passive: true });
    window.addEventListener('keydown', this.skip, { passive: true });
  }

  /**
   * Replay, then jump straight to `seconds` in and stop there — the capture path.
   *
   * Runs the REAL timeline in one step rather than posing the curtain and the arm
   * by hand: every value below is computed from `this.t` absolutely, so a single
   * large delta lands on exactly the frame a 60 fps run would reach at that
   * moment. A hand-posed capture state would be a second implementation of the
   * shot, free to drift from the one players see.
   */
  scrub(seconds: number): void {
    this.restart();
    this.update(seconds, true);
  }

  dispose(): void {
    window.removeEventListener('pointerdown', this.skip);
    window.removeEventListener('keydown', this.skip);
  }
}

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/** Slow out of the wide shot, slow into the chase arm, moving through the middle. */
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
