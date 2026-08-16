/**
 * SettingsPanel — the one-screen settings overlay, which is also the pause
 * screen (GAME_DESIGN §9).
 *
 * Making them the same screen is deliberate: it is one fewer thing for a
 * five-year-old to find, the big green Play button is simultaneously "resume"
 * and "close", and there is exactly one escape gesture to learn in the whole
 * game — the paw-pink ✕ in the top-right corner, which is in that same corner
 * on every overlay we will ever ship.
 *
 * Self-contained: it builds its own DOM into whatever host it is given, owns
 * its own listeners, persists itself, and reports out through both a callback
 * and a DOM event so wiring it to `AudioSystem` is a one-liner. It does NOT
 * touch the audio system itself — the values are exposed, the wiring is the
 * code owner's (§7.5).
 *
 * Rules it is built to:
 *   * No free text, anywhere, including the parental gate (§12.1).
 *   * Icon first, word second, on every single control (§0).
 *   * Every target >= 44px; the primary ones (close, play) are >= 64px.
 *   * Escape always works, the scrim always closes, the ✕ is always visible.
 *   * Nothing destructive without an adult-level task in front of it.
 */

import { SCREEN_CHANGE, type ScreenMode } from './ScreenMode';

/* ---------------------------------------------------------------------------
   Types
--------------------------------------------------------------------------- */

export type MotionSetting = 'bouncy' | 'calm';
export type TextSizeSetting = 'medium' | 'large' | 'huge';
export type LanguageSetting = 'en' | 'es';
export type HandSetting = 'right' | 'left';

export type GameSettings = {
  /** 0..1. The master fader — multiplies both of the others. */
  master: number;
  /** 0..1. */
  music: number;
  /** 0..1. Sound effects and voice. */
  sound: number;
  /** `calm` = reduced motion, honoured by CSS and by the game's own animation. */
  motion: MotionSetting;
  /** Reflows the UI; `large` is the default because the player reads slowly. */
  textSize: TextSizeSetting;
  /** Placeholder until strings are externalised — the control ships, the copy does not. */
  language: LanguageSetting;
  /** Mirrors the on-screen controls for a left-handed player. */
  hand: HandSetting;
};

export type SettingsPanelOptions = {
  onChange?: (settings: Readonly<GameSettings>) => void;
  onOpenChange?: (open: boolean) => void;
  /** Fired only after the parental gate has been passed and confirmed. */
  onResetSave?: () => void;
  /**
   * Fullscreen and pop-out, if the platform has them. Deliberately NOT part of
   * `GameSettings`: these are live device states, not preferences — a saved
   * `fullscreen: true` would be a lie the moment the browser reopens without it.
   * Omit it and the Big Screen row simply is not built.
   */
  screen?: ScreenMode;
};

/* ---------------------------------------------------------------------------
   Constants
--------------------------------------------------------------------------- */

/** One namespaced key, one JSON blob. Versioned so a schema change can migrate. */
export const SETTINGS_STORAGE_KEY = 'bubu-dudu:settings:v1';

/** DOM events, so wiring can be `panel.addEventListener(SETTINGS_CHANGE, ...)`. */
export const SETTINGS_CHANGE = 'bubu:settings-change';
export const SETTINGS_OPEN_CHANGE = 'bubu:settings-open-change';
export const SETTINGS_RESET_SAVE = 'bubu:reset-save';

/** Five steps, not a drag slider: precise dragging is what small hands fail at. */
export const VOLUME_STEPS = 5;

export const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  master: 0.8,
  music: 0.6,
  sound: 0.8,
  motion: 'bouncy',
  textSize: 'large',
  language: 'en',
  hand: 'right',
};

/**
 * The parental gate. Multiple choice, never free text (§12.1), and pitched at
 * an adult rather than at a password: a nine-year-old should not be able to do
 * it quickly, and a parent should not have to remember anything.
 */
const GATE_TASKS = [
  { question: '7 × 8 = ?', options: ['54', '56', '63', '48'], answer: '56' },
  { question: '13 + 29 = ?', options: ['42', '32', '43', '39'], answer: '42' },
  { question: '9 × 6 = ?', options: ['54', '56', '45', '63'], answer: '54' },
  { question: '96 ÷ 8 = ?', options: ['12', '8', '14', '11'], answer: '12' },
  { question: '15 × 4 = ?', options: ['60', '45', '54', '65'], answer: '60' },
] as const;

type VolumeKey = 'master' | 'music' | 'sound';

/* ---------------------------------------------------------------------------
   Small DOM helpers — cheaper and safer than a template string, and they keep
   every node typed.
--------------------------------------------------------------------------- */

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string): HTMLButtonElement {
  const node = el('button', className);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  return node;
}

/** Icon glyph + word, in that order, for every control in this panel. */
function iconWord(icon: string, word: string, iconClass: string, wordClass: string): Node[] {
  const glyph = el('span', iconClass, icon);
  glyph.setAttribute('aria-hidden', 'true');
  return [glyph, el('span', wordClass, word)];
}

/* ---------------------------------------------------------------------------
   The panel
--------------------------------------------------------------------------- */

export class SettingsPanel extends EventTarget {
  private readonly scrim = el('div', 'set-scrim');
  private readonly panel = el('section', 'set-panel');
  private readonly grid = el('div', 'set-grid');
  private readonly closeButton = button('set-close', 'Close');
  private readonly playButton = button('set-play', 'Play');
  private readonly adultRow = el('div', 'set-row set-row--adult');

  private readonly volumeSteps = new Map<VolumeKey, HTMLButtonElement[]>();
  private readonly volumeMutes = new Map<VolumeKey, HTMLButtonElement>();
  private readonly cardGroups = new Map<keyof GameSettings, HTMLButtonElement[]>();

  private state: GameSettings = { ...DEFAULT_SETTINGS };
  private open = false;
  private previousFocus: HTMLElement | null = null;
  /** Drops the Big Screen row's subscription; null when the row was not built. */
  private unbindScreen: (() => void) | null = null;

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (!this.open || event.key !== 'Escape') return;
    event.preventDefault();
    this.close();
  };

  private readonly onScrimPointer = (event: PointerEvent) => {
    // Only a tap on the backdrop itself. A tap that lands on the panel must
    // never close it, or every mis-tap throws the player out of the menu.
    if (event.target === this.scrim) this.close();
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly options: SettingsPanelOptions = {},
  ) {
    super();
    this.state = SettingsPanel.load();
    this.build();
    this.host.append(this.scrim);
    this.apply(false);
    window.addEventListener('keydown', this.onKeyDown);
    this.scrim.addEventListener('pointerdown', this.onScrimPointer);
  }

  /* -- public API ------------------------------------------------------- */

  /** The live values. Read it whenever; it is never stale. */
  get settings(): Readonly<GameSettings> {
    return this.state;
  }

  get isOpen(): boolean {
    return this.open;
  }

  /**
   * Effective volume for a channel, master already folded in. This is the only
   * number `AudioSystem` needs: `audio.setMusicGain(panel.channel('music'))`.
   */
  channel(key: Exclude<VolumeKey, 'master'>): number {
    return this.state.master * this.state[key];
  }

  openPanel(): void {
    if (this.open) return;
    this.open = true;
    this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.scrim.classList.add('is-open');
    this.scrim.setAttribute('aria-hidden', 'false');
    this.showGate(false);
    this.closeButton.focus({ preventScroll: true });
    this.emitOpen();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.scrim.classList.remove('is-open');
    this.scrim.setAttribute('aria-hidden', 'true');
    this.showGate(false);
    this.previousFocus?.focus({ preventScroll: true });
    this.previousFocus = null;
    this.emitOpen();
  }

  toggle(): void {
    if (this.open) this.close();
    else this.openPanel();
  }

  /** Wire the HUD's paw button in one line: `panel.bindTrigger(pawButton)`. */
  bindTrigger(trigger: HTMLElement): void {
    trigger.addEventListener('click', () => this.toggle());
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.scrim.removeEventListener('pointerdown', this.onScrimPointer);
    this.unbindScreen?.();
    this.unbindScreen = null;
    this.scrim.remove();
  }

  /* -- construction ----------------------------------------------------- */

  private build(): void {
    this.scrim.setAttribute('aria-hidden', 'true');

    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-label', 'Break time and settings');

    const head = el('div', 'set-head');
    const headIcon = el('span', 'set-head-icon', '🐻');
    headIcon.setAttribute('aria-hidden', 'true');
    head.append(headIcon, el('h2', 'set-title', 'Break Time'));

    this.closeButton.append(
      ...iconWord('✕', 'Close', 'set-close-glyph', 'set-close-word'),
    );
    this.closeButton.addEventListener('click', () => this.close());

    this.grid.append(
      this.volumeRow('master', '🔊', 'All Sound'),
      this.volumeRow('music', '🎵', 'Music'),
      this.volumeRow('sound', '🔔', 'Effects'),
      this.cardRow('motion', '🌀', 'Motion', [
        { value: 'bouncy', icon: '🎈', label: 'Bouncy' },
        { value: 'calm', icon: '🌙', label: 'Calm' },
      ]),
      this.cardRow('textSize', '🔠', 'Text Size', [
        { value: 'medium', icon: 'A', label: 'Small', modifier: 'text-medium' },
        { value: 'large', icon: 'A', label: 'Big', modifier: 'text-large' },
        { value: 'huge', icon: 'A', label: 'Biggest', modifier: 'text-huge' },
      ]),
      this.cardRow('language', '🌐', 'Language', [
        { value: 'en', icon: '🅰️', label: 'English' },
        { value: 'es', icon: '🅱️', label: 'Español' },
      ]),
      this.cardRow('hand', '🖐️', 'Buttons', [
        { value: 'right', icon: '👉', label: 'Right' },
        { value: 'left', icon: '👈', label: 'Left' },
      ]),
    );

    // Between the toys and the grown-ups row, because it is both: she taps
    // Full, an adult reads the cast line. Skipped entirely where the platform
    // offers neither — an empty row is a promise the browser cannot keep.
    const screenRow = this.options.screen ? this.screenRow(this.options.screen) : null;
    if (screenRow) this.grid.append(screenRow);

    this.grid.append(this.adultRow);

    this.buildAdultRow();

    const foot = el('div', 'set-foot');
    this.playButton.append(...iconWord('▶', 'Play', 'set-play-icon', 'set-play-word'));
    this.playButton.addEventListener('click', () => this.close());
    foot.append(this.playButton);

    // The rows scroll; the header (with the ✕) and the footer (with Play) do
    // NOT. On a 375px-tall phone in landscape seven rows cannot all fit, and a
    // close button that scrolls off the top is a modal a child cannot escape.
    const body = el('div', 'set-body');
    body.append(this.grid);

    this.panel.append(this.closeButton, head, body, foot);
    this.scrim.append(this.panel);
  }

  private row(icon: string, label: string, className = 'set-row'): HTMLDivElement {
    const row = el('div', className);
    const glyph = el('span', 'set-row-icon', icon);
    glyph.setAttribute('aria-hidden', 'true');
    row.append(glyph, el('span', 'set-row-label', label));
    return row;
  }

  /**
   * A mute paw plus five bars of increasing HEIGHT. The level therefore reads
   * as a staircase silhouette, not as "the green ones" — colour-blind safe by
   * construction, and countable by a child who cannot read the word "volume".
   */
  private volumeRow(key: VolumeKey, icon: string, label: string): HTMLDivElement {
    const row = this.row(icon, label);
    const controls = el('div', 'set-controls');
    const ladder = el('div', 'vol-ladder');
    ladder.setAttribute('role', 'group');
    ladder.setAttribute('aria-label', label);

    const mute = button('vol-mute', `Mute ${label}`);
    mute.textContent = '🔇';
    mute.addEventListener('click', () => this.setVolume(key, 0));
    this.volumeMutes.set(key, mute);

    const steps: HTMLButtonElement[] = [];
    for (let index = 1; index <= VOLUME_STEPS; index += 1) {
      const step = button('vol-step', `${label} level ${index} of ${VOLUME_STEPS}`);
      step.dataset.step = String(index);
      step.addEventListener('click', () => this.setVolume(key, index / VOLUME_STEPS));
      steps.push(step);
    }
    this.volumeSteps.set(key, steps);

    ladder.append(...steps);
    controls.append(mute, ladder);
    row.append(controls);
    return row;
  }

  private cardRow<K extends keyof GameSettings>(
    key: K,
    icon: string,
    label: string,
    choices: readonly { value: GameSettings[K]; icon: string; label: string; modifier?: string }[],
  ): HTMLDivElement {
    const row = this.row(icon, label);
    const controls = el('div', 'set-controls');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', label);

    const cards: HTMLButtonElement[] = [];
    for (const choice of choices) {
      const modifier = choice.modifier ? ` set-card--${choice.modifier}` : '';
      const card = button(`set-card${modifier}`, `${label}: ${choice.label}`);
      card.dataset.value = String(choice.value);
      card.append(...iconWord(choice.icon, choice.label, 'set-card-icon', 'set-card-label'));
      card.addEventListener('click', () => this.setValue(key, choice.value));
      cards.push(card);
    }
    this.cardGroups.set(key, cards);

    controls.append(...cards);
    row.append(controls);
    return row;
  }

  /**
   * Big Screen — the only row whose controls are ACTIONS rather than settings,
   * so it deliberately skips `cardGroups`, `apply()` and localStorage entirely
   * and mirrors the live device state instead.
   *
   * Each card is built only if the platform actually has that capability, and
   * the row is skipped by the caller when neither exists. The cast line is
   * copy, not a control, for the reason spelled out in ScreenMode's header: no
   * page may start a cast, so a "Cast" button here could only ever lie.
   */
  private screenRow(screen: ScreenMode): HTMLDivElement | null {
    const caps = screen.diagnostics();
    if (!caps.canFullscreen && !caps.canPopOut) return null;

    const row = this.row('📺', 'Big Screen');
    const controls = el('div', 'set-controls');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Big Screen');

    const cards: { card: HTMLButtonElement; isOn: () => boolean }[] = [];

    if (caps.canFullscreen) {
      const card = button('set-card', 'Big Screen: fill the whole screen');
      card.append(...iconWord('⛶', 'Full', 'set-card-icon', 'set-card-label'));
      card.addEventListener('click', () => screen.toggleFullscreen());
      cards.push({ card, isOn: () => screen.isFullscreen });
      controls.append(card);
    }

    if (caps.canPopOut) {
      const card = button('set-card', 'Big Screen: pop out into a little window');
      card.append(...iconWord('🪟', 'Pop Out', 'set-card-icon', 'set-card-label'));
      card.addEventListener('click', () => screen.togglePopOut());
      cards.push({ card, isOn: () => screen.isPoppedOut });
      controls.append(card);
    }

    row.append(controls);
    row.append(
      el('span', 'set-note', 'For the TV: Chrome ⋮ menu → Cast → Cast tab. A grown-up starts it — a game is never allowed to.'),
    );

    const sync = (): void => {
      for (const entry of cards) entry.card.setAttribute('aria-pressed', String(entry.isOn()));
    };
    screen.addEventListener(SCREEN_CHANGE, sync);
    this.unbindScreen = () => screen.removeEventListener(SCREEN_CHANGE, sync);
    sync();
    return row;
  }

  /* -- the grown-ups row + parental gate --------------------------------- */

  private buildAdultRow(): void {
    this.showGate(false);
  }

  /**
   * Three states, all inside the same row so the player never leaves the one
   * screen and the ✕ never moves:
   *   idle    a padlock and a "Grown-ups" button
   *   gate    a multiple-choice sum only an adult will get right
   *   confirm two big buttons, the safe one first
   */
  private showGate(active: boolean): void {
    this.adultRow.replaceChildren();
    const glyph = el('span', 'set-row-icon', '🔒');
    glyph.setAttribute('aria-hidden', 'true');
    this.adultRow.append(glyph);

    if (!active) {
      this.adultRow.append(el('span', 'set-row-label', 'Grown-ups'));
      const open = button('set-danger', 'Grown-ups: start over');
      open.textContent = '↺ Start Over';
      open.addEventListener('click', () => this.showGate(true));
      this.adultRow.append(open);
      return;
    }

    // Deterministic rotation instead of Math.random(): the project bans
    // Math.random in gameplay code and a settings panel should not be the one
    // place that reintroduces it. The task changes every minute, which is more
    // than enough to stop a child memorising one answer.
    const task = GATE_TASKS[Math.floor(Date.now() / 60_000) % GATE_TASKS.length];
    const gate = el('div', 'set-gate');
    gate.append(el('span', 'set-gate-q', task.question));

    for (const option of task.options) {
      const choice = button('set-gate-option', `Answer ${option}`);
      choice.textContent = option;
      choice.addEventListener('click', () => {
        if (option === task.answer) this.showConfirm();
        // A wrong tap is never punished and never scolded: the option simply
        // goes quiet. No shake, no buzzer, no "wrong" — the child who is poking
        // at it is not doing anything bad.
        else choice.classList.add('is-wrong');
      });
      gate.append(choice);
    }

    const cancel = button('set-gate-option', 'Not now');
    cancel.textContent = '✕';
    cancel.addEventListener('click', () => this.showGate(false));
    gate.append(cancel);
    gate.append(el('span', 'set-gate-note', 'Ask a grown-up. This erases your stickers.'));

    this.adultRow.append(gate);
  }

  private showConfirm(): void {
    this.adultRow.replaceChildren();
    const glyph = el('span', 'set-row-icon', '🧸');
    glyph.setAttribute('aria-hidden', 'true');
    this.adultRow.append(glyph, el('span', 'set-row-label', 'Erase everything?'));

    const keep = button('set-card', 'Keep my game');
    keep.append(...iconWord('💚', 'Keep', 'set-card-icon', 'set-card-label'));
    keep.addEventListener('click', () => this.showGate(false));

    const erase = button('set-danger', 'Yes, erase and start over');
    erase.textContent = '🗑 Erase';
    erase.addEventListener('click', () => {
      this.showGate(false);
      this.options.onResetSave?.();
      this.dispatchEvent(new CustomEvent(SETTINGS_RESET_SAVE));
    });

    const controls = el('div', 'set-controls');
    controls.append(keep, erase); // safe choice first, always
    this.adultRow.append(controls);
  }

  /* -- state ------------------------------------------------------------ */

  private setVolume(key: VolumeKey, value: number): void {
    const clamped = Math.min(1, Math.max(0, value));
    if (this.state[key] === clamped) return;
    // Written as copy-then-assign rather than `{ ...state, [key]: v }`: a
    // computed key from a generic widens to an index signature and stops being
    // assignable to GameSettings under `strict`.
    const next: GameSettings = { ...this.state };
    next[key] = clamped;
    this.state = next;
    this.apply(true);
  }

  private setValue<K extends keyof GameSettings>(key: K, value: GameSettings[K]): void {
    if (this.state[key] === value) return;
    const next: GameSettings = { ...this.state };
    next[key] = value;
    this.state = next;
    this.apply(true);
  }

  /**
   * Push the state into the DOM, save it, and tell the world. `notify` is false
   * exactly once, during construction, so the panel does not fire a change
   * event before anybody has had a chance to subscribe.
   */
  private apply(notify: boolean): void {
    const root = document.documentElement;
    root.dataset.motion = this.state.motion;
    root.dataset.textSize = this.state.textSize;
    root.dataset.hand = this.state.hand;
    root.lang = this.state.language;

    for (const [key, steps] of this.volumeSteps) {
      const level = Math.round(this.state[key] * VOLUME_STEPS);
      steps.forEach((step, index) => {
        const on = index < level;
        step.classList.toggle('is-on', on);
        step.setAttribute('aria-pressed', String(on));
      });
      this.volumeMutes.get(key)?.classList.toggle('is-on', level === 0);
      this.volumeMutes.get(key)?.setAttribute('aria-pressed', String(level === 0));
    }

    for (const [key, cards] of this.cardGroups) {
      const current = String(this.state[key]);
      for (const card of cards) {
        card.setAttribute('aria-pressed', String(card.dataset.value === current));
      }
    }

    SettingsPanel.save(this.state);
    if (!notify) return;
    this.options.onChange?.(this.state);
    this.dispatchEvent(new CustomEvent<Readonly<GameSettings>>(SETTINGS_CHANGE, {
      detail: this.state,
    }));
  }

  private emitOpen(): void {
    this.options.onOpenChange?.(this.open);
    this.dispatchEvent(new CustomEvent<boolean>(SETTINGS_OPEN_CHANGE, { detail: this.open }));
  }

  /* -- persistence ------------------------------------------------------ */

  private static save(settings: GameSettings): void {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Private browsing, a full quota, or a locked-down kiosk. Settings simply
      // do not persist; nothing else in the game is allowed to care.
    }
  }

  private static load(): GameSettings {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    } catch {
      raw = null;
    }
    if (!raw) return { ...DEFAULT_SETTINGS };

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
    if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULT_SETTINGS };

    // Validate every field. A corrupt or hand-edited blob must degrade to the
    // defaults, never to `undefined` leaking into the audio graph.
    const source = parsed as Partial<Record<keyof GameSettings, unknown>>;
    const num = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
    const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
      typeof value === 'string' && (allowed as readonly string[]).includes(value)
        ? (value as T)
        : fallback;

    return {
      master: num(source.master, DEFAULT_SETTINGS.master),
      music: num(source.music, DEFAULT_SETTINGS.music),
      sound: num(source.sound, DEFAULT_SETTINGS.sound),
      motion: pick<MotionSetting>(source.motion, ['bouncy', 'calm'], DEFAULT_SETTINGS.motion),
      textSize: pick<TextSizeSetting>(
        source.textSize,
        ['medium', 'large', 'huge'],
        DEFAULT_SETTINGS.textSize,
      ),
      language: pick<LanguageSetting>(source.language, ['en', 'es'], DEFAULT_SETTINGS.language),
      hand: pick<HandSetting>(source.hand, ['right', 'left'], DEFAULT_SETTINGS.hand),
    };
  }
}
