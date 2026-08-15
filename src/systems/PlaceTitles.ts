/**
 * Place titles — the two title cards, and the scene transitions that carry them.
 *
 * Owner brief (Alan, 2026-08-14), two deliberately different intros:
 *
 *   A. **The opening shot.** Dark to clarity, slow, eased, while the camera flies
 *      from high-and-behind down to the normal chase distance, with the town's
 *      name up in big 3D letters. That timeline lives in `IntroSequence.ts`; the
 *      curtain and the card it drives live here.
 *
 *   B. **Walking into a building.** *No* darkness — the whole scene blurs in, a
 *      smaller card fades up carrying the building's name AND what it is for,
 *      then card and blur go out together. Walking back out does the same.
 *
 * And between them, the everyday one: arriving in a named region pops that
 * region's name, no blur, no dark.
 *
 * WHY THE TIMELINES ARE DRIVEN PER FRAME, not by CSS transitions: the opening
 * card has to stay in lockstep with a camera move that is eased in TypeScript,
 * and every one of these states has to be reachable and *freezable* by
 * `setState` for a capture (CLAUDE.md — no silent no-op hooks, no flaky
 * baselines). A CSS transition cannot be paused at 60 % for a screenshot; a
 * number multiplied by a delta can.
 *
 * WHY `backdrop-filter` FOR THE SCENE BLUR: it blurs everything already painted
 * underneath — the WebGL canvas included — for the cost of one composited layer.
 * A three.js post pass would put a full-screen blur into the render budget for
 * the two seconds a year it is on screen.
 *
 * ART_BIBLE §6.1: the curtain's darkest value is Espresso #332621. #000000 is
 * banned, so "dark" here is a warm brown-black, not a black screen.
 */

import { regionAt, venuePlace, type Place } from '../world/places';
import type { VenueSpec } from '../world/VenueCatalogue';

/** Which card: the opening establishing shot, a region pop, or a building. */
export type TitleVariant = 'grand' | 'region' | 'venue';

interface Timing {
  readonly in: number;
  readonly hold: number;
  readonly out: number;
}

/**
 * Card timings, seconds.
 *
 * `grand` is slow on purpose — it is the establishing shot and it plays under a
 * 3.8 s camera move. `venue` is the fastest: she pushed a door open and wants to
 * be in the shop, so the card must be gone before it becomes an obstacle.
 */
const TIMING: Readonly<Record<TitleVariant, Timing>> = {
  grand: { in: 0.9, hold: 2.0, out: 0.9 },
  region: { in: 0.5, hold: 2.2, out: 0.6 },
  venue: { in: 0.45, hold: 1.5, out: 0.55 },
};

/**
 * Peak scene blur for a doorway transition, CSS pixels.
 *
 * 7 is "little blur" as asked: the world stays completely readable through it —
 * you can still see where you are walking — it just stops competing with the
 * card. Past ~12 it reads as a loading screen and a child stops moving.
 */
const SCENE_BLUR_PX = 7;
/** How blurred a card is at the start of its own fade. Blur in, blur out. */
const CARD_BLUR_PX = 14;
/** How far a card drifts up as it lands, CSS pixels. Not applied in calm mode. */
const CARD_LIFT_PX = 20;

/**
 * How long a new place has to hold before it is announced, seconds.
 *
 * Region edges are lines on a map and a player walking one gets an announcement
 * per step without this. 0.3 is under the reaction time of anyone who meant to
 * cross, and long enough that clipping a corner says nothing.
 */
const STABLE_SECONDS = 0.3;

/**
 * Minimum seconds before the SAME place will announce itself again.
 *
 * Not a global cooldown — walking bakery → street → bakery should announce the
 * street. It is per place, so pacing back and forth over one boundary goes
 * quiet while genuinely new arrivals never do.
 */
const REPEAT_COOLDOWN = 30;

/** What the watcher is looking at this frame. */
export interface PlaceContext {
  readonly x: number;
  readonly z: number;
  /** The venue whose shop floor the player is standing on, or null outdoors. */
  readonly venue: VenueSpec | null;
}

export interface PlaceTitlesDiagnostics {
  /** Id of the card on screen, or null when nothing is showing. */
  showing: string | null;
  variant: TitleVariant | null;
  /** Card opacity, 0..1. A capture asserts this instead of reading pixels. */
  weight: number;
  /** Live scene blur in CSS pixels — 0 whenever the world is unblurred. */
  sceneBlur: number;
  /** The place the player is actually in, announced or not. */
  here: string;
  /** True while a card is pinned open by `hold()` for a capture. */
  held: boolean;
}

/**
 * Owns the title DOM and every timeline that drives it. One instance, mounted
 * into `#cinema-root` at construction (same self-mounting contract as
 * `SettingsPanel` / `MapOverlay`).
 */
export class PlaceTitles {
  private readonly root: HTMLElement;
  private readonly darkEl: HTMLElement;
  private readonly blurEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly innerEl: HTMLElement;
  private readonly iconEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;

  // --- Cue state ---
  private cue: Place | null = null;
  private variant: TitleVariant | null = null;
  private cueBlurs = false;
  private cueElapsed = 0;
  private weight = 0;
  private held = false;

  // --- Watcher state ---
  private currentId = '';
  private candidateId = '';
  private candidateAge = 0;
  private wasIndoors = false;
  /** Monotonic system time for the cooldown table. Never `Date.now()` (determinism). */
  private clock = 0;
  private readonly lastAnnounced = new Map<string, number>();

  // --- Applied-to-DOM cache, so a still frame does no style writes ---
  private appliedWeight = -1;
  private appliedBlur = -1;
  private appliedDark = -1;
  private introDark = 0;
  private introBlur = 0;

  private reducedMotion = false;

  constructor(host: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'cinema';

    // Two separate veils: the opening curtain is dark, the doorway veil is only
    // ever blur. They are never both on in a real session, but keeping them
    // apart means neither timeline has to know about the other's look.
    this.blurEl = document.createElement('div');
    this.blurEl.className = 'cinema-blur';
    this.blurEl.setAttribute('aria-hidden', 'true');

    this.darkEl = document.createElement('div');
    this.darkEl.className = 'cinema-dark';
    this.darkEl.setAttribute('aria-hidden', 'true');

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'place-card';
    // A live region, not aria-hidden: the name of the place you just walked into
    // is information, and a screen reader should get it the same way the eye does.
    this.cardEl.setAttribute('role', 'status');
    this.cardEl.setAttribute('aria-live', 'polite');

    this.innerEl = document.createElement('div');
    this.innerEl.className = 'place-card-inner';

    this.iconEl = document.createElement('span');
    this.iconEl.className = 'place-icon';
    // The glyph is decoration; the words next to it carry the meaning.
    this.iconEl.setAttribute('aria-hidden', 'true');

    this.titleEl = document.createElement('h1');
    this.titleEl.className = 'place-title';

    this.subEl = document.createElement('h2');
    this.subEl.className = 'place-sub';

    this.innerEl.append(this.iconEl, this.titleEl, this.subEl);
    this.cardEl.append(this.innerEl);
    this.root.append(this.blurEl, this.darkEl, this.cardEl);
    host.append(this.root);
    this.applyStyles();
  }

  /** Calm mode drops the blur and the lift; the cross-fade stays (§9). */
  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    this.applyStyles();
  }

  /** Opening-curtain control, owned by `IntroSequence`. Darkness and blur, 0..1. */
  setIntroVeil(darkness: number, blur: number): void {
    this.introDark = darkness;
    this.introBlur = blur;
    this.applyStyles();
  }

  /**
   * Start a card. Replaces whatever is on screen — a second arrival always wins,
   * because the card that matters is the one describing where you are NOW.
   */
  announce(place: Place, variant: TitleVariant, sceneBlur = false): void {
    this.cue = place;
    this.variant = variant;
    this.cueBlurs = sceneBlur;
    this.cueElapsed = 0;
    this.held = false;
    this.weight = 0;
    this.lastAnnounced.set(place.id, this.clock);
    this.iconEl.textContent = place.icon;
    this.titleEl.textContent = place.title;
    this.subEl.textContent = place.subtitle;
    this.cardEl.dataset.variant = variant;
    this.applyStyles();
  }

  /**
   * Pin a card fully open, with no timeline running.
   *
   * The capture path: `setState('title:region')` shows the card and the very
   * next frame is photographed, so the card has to be at full weight NOW and has
   * to stay there while the simulation is paused. Without this the harness would
   * be racing a 0.5 s fade.
   */
  hold(place: Place, variant: TitleVariant, sceneBlur = false): void {
    this.announce(place, variant, sceneBlur);
    this.held = true;
    this.weight = 1;
    this.applyStyles();
  }

  /** Take everything down immediately (skip, reset, dispose). */
  clear(): void {
    this.cue = null;
    this.variant = null;
    this.cueBlurs = false;
    this.held = false;
    this.weight = 0;
    this.cueElapsed = 0;
    this.applyStyles();
  }

  /**
   * Adopt a location WITHOUT announcing it.
   *
   * Teleports use this. A `setState`/`teleport` jump is not an arrival the
   * player made, and announcing on one would drop a title card into every
   * existing venue and vantage baseline. Fast travel, when it lands, should call
   * `announceHere()` instead — that IS an arrival.
   */
  sync(ctx: PlaceContext): void {
    this.currentId = this.placeOf(ctx).place.id;
    this.wasIndoors = ctx.venue !== null;
    this.candidateId = '';
    this.candidateAge = 0;
  }

  /** Announce wherever the player is standing right now (fast travel, respawn). */
  announceHere(ctx: PlaceContext): void {
    const { place, venue } = this.placeOf(ctx);
    this.currentId = place.id;
    this.wasIndoors = venue;
    this.announce(place, venue ? 'venue' : 'region', venue);
  }

  /** The place the player is standing in this instant, announced or not. */
  placeAt(ctx: PlaceContext): Place {
    return this.placeOf(ctx).place;
  }

  /**
   * One frame. Runs the live card's timeline and watches for arrivals.
   *
   * Called only on unpaused frames, which is what makes `hold()` work: a paused
   * capture never advances a timeline, so a pinned card stays pinned.
   */
  update(delta: number, ctx: PlaceContext): void {
    this.clock += delta;
    if (!this.held) {
      this.advanceCue(delta);
      this.watch(delta, ctx);
    }
    this.applyStyles();
  }

  get diagnostics(): PlaceTitlesDiagnostics {
    return {
      showing: this.cue?.id ?? null,
      variant: this.variant,
      weight: Number(this.weight.toFixed(3)),
      sceneBlur: Number(this.sceneBlurPx().toFixed(2)),
      here: this.currentId,
      held: this.held,
    };
  }

  dispose(): void {
    this.root.remove();
  }

  // --- internals ----------------------------------------------------------

  private placeOf(ctx: PlaceContext): { place: Place; venue: boolean } {
    return ctx.venue
      ? { place: venuePlace(ctx.venue), venue: true }
      : { place: regionAt(ctx.x, ctx.z), venue: false };
  }

  /**
   * Arrival detection.
   *
   * A doorway is an arrival even when the region either side is the same, so the
   * indoor/outdoor edge is tested separately from the place id: stepping out of
   * the bakery back onto Boba Boulevard has to blur and re-announce Downtown,
   * which is exactly what the owner asked for ("coming outside should do this").
   */
  private watch(delta: number, ctx: PlaceContext): void {
    const { place, venue } = this.placeOf(ctx);
    if (place.id === this.currentId) {
      this.candidateId = '';
      this.candidateAge = 0;
      return;
    }

    if (place.id !== this.candidateId) {
      this.candidateId = place.id;
      this.candidateAge = 0;
      return;
    }

    this.candidateAge += delta;
    if (this.candidateAge < STABLE_SECONDS) return;

    const crossedDoor = venue || this.wasIndoors;
    this.currentId = place.id;
    this.wasIndoors = venue;
    this.candidateId = '';
    this.candidateAge = 0;

    const last = this.lastAnnounced.get(place.id);
    if (last !== undefined && this.clock - last < REPEAT_COOLDOWN) return;
    // Doorways blur the whole scene; open-air region changes never do.
    this.announce(place, venue ? 'venue' : 'region', crossedDoor);
  }

  private advanceCue(delta: number): void {
    if (!this.cue || !this.variant) return;
    const timing = TIMING[this.variant];
    this.cueElapsed += delta;
    const total = timing.in + timing.hold + timing.out;
    if (this.cueElapsed >= total) {
      this.clear();
      return;
    }
    if (this.cueElapsed < timing.in) {
      this.weight = easeOutCubic(this.cueElapsed / timing.in);
    } else if (this.cueElapsed < timing.in + timing.hold) {
      this.weight = 1;
    } else {
      const t = (this.cueElapsed - timing.in - timing.hold) / timing.out;
      this.weight = 1 - easeInCubic(t);
    }
  }

  /**
   * Scene blur, in CSS pixels — the max of the two sources.
   *
   * The doorway veil follows the card exactly ("blur in with fading title, then
   * blur out title"), so the world softens as the name arrives and sharpens as
   * it leaves. Calm mode zeroes it: a blurred world is a vestibular trigger and
   * §12.7 says no.
   */
  private sceneBlurPx(): number {
    if (this.reducedMotion) return 0;
    const cue = this.cueBlurs ? this.weight * SCENE_BLUR_PX : 0;
    return Math.max(cue, this.introBlur);
  }

  /**
   * Push state into the DOM, skipping writes that would not change anything.
   *
   * Every value below is a compositor-only property (opacity / filter /
   * transform), so a card fading up costs no layout and no paint of the page —
   * which matters because this runs on the same frames as the render loop.
   */
  private applyStyles(): void {
    const blur = this.sceneBlurPx();
    if (blur !== this.appliedBlur) {
      this.appliedBlur = blur;
      this.blurEl.classList.toggle('is-on', blur > 0.05);
      this.blurEl.style.setProperty('--scene-blur', `${blur.toFixed(2)}px`);
    }

    if (this.introDark !== this.appliedDark) {
      this.appliedDark = this.introDark;
      this.darkEl.classList.toggle('is-on', this.introDark > 0.002);
      this.darkEl.style.opacity = this.introDark.toFixed(3);
    }

    if (this.weight === this.appliedWeight) return;
    this.appliedWeight = this.weight;
    const w = this.weight;
    this.cardEl.classList.toggle('is-on', w > 0.002);
    this.cardEl.style.opacity = w.toFixed(3);
    if (this.reducedMotion) {
      // Calm mode: the card still cross-fades (that is feedback, not motion),
      // but it does not blur, lift or scale.
      this.innerEl.style.filter = '';
      this.innerEl.style.transform = '';
      return;
    }
    const rest = 1 - w;
    this.innerEl.style.filter = `blur(${(rest * CARD_BLUR_PX).toFixed(2)}px)`;
    this.innerEl.style.transform =
      `translate3d(0, ${(rest * CARD_LIFT_PX).toFixed(2)}px, 0) scale(${(0.94 + 0.06 * w).toFixed(4)})`;
  }
}

/** Lands softly — the card decelerates into place. */
function easeOutCubic(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return 1 - (1 - clamped) ** 3;
}

/** Leaves the way it came: slow first, then gone. */
function easeInCubic(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return clamped ** 3;
}
