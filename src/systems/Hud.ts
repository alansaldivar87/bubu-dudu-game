/**
 * The HUD — deliberately three things and nothing else.
 *
 *   vitals     hearts + the coin chip
 *   objective  one icon, one short line, and progress PIPS (not a score)
 *   tools      Map and Menu, owned by Game/SettingsPanel, not by this class
 *
 * What is gone, on purpose: the "Relays 0/8" counter and the 00:00 timer.
 * GAME_DESIGN §5 bans scores and timers from the HUD outright for this
 * audience — a timer turns a toy into a test, and the previous HUD had both.
 * Objective progress survives as countable dots, which is a "how far along am
 * I" readout rather than a "how good are you" one.
 *
 * Dependency-free by design: no framework, no DOM library, no imports. It owns
 * exactly the elements listed in `SELECTORS` and throws loudly if any of them
 * is missing, because a HUD that silently renders nothing produces a passing
 * build and a broken game.
 */

/* ---------------------------------------------------------------------------
   The currency, in ONE place.
   ---------------------------------------------------------------------------
   Named **Bearo** by Alan (2026-08-13), superseding the "Petals" working name
   in GAME_DESIGN §6. The name and the icon are data: rename the currency by
   editing this object and nothing else in the codebase changes. The HUD never
   hard-codes either string. `id` is deliberately NOT the display name — save
   files and shop data key off `id`, so renaming the currency again never
   invalidates a save.
--------------------------------------------------------------------------- */
export type CurrencySpec = {
  /** Stable id for save files and shop data. Does NOT change when the name does. */
  readonly id: string;
  /** Plural name, shown beside the count when there is room. */
  readonly label: string;
  /** Short form for tight layouts. */
  readonly short: string;
  /**
   * Inline SVG, drawn from the ART_BIBLE §6 palette. Inline because an external
   * icon file is a 404 risk and the canvas inspector gates on zero console
   * errors — and because a themeable SVG can never render as tofu.
   */
  readonly icon: string;
};

const COIN_ICON = `
<svg viewBox="0 0 32 32" focusable="false" aria-hidden="true">
  <g stroke="#332621" stroke-width="2" stroke-linejoin="round">
    <circle cx="9" cy="9" r="4.6" fill="#C89878" />
    <circle cx="23" cy="9" r="4.6" fill="#C89878" />
    <circle cx="16" cy="17.5" r="12" fill="#FFD866" />
    <circle cx="16" cy="17.5" r="8.6" fill="none" stroke="#F2B77E" />
  </g>
  <ellipse cx="16" cy="20.5" rx="5" ry="3.6" fill="#FFF8F0" stroke="#332621" stroke-width="1.6" />
  <circle cx="12.3" cy="15.6" r="1.5" fill="#332621" />
  <circle cx="19.7" cy="15.6" r="1.5" fill="#332621" />
  <ellipse cx="16" cy="19.2" rx="1.9" ry="1.4" fill="#332621" />
</svg>`;

/** Rename the currency here. Nothing else reads a currency string. */
export const CURRENCY: CurrencySpec = {
  id: 'bearcoin',
  label: 'Bearo',
  short: 'Bearo',
  icon: COIN_ICON,
};

const HEART_ICON = `
<svg viewBox="0 0 24 23" focusable="false" aria-hidden="true">
  <path class="heart-body"
    d="M12 21.2C12 21.2 2.6 14.8 2.6 8.9 2.6 5.3 5.4 2.9 8.5 2.9c2 0 3.1 1 3.5 1.9.4-.9 1.5-1.9 3.5-1.9 3.1 0 5.9 2.4 5.9 6 0 5.9-9.4 12.3-9.4 12.3z" />
  <ellipse class="heart-shine" cx="8.4" cy="8.2" rx="1.9" ry="1.3" transform="rotate(-28 8.4 8.2)" />
</svg>`;

/**
 * A hug — one remaining companion rescue. The other bear's paws around a
 * heart; spent hugs go hollow and dashed, exactly like an empty heart, so the
 * two vitals rows are read the same way.
 */
const HUG_ICON = `
<svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
  <path class="hug-body"
    d="M12 20.4c0 0-7.7-5.2-7.7-10.1 0-3 2.3-4.9 4.8-4.9 1.6 0 2.5.8 2.9 1.6.4-.8 1.3-1.6 2.9-1.6 2.5 0 4.8 1.9 4.8 4.9 0 4.9-7.7 10.1-7.7 10.1z" />
  <circle class="hug-paw" cx="4.4" cy="15.6" r="2.5" />
  <circle class="hug-paw" cx="19.6" cy="15.6" r="2.5" />
</svg>`;

/** Everything this class owns. Nothing else in the app may write these nodes. */
const SELECTORS = {
  hearts: '#hud-hearts',
  rescues: '#hud-rescues',
  coinIcon: '#coin-icon',
  coinCount: '#coin-count',
  coinLabel: '#coin-label',
  objectiveIcon: '#objective-icon',
  objectiveText: '#objective-text',
  objectivePips: '#objective-pips',
} as const;

/** Above this many steps, pips become a "x of y" pair of numbers instead. */
const MAX_PIPS = 12;

export class Hud {
  private readonly heartsRow = Hud.require(SELECTORS.hearts);
  private readonly rescuesRow = Hud.require(SELECTORS.rescues);
  private readonly coinIcon = Hud.require(SELECTORS.coinIcon);
  private readonly coinCount = Hud.require(SELECTORS.coinCount);
  private readonly coinLabel = Hud.require(SELECTORS.coinLabel);
  private readonly objectiveIcon = Hud.require(SELECTORS.objectiveIcon);
  private readonly objectiveText = Hud.require(SELECTORS.objectiveText);
  private readonly objectivePips = Hud.require(SELECTORS.objectivePips);

  private hearts: HTMLElement[] = [];
  private coins = 0;
  private dimmed = false;
  private down = false;

  /**
   * Last values actually written to the DOM. `Game.update` calls this class
   * every frame, and `setProgress` rebuilds its pip elements — without these
   * guards that is a full DOM teardown 60 times a second for a readout that
   * changes maybe eight times a level. Every setter below is a no-op when
   * nothing changed.
   */
  private lastCoins = -1;
  private lastHearts = '';
  private lastRescues = '';
  private lastProgress = '';
  private lastObjective = '';

  constructor() {
    this.coinIcon.innerHTML = CURRENCY.icon;
    this.coinLabel.textContent = CURRENCY.label;
    this.setCoins(0);
  }

  /* -- life ------------------------------------------------------------- */

  /**
   * Hearts — real life, and she really can lose them.
   *
   * OWNER DECISION (Alan, 2026-08-13), amending GAME_DESIGN §0/§12.4, which
   * previously banned health bars and losing outright: hearts are lives.
   * Enemies out in the woods take one by hitting or by jumping on her. What
   * makes it age-appropriate is the FAILURE state, not the absence of one —
   * running out means Bubu sits down and cries, and the other bear runs over,
   * cheers her up and hugs her back to full (`setDown`, `setRescues`). Only
   * once the companion's rescues are spent does she wake up at home downtown,
   * dream-transition style. There is no game over and nothing is ever lost.
   *
   * `max === 0` hides the row, for cutscenes and safe districts where nothing
   * can hurt her. An empty heart is drawn hollow with a DASHED outline and
   * loses its shine dot, so full vs. empty survives greyscale and every
   * colour-vision type — never colour alone (§12.7).
   */
  setHearts(current: number, max: number): void {
    const total = Math.max(0, Math.floor(max));
    const filled = Math.min(total, Math.max(0, Math.floor(current)));

    const key = `${filled}/${total}`;
    if (key === this.lastHearts) return;
    this.lastHearts = key;

    this.heartsRow.hidden = total === 0;
    if (total === 0) {
      this.heartsRow.replaceChildren();
      this.hearts = [];
      return;
    }

    if (this.hearts.length !== total) {
      const built: HTMLElement[] = [];
      for (let index = 0; index < total; index += 1) {
        const heart = document.createElement('span');
        heart.className = 'heart';
        heart.innerHTML = HEART_ICON;
        built.push(heart);
      }
      this.heartsRow.replaceChildren(...built);
      this.hearts = built;
    }

    for (let index = 0; index < this.hearts.length; index += 1) {
      this.hearts[index].classList.toggle('is-empty', index >= filled);
    }
    this.heartsRow.setAttribute('aria-label', `${filled} of ${total} hearts`);
  }

  /**
   * Hugs left — how many times the companion can still pick her up before she
   * wakes up back home. Drawn as paw pips rather than a number so it reads
   * without literacy, and kept next to the hearts because the two are one
   * story: hearts are "right now", hugs are "how many more chances".
   *
   * `max === 0` hides the chip, which is the right default anywhere hearts are
   * also hidden.
   */
  setRescues(remaining: number, max: number): void {
    const total = Math.max(0, Math.floor(max));
    const left = Math.min(total, Math.max(0, Math.floor(remaining)));

    const key = `${left}/${total}`;
    if (key === this.lastRescues) return;
    this.lastRescues = key;

    this.rescuesRow.hidden = total === 0;
    if (total === 0) {
      this.rescuesRow.replaceChildren();
      return;
    }

    const pips: HTMLElement[] = [];
    for (let index = 0; index < total; index += 1) {
      const pip = document.createElement('span');
      pip.className = index < left ? 'hug' : 'hug is-spent';
      pip.innerHTML = HUG_ICON;
      pips.push(pip);
    }
    this.rescuesRow.replaceChildren(...pips);
    this.rescuesRow.setAttribute('aria-label', `${left} of ${total} hugs left`);
  }

  /**
   * She is out of hearts and sitting down crying, waiting to be hugged. The
   * class is on <html> so the whole UI can soften at once — this is the one
   * moment the game is asking the player to wait rather than act, and the
   * controls should visibly stop demanding input.
   *
   * Idempotent; safe to call every frame.
   */
  setDown(down: boolean): void {
    if (down === this.down) return;
    this.down = down;
    document.documentElement.classList.toggle('is-down', down);
    if (down) this.setObjective('🫂', 'Wait for a hug!');
  }

  get isDown(): boolean {
    return this.down;
  }

  /**
   * A heart just came off. Shakes the row rather than flashing it red: red
   * flash reads as punishment, and this needs to read as "ouch, careful".
   */
  flashHurt(): void {
    if (Hud.reducedMotion()) return;
    this.heartsRow.animate(
      [
        { transform: 'translateX(0)' },
        { transform: 'translateX(-4px)' },
        { transform: 'translateX(3px)' },
        { transform: 'translateX(0)' },
      ],
      { duration: 280, easing: 'ease-out' },
    );
  }

  /** The companion's hug landed and hearts came back. */
  flashHeal(): void {
    if (Hud.reducedMotion()) return;
    this.heartsRow.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.22)' },
        { transform: 'scale(1)' },
      ],
      { duration: 420, easing: 'ease-out' },
    );
  }

  /* -- currency --------------------------------------------------------- */

  /** Absolute count. Clamped at zero — the player can never owe the bank. */
  setCoins(count: number): void {
    this.coins = Math.max(0, Math.floor(count));
    if (this.coins === this.lastCoins) return;
    this.lastCoins = this.coins;
    this.coinCount.textContent = String(this.coins);
    this.coinLabel.textContent = CURRENCY.label;
    this.coinCount.setAttribute('aria-label', `${this.coins} ${CURRENCY.label}`);
  }

  /** Convenience for pickups: adds and returns the new total. */
  addCoins(delta: number): number {
    this.setCoins(this.coins + delta);
    this.flashCoins();
    return this.coins;
  }

  /* -- objective -------------------------------------------------------- */

  /**
   * The icon-first status line. The icon is the message; the words are the
   * subtitle. Callers must always pass an icon — `setStatus` exists only as a
   * migration shim and keeps whichever icon is already showing.
   */
  setObjective(icon: string, text: string): void {
    const key = `${icon} ${text}`;
    if (key === this.lastObjective) return;
    this.lastObjective = key;
    this.objectiveIcon.textContent = icon;
    this.objectiveText.textContent = text;
  }

  /** Text-only update. Prefer `setObjective`; nothing may be text alone (§0). */
  setStatus(text: string): void {
    this.objectiveText.textContent = text;
    // Keep the memo honest: writing the text behind setObjective's back would
    // otherwise let a later setObjective() with the previous values no-op and
    // leave this status string stranded on screen.
    this.lastObjective = `${this.objectiveIcon.textContent ?? ''} ${text}`;
  }

  /**
   * Objective progress as countable dots — "three flowers found, five to go".
   * `total === 0` hides the row. Above `MAX_PIPS` the dots would stop being
   * countable at a glance, so it degrades to a two-number pair.
   */
  setProgress(done: number, total: number): void {
    const steps = Math.max(0, Math.floor(total));
    const complete = Math.min(steps, Math.max(0, Math.floor(done)));

    const key = `${complete}/${steps}`;
    if (key === this.lastProgress) return;
    this.lastProgress = key;

    this.objectivePips.hidden = steps === 0;
    if (steps === 0) {
      this.objectivePips.replaceChildren();
      return;
    }

    if (steps > MAX_PIPS) {
      this.objectivePips.textContent = `${complete}/${steps}`;
      this.objectivePips.setAttribute('aria-label', `${complete} of ${steps}`);
      return;
    }

    const pips: HTMLElement[] = [];
    for (let index = 0; index < steps; index += 1) {
      const pip = document.createElement('span');
      pip.className = index < complete ? 'pip is-done' : 'pip';
      pips.push(pip);
    }
    this.objectivePips.replaceChildren(...pips);
    this.objectivePips.setAttribute('aria-label', `${complete} of ${steps}`);
  }

  /* -- transparency ----------------------------------------------------- */

  /**
   * "Give some transparency, like when running by."
   *
   * One class on <html> drives every panel's alpha and the chrome/control
   * opacity through the token block in styles.css §6. Controls never fade below
   * 0.68 and never lose their outline — fading the thing under the player's
   * thumb is the wrong half of this idea.
   *
   * Idempotent, so `Game.update` can call it every frame without touching the
   * DOM or restarting a transition.
   */
  setDimmed(dimmed: boolean): void {
    if (dimmed === this.dimmed) return;
    this.dimmed = dimmed;
    document.documentElement.classList.toggle('hud-dimmed', dimmed);
  }

  get isDimmed(): boolean {
    return this.dimmed;
  }

  /* -- flourishes ------------------------------------------------------- */

  /** A coin landed. Reduced motion gets the state change without the bounce. */
  flashCoins(): void {
    if (Hud.reducedMotion()) return;
    this.coinCount.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.28)' },
        { transform: 'scale(1)' },
      ],
      { duration: 260, easing: 'ease-out' },
    );
  }

  /**
   * Kept under its old name so `Game.ts` keeps compiling through the swap; it
   * now flashes the coin chip rather than a status bar that no longer exists.
   */
  flashPickup(): void {
    this.flashCoins();
  }

  /** Objective changed — a soft pop so the player notices without a sound. */
  flashObjective(): void {
    if (Hud.reducedMotion()) return;
    const bubble = this.objectiveText.parentElement;
    if (!bubble) return;
    bubble.animate(
      [
        { transform: 'translateY(0) rotate(0deg)' },
        { transform: 'translateY(-4px) rotate(-1.2deg)' },
        { transform: 'translateY(0) rotate(0deg)' },
      ],
      { duration: 320, easing: 'ease-out' },
    );
  }

  /* -- internals -------------------------------------------------------- */

  /**
   * Honour BOTH the OS preference and the in-game Motion setting. A child on a
   * shared tablet cannot change an OS setting, but can tap "Calm" in our own
   * panel, so the panel's choice has to be readable from here.
   */
  private static reducedMotion(): boolean {
    if (document.documentElement.dataset.motion === 'calm') return true;
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  private static require(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing HUD element: ${selector}`);
    return element;
  }
}
