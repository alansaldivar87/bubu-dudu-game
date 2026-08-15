/**
 * WardrobeUi — the rack panel (docs/WARDROBE.md §6).
 *
 * The design rule this whole file exists to serve: **the character standing in
 * the shop IS the preview.** There is no mannequin, no "try on" mode, no
 * confirm dialogue and no timer. Tapping a piece — owned or not — puts it on
 * the live bear immediately, and the panel is nothing but a rack of things to
 * tap, one row per socket, headed by a crossed-circle "nothing" chip.
 *
 * Structurally this mirrors SettingsPanel.ts and MapOverlay.ts (§7.5
 * precedent): a self-contained DOM overlay built into a host element, its own
 * open/close lifecycle, Escape and tap-outside to close, `bindTrigger()` for
 * the HUD button, no framework and no build step of its own.
 *
 * Rules it is built to, each of which has a line of code you can point at:
 *
 *   * Icon first, word second, everywhere (§0). `piece.icon` is the label; the
 *     name is small and secondary. A pre-reader navigates by the emoji.
 *   * No free text of any kind, ever (GAME_DESIGN §12.1). There is not a single
 *     input, textarea or contenteditable in here, and there never may be.
 *   * Every target >= 44px; the ones she uses constantly (a piece, a colour
 *     dot, the ✕) are >= 48px, and the hero-tier confirm is >= 64px.
 *   * 12 / 24 buy in ONE tap with no confirmation. 60 expands into a wordless
 *     green check — two taps, no copy, no cancel button to feel bad about.
 *   * Selling is called "put it back" and is drawn as a tray with an arrow.
 *     The word "sell" appears nowhere in the UI (§6.5).
 *   * Never colour alone, never sound alone (§12.7). Worn = a ✓ badge AND a
 *     ring. Not-yours = a dashed edge AND a price chip. Selected colour = a ✓
 *     AND a ring. Every one of those reads with the colour stripped out.
 *   * Reduced motion is honoured through the same `html[data-motion="calm"]`
 *     attribute SettingsPanel writes, plus the OS-level media query.
 *
 * Ownership: this file only READS `WardrobeSystem` and calls its mutators. It
 * never touches the rig, the wallet or the catalogue directly, and it does
 * nothing about reverting previews on close — WardrobeSystem owns that (§6.2).
 */

import { SOCKET_ORDER, type CostumeSocket } from './economy/catalogue';
import type { RackEntry, WardrobeSystem } from './economy/WardrobeSystem';
import { CURRENCY } from './Hud';

/* ---------------------------------------------------------------------------
   Constants
--------------------------------------------------------------------------- */

/**
 * The currency mark, taken from `Hud.CURRENCY` rather than drawn here.
 *
 * This panel used to print its own cherry blossom while the HUD printed a bear
 * coin, which put two icons, two names and two numbers in front of a child who
 * cannot read either word: the one that went up bought nothing and the one the
 * shop accepted never appeared outside this panel. There is ONE currency
 * (GAME_DESIGN §6) and exactly one place that names it.
 */
function coinIcon(className: string): HTMLElement {
  const span = el('span', className);
  span.innerHTML = CURRENCY.icon;
  span.setAttribute('aria-hidden', 'true');
  return span;
}

/** Decorative confetti for the celebration burst — NOT a currency mark. */
const SPARKLE = '✨';

/**
 * At and above this price a purchase takes two taps (§6.3). It is NOT a
 * confirm-shame: there is no copy, no "are you sure", no cancel — a fat finger
 * simply cannot spend four loops of Petals in one accidental tap.
 */
const HERO_PRICE = 60;

/** Celebration window (§6.4: "about 0.6 s"). */
const CELEBRATE_MS = 700;

/** How long the wordless "not yet" nudge sits on an unaffordable chip. */
const NOT_YET_MS = 700;

/** §4.3 rule 4 — the numeral is never more than four digits. */
const PETAL_DISPLAY_MAX = 9999;

/** DOM events, so H can wire pause and audio in one line each. */
export const WARDROBE_OPEN_CHANGE = 'bubu:wardrobe-open-change';
export const WARDROBE_SOUND = 'bubu:wardrobe-sound';

/** What the panel wants to hear. `AudioSystem` picks the actual sample. */
export type WardrobeSoundKind = 'wear' | 'off' | 'colour' | 'buy' | 'notYet' | 'putBack';

/**
 * One glyph + one short word per socket. Deliberately chosen NOT to collide
 * with any `piece.icon` in the catalogue, so a row header can never be mistaken
 * for a thing you can wear.
 */
const SOCKET_META: Readonly<Record<CostumeSocket, { icon: string; label: string }>> = {
  head: { icon: '\u{1F9E2}', label: 'Head' }, // cap
  face: { icon: '\u{1F60A}', label: 'Face' }, // smiling face
  neck: { icon: '\u{1F4FF}', label: 'Neck' }, // beads
  front: { icon: '\u{1F455}', label: 'Front' }, // t-shirt
  back: { icon: '\u{1F98B}', label: 'Back' }, // butterfly (wings ride the back)
  hand: { icon: '\u{270B}', label: 'Hand' }, // open hand
  feet: { icon: '\u{1F463}', label: 'Feet' }, // footprints
};

/* ---------------------------------------------------------------------------
   Small DOM helpers — same shape as SettingsPanel's and MapOverlay's, kept
   local so this file depends on no other module's internals.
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

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(className: string, ...children: SVGElement[]): SVGSVGElement {
  const node = document.createElementNS(SVG_NS, 'svg');
  node.setAttribute('viewBox', '0 0 32 32');
  node.setAttribute('focusable', 'false');
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('class', className);
  node.append(...children);
  return node;
}

function shape(tag: 'circle' | 'path' | 'rect', attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

/**
 * The crossed circle that heads every socket row (§6.2). Drawn rather than
 * borrowed from emoji: 🚫 is a *prohibition* sign and reads as "you are not
 * allowed", which is the opposite of what this control means. Round caps, no
 * sharp corners (ART_BIBLE §7.1).
 */
function noneGlyph(): SVGSVGElement {
  return svg(
    'wr-glyph',
    shape('circle', {
      cx: '16',
      cy: '16',
      r: '10.5',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '3.2',
    }),
    shape('path', {
      d: 'M8.6 23.4 L23.4 8.6',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '3.2',
      'stroke-linecap': 'round',
    }),
  );
}

/** A tray with an arrow going down into it — "put it back on the rack" (§6.5). */
function trayGlyph(): SVGSVGElement {
  return svg(
    'wr-glyph',
    shape('path', {
      d: 'M16 5 L16 16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '3.2',
      'stroke-linecap': 'round',
    }),
    shape('path', {
      d: 'M11 12 L16 17.5 L21 12',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '3.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    shape('path', {
      d: 'M6.5 20 h5.5 a4 4 0 0 0 8 0 h5.5 v3.5 a3.5 3.5 0 0 1 -3.5 3.5 h-12 a3.5 3.5 0 0 1 -3.5 -3.5 z',
      fill: 'currentColor',
    }),
  );
}

/** The big wordless confirm (§6.3) and the "it's yours" badge (§6.4). */
function checkGlyph(className = 'wr-glyph'): SVGSVGElement {
  return svg(
    className,
    shape('path', {
      d: 'M8 16.5 L14 22.5 L24.5 10.5',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '4.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
}

/* ---------------------------------------------------------------------------
   The panel
--------------------------------------------------------------------------- */

export class WardrobeUi extends EventTarget {
  private readonly scrim = el('div', 'wr-scrim');
  private readonly panel = el('section', 'set-panel wr-panel');
  private readonly closeButton = button('set-close', 'Close the wardrobe');
  private readonly purse = el('div', 'wr-purse');
  private readonly purseCount = el('strong', 'wr-purse-count', '0');
  private readonly body = el('div', 'set-body wr-body');
  private readonly surpriseButton = button('wr-surprise', 'Surprise me with an outfit');
  private readonly doneButton = button('wr-done', 'Done — back to playing');

  /** Rebuilt every render; lets the two-tap confirm collapse without a reflow. */
  private readonly entryIndex = new Map<string, RackEntry>();

  private unsubscribe: (() => void) | null = null;
  private open = false;
  private previousFocus: HTMLElement | null = null;

  /** The hero-tier piece whose chip is currently expanded into a check. */
  private pendingBuyId: string | null = null;
  /** The piece celebrating a purchase right now (§6.4). */
  private celebrateId: string | null = null;
  private celebrateTimer = 0;
  private notYetTimer = 0;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.key !== 'Escape') return;
    event.preventDefault();
    // Escape backs out of the confirm first, then out of the panel: one press
    // should never both cancel a purchase and throw her out of the wardrobe.
    if (this.pendingBuyId) this.collapseConfirm();
    else this.close();
  };

  private readonly onScrimPointer = (event: PointerEvent): void => {
    if (event.target === this.scrim) this.close();
  };

  /**
   * "Tapping anywhere else just collapses it" (§6.3). Done as a targeted DOM
   * swap rather than a full re-render on purpose: re-rendering here would
   * destroy the node the player is mid-tap on, and her tap would be eaten.
   */
  private readonly onCollapsePointer = (event: PointerEvent): void => {
    if (!this.pendingBuyId) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.wr-confirm')) return;
    this.collapseConfirm();
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly wardrobe: WardrobeSystem,
  ) {
    super();
    injectStyles();
    this.build();
    this.host.append(this.scrim);
    // Any mutation anywhere — a job grant, a Petal earned out in the world —
    // redraws the rack. The panel therefore has no state of its own to drift.
    this.unsubscribe = this.wardrobe.onChange(() => this.render());
    window.addEventListener('keydown', this.onKeyDown);
    this.scrim.addEventListener('pointerdown', this.onScrimPointer);
    this.scrim.addEventListener('pointerdown', this.onCollapsePointer, true);
  }

  /* -- public API --------------------------------------------------------- */

  get isOpen(): boolean {
    return this.open;
  }

  openPanel(): void {
    if (this.open) return;
    this.open = true;
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.scrim.classList.add('is-open');
    this.scrim.setAttribute('aria-hidden', 'false');
    this.pendingBuyId = null;
    this.render();
    this.closeButton.focus({ preventScroll: true });
    this.emitOpen();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.pendingBuyId = null;
    this.scrim.classList.remove('is-open');
    this.scrim.setAttribute('aria-hidden', 'true');
    this.previousFocus?.focus({ preventScroll: true });
    this.previousFocus = null;
    this.emitOpen();
  }

  toggle(): void {
    if (this.open) this.close();
    else this.openPanel();
  }

  /** Wire the HUD button in one line: `wardrobeUi.bindTrigger(btnWardrobe)`. */
  bindTrigger(trigger: HTMLElement): void {
    trigger.addEventListener('click', () => this.toggle());
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    window.clearTimeout(this.celebrateTimer);
    window.clearTimeout(this.notYetTimer);
    window.removeEventListener('keydown', this.onKeyDown);
    this.scrim.removeEventListener('pointerdown', this.onScrimPointer);
    this.scrim.removeEventListener('pointerdown', this.onCollapsePointer, true);
    this.scrim.remove();
    // The stylesheet is intentionally left in place: it is id-guarded, shared
    // by any other instance, and removing it would blank a live panel.
  }

  /* -- construction --------------------------------------------------------- */

  private build(): void {
    this.scrim.setAttribute('aria-hidden', 'true');

    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-label', 'Wardrobe — dress up');

    // The ✕ is in the same corner, at the same size, on every overlay in the
    // game. It is pinned outside the scroller so it can never scroll away.
    this.closeButton.append(...iconWord('✕', 'Close', 'set-close-glyph', 'set-close-word'));
    this.closeButton.addEventListener('click', () => this.close());

    const head = el('div', 'set-head wr-head');
    // The SAME glyph as #btn-wardrobe in index.html, exactly as the map button
    // and the map panel share 🗺️. A pre-reader navigates by picture: the door
    // she pushed and the room she lands in have to show the same one.
    const headIcon = el('span', 'set-head-icon', '\u{1F457}');
    headIcon.setAttribute('aria-hidden', 'true');

    // The purse: glyph + numeral, nothing else. No "Petals" word is needed and
    // no "get more" route exists — there is nowhere to go but back out to play.
    this.purse.setAttribute('role', 'img');
    this.purse.setAttribute('aria-live', 'polite');
    this.purse.append(coinIcon('wr-purse-icon'), this.purseCount);

    head.append(headIcon, el('h2', 'set-title', 'Dress Up'), this.purse);

    const foot = el('div', 'wr-foot');
    this.surpriseButton.append(
      ...iconWord('✨', 'Surprise', 'wr-surprise-icon', 'wr-surprise-word'),
    );
    this.surpriseButton.addEventListener('click', () => {
      this.wardrobe.surpriseMe();
      this.sound('wear');
    });
    this.doneButton.append(...iconWord('▶', 'Done', 'wr-done-icon', 'wr-done-word'));
    this.doneButton.addEventListener('click', () => this.close());
    foot.append(this.surpriseButton, this.doneButton);

    this.panel.append(this.closeButton, head, this.body, foot);
    this.scrim.append(this.panel);
  }

  /* -- rendering ------------------------------------------------------------ */

  private render(): void {
    if (!this.open) return;

    const petals = Math.max(0, Math.min(PETAL_DISPLAY_MAX, Math.round(this.wardrobe.petals)));
    this.purseCount.textContent = String(petals);
    this.purse.setAttribute('aria-label', `${petals} ${CURRENCY.label}`);

    // Keep her place and her focus: a re-render that scrolls back to the top or
    // drops keyboard focus makes the panel feel like it restarted on every tap.
    const scroll = this.body.scrollTop;
    const focusKey =
      document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement)
        ? (document.activeElement.dataset.key ?? null)
        : null;

    this.entryIndex.clear();
    const racks: HTMLElement[] = [];
    for (const socket of SOCKET_ORDER) {
      const entries = this.wardrobe.entriesFor(socket);
      if (entries.length === 0) continue; // hidden `granted` pieces can empty a socket
      for (const entry of entries) this.entryIndex.set(entry.piece.id, entry);
      racks.push(this.renderRack(socket, entries));
    }
    this.body.replaceChildren(...racks);
    this.body.scrollTop = scroll;

    if (focusKey) {
      const again = this.body.querySelector<HTMLElement>(`[data-key="${focusKey}"]`);
      again?.focus({ preventScroll: true });
    }
  }

  /** One socket = one rack: a header, a wrapping strip of tiles, a colour bar. */
  private renderRack(socket: CostumeSocket, entries: readonly RackEntry[]): HTMLElement {
    const meta = SOCKET_META[socket];
    const rack = el('section', 'wr-rack');
    rack.dataset.socket = socket;

    const header = el('h3', 'wr-rack-head');
    const icon = el('span', 'wr-rack-icon', meta.icon);
    icon.setAttribute('aria-hidden', 'true');
    header.append(icon, el('span', 'wr-rack-name', meta.label));

    const strip = el('div', 'wr-strip');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', meta.label);
    strip.append(this.renderNoneTile(socket, meta.label, entries));
    for (const entry of entries) strip.append(this.renderTile(entry));

    rack.append(header, strip);

    // The colour bar only exists for the piece that is actually ON. Colour dots
    // for 29 pieces at once would drown the rack, and recolouring something you
    // cannot see is meaningless — the point is watching the bear change.
    const worn = entries.find((entry) => entry.worn);
    if (worn && worn.piece.colourways.length > 1) rack.append(this.renderColours(worn));
    return rack;
  }

  /**
   * The crossed-circle "nothing" chip that heads every socket row (§6.2). Two
   * ways to take a thing off — this, and tapping the worn piece again — because
   * a five-year-old will find exactly one of them.
   */
  private renderNoneTile(
    socket: CostumeSocket,
    label: string,
    entries: readonly RackEntry[],
  ): HTMLElement {
    const empty = !entries.some((entry) => entry.worn);
    const tile = el('div', 'wr-tile wr-tile--none');
    const control = button('wr-piece wr-piece--none', `Nothing on ${label.toLowerCase()}`);
    control.dataset.key = `none:${socket}`;
    control.setAttribute('aria-pressed', String(empty));

    const glyph = el('span', 'wr-piece-icon');
    glyph.append(noneGlyph());
    // "Nothing", not "None" — the crossed circle already carries the meaning
    // and the aria label says "Nothing on head", so the visible word may as well
    // be the one she would actually say.
    control.append(glyph, el('span', 'wr-piece-name', 'Nothing'));
    if (empty) control.append(this.wornBadge());

    control.addEventListener('click', () => {
      this.wardrobe.clearSocket(socket);
      this.sound('off');
    });
    tile.append(control);
    return tile;
  }

  /** One piece. The emoji is the label; the name is the small second line. */
  private renderTile(entry: RackEntry): HTMLElement {
    const { piece, owned, worn } = entry;
    const tile = el('div', 'wr-tile');
    tile.dataset.piece = piece.id;
    // Four visually distinct states, each carried by SHAPE as well as colour:
    //   worn   ✓ badge + solid double ring
    //   owned  solid edge, no price chip
    //   shop   dashed edge + price chip
    //   notyet dashed edge + price chip + a "+🌸 n" tag
    tile.dataset.state = worn ? 'worn' : owned ? 'owned' : entry.affordable ? 'shop' : 'notyet';
    if (this.celebrateId === piece.id) tile.classList.add('is-new');

    const control = button('wr-piece', this.pieceLabel(entry));
    control.dataset.key = `piece:${piece.id}`;
    control.setAttribute('aria-pressed', String(worn));

    const icon = el('span', 'wr-piece-icon wr-piece-icon--emoji', piece.icon);
    icon.setAttribute('aria-hidden', 'true');
    control.append(icon, el('span', 'wr-piece-name', piece.name));
    if (worn) control.append(this.wornBadge());
    control.addEventListener('click', () => {
      this.wardrobe.toggle(piece.id);
      this.sound(worn ? 'off' : 'wear');
    });

    tile.append(control);
    const chip = this.renderChip(entry);
    if (chip) tile.append(chip);
    if (this.celebrateId === piece.id) tile.append(this.celebrationLayer());
    return tile;
  }

  /**
   * The money row of a tile, and the only place a numeral appears:
   *   not owned          → petal glyph + numeral. One tap buys it (12/24).
   *   not owned, hero    → same chip; one tap expands it into a green check.
   *   not owned, short   → same chip plus "+🌸 n". No upsell, no route out.
   *   owned + sellable   → a tray-with-arrow chip. Never the word "sell".
   *   owned, not sellable→ nothing. You cannot lose your uniform or starter kit.
   */
  private renderChip(entry: RackEntry): HTMLElement | null {
    const { piece, owned, affordable, shortfall, sellable } = entry;

    if (owned) {
      if (!sellable) return null;
      const back = button(
        'wr-chip wr-chip--back',
        `Put ${piece.name} back, get ${piece.price} ${CURRENCY.label}`,
      );
      back.dataset.key = `back:${piece.id}`;
      back.append(trayGlyph(), this.petalCount(piece.price));
      back.addEventListener('click', () => {
        if (this.wardrobe.sell(piece.id)) this.sound('putBack');
      });
      return back;
    }

    if (this.pendingBuyId === piece.id) return this.renderConfirm(entry);

    const label = affordable
      ? `Buy ${piece.name} for ${piece.price} ${CURRENCY.label}`
      : `${piece.name} costs ${piece.price} ${CURRENCY.label}. ${shortfall} more needed.`;
    const chip = button('wr-chip wr-chip--buy', label);
    chip.dataset.key = `buy:${piece.id}`;
    chip.append(this.petalCount(piece.price));
    // `shortfall < price` is the whole condition: at a balance of zero the
    // shortfall IS the price, so the tag printed the same numeral twice — no new
    // information, and stacked it read as a bigger price. It only earns its
    // space once she has some of the money. The dashed outline on the chip
    // (`[data-state="notyet"]`) carries "not yet" the rest of the time, so
    // dropping the tag never leaves colour as the only signal.
    if (!affordable && shortfall > 0 && shortfall < piece.price) {
      const tag = el('span', 'wr-short');
      tag.setAttribute('aria-hidden', 'true');
      tag.append(el('span', 'wr-short-plus', '+'), this.petalCount(shortfall));
      chip.append(tag);
    }
    chip.addEventListener('click', () => this.onBuyTap(entry));
    return chip;
  }

  /**
   * The hero-tier second tap (§6.3): a big green check and nothing else. No
   * copy, no "are you sure", no cancel button — tapping anywhere else collapses
   * it, and the purchase is fully refundable anyway (§6.5).
   */
  private renderConfirm(entry: RackEntry): HTMLElement {
    const confirm = button('wr-chip wr-confirm', `Yes, buy ${entry.piece.name}`);
    confirm.dataset.key = `buy:${entry.piece.id}`;
    confirm.append(checkGlyph('wr-glyph wr-glyph--big'));
    confirm.addEventListener('click', () => this.commitBuy(entry));
    return confirm;
  }

  /** The colour dots for whatever is currently worn in this socket. */
  private renderColours(entry: RackEntry): HTMLElement {
    const bar = el('div', 'wr-colours');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', `Colours for ${entry.piece.name}`);

    // Lead with the worn piece's own emoji so it is obvious WHAT these dots
    // recolour, without a sentence a five-year-old cannot read.
    const lead = el('span', 'wr-colours-lead', entry.piece.icon);
    lead.setAttribute('aria-hidden', 'true');
    bar.append(lead);

    entry.piece.colourways.forEach((_, index) => {
      const [main, trim] = this.wardrobe.swatchHex(entry.piece.id, index);
      const dot = button('wr-swatch', `Colour ${index + 1} of ${entry.piece.colourways.length}`);
      dot.dataset.key = `hue:${entry.piece.id}:${index}`;
      dot.style.setProperty('--wr-main', main);
      dot.style.setProperty('--wr-trim', trim);
      const chosen = index === entry.colourway;
      dot.setAttribute('aria-pressed', String(chosen));
      // Selected reads as a TICK and a ring, not as "the bright one" — the dots
      // are all bright, and half of them differ only in hue (§12.7).
      if (chosen) dot.append(checkGlyph('wr-glyph wr-glyph--tick'));
      dot.addEventListener('click', () => {
        this.wardrobe.setColourway(entry.piece.id, index);
        this.sound('colour');
      });
      bar.append(dot);
    });
    return bar;
  }

  /* -- pieces of a tile ------------------------------------------------------ */

  private wornBadge(): HTMLElement {
    const badge = el('span', 'wr-badge');
    badge.setAttribute('aria-hidden', 'true');
    badge.append(checkGlyph());
    return badge;
  }

  private petalCount(amount: number): HTMLElement {
    const wrap = el('span', 'wr-cost');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.append(coinIcon('wr-cost-icon'), el('span', 'wr-cost-num', String(amount)));
    return wrap;
  }

  /**
   * §6.4: a burst of petals plus a check, about 0.6 s. Under reduced motion the
   * CSS hides the petals and the tile does a single scale pop instead — the
   * check and the pop still read with the sound off and the animation off.
   */
  private celebrationLayer(): HTMLElement {
    const layer = el('span', 'wr-burst');
    layer.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 6; i += 1) {
      const spark = el('span', 'wr-spark', SPARKLE);
      spark.style.setProperty('--i', String(i));
      layer.append(spark);
    }
    const check = el('span', 'wr-burst-check');
    check.append(checkGlyph('wr-glyph wr-glyph--big'));
    layer.append(check);
    return layer;
  }

  private pieceLabel(entry: RackEntry): string {
    const { piece, owned, worn } = entry;
    if (worn) return `${piece.name}, on. Tap to take it off.`;
    if (owned) return `${piece.name}. Tap to put it on.`;
    return `${piece.name}. Tap to try it on.`;
  }

  /* -- buying ---------------------------------------------------------------- */

  private onBuyTap(entry: RackEntry): void {
    if (!entry.affordable) {
      this.notYet(entry.piece.id);
      return;
    }
    if (entry.piece.price >= HERO_PRICE) {
      this.expandConfirm(entry);
      return;
    }
    this.commitBuy(entry);
  }

  private expandConfirm(entry: RackEntry): void {
    this.collapseConfirm();
    this.pendingBuyId = entry.piece.id;
    const chip = this.body.querySelector<HTMLElement>(
      `[data-piece="${entry.piece.id}"] .wr-chip`,
    );
    if (!chip) {
      this.render();
      return;
    }
    const confirm = this.renderConfirm(entry);
    chip.replaceWith(confirm);
    confirm.focus({ preventScroll: true });
  }

  private collapseConfirm(): void {
    const id = this.pendingBuyId;
    this.pendingBuyId = null;
    if (!id) return;
    const entry = this.entryIndex.get(id);
    const chip = this.body.querySelector<HTMLElement>(`[data-piece="${id}"] .wr-confirm`);
    if (!entry || !chip) {
      this.render();
      return;
    }
    const replacement = this.renderChip(entry);
    if (replacement) chip.replaceWith(replacement);
    else this.render();
  }

  private commitBuy(entry: RackEntry): void {
    this.pendingBuyId = null;
    // Set the celebration BEFORE the mutation: buy() fires onChange
    // synchronously, and the render it triggers is the one that must be
    // wearing the party hat.
    this.celebrateId = entry.piece.id;
    const bought = this.wardrobe.buy(entry.piece.id);
    if (!bought) {
      this.celebrateId = null;
      this.notYet(entry.piece.id);
      this.render();
      return;
    }
    this.sound('buy');
    window.clearTimeout(this.celebrateTimer);
    this.celebrateTimer = window.setTimeout(() => {
      this.celebrateId = null;
      this.render();
    }, CELEBRATE_MS);
    // buy() already redrew through onChange; this second pass is what puts the
    // celebration on, and it costs one cheap DOM rebuild of ~30 tiles.
    this.render();
  }

  /**
   * §6.3's "not yet": the chip stays exactly where it is, a soft chime plays,
   * and the shortfall is already printed on it. There is no upsell, no "get
   * more Petals", and no route out of the game — the only way to get Petals is
   * to go and play, so the answer is the map, not a button.
   */
  private notYet(pieceId: string): void {
    this.sound('notYet');
    const chip = this.body.querySelector<HTMLElement>(`[data-piece="${pieceId}"] .wr-chip`);
    if (!chip) return;
    chip.classList.add('is-not-yet');
    window.clearTimeout(this.notYetTimer);
    this.notYetTimer = window.setTimeout(() => chip.classList.remove('is-not-yet'), NOT_YET_MS);
  }

  /* -- events ---------------------------------------------------------------- */

  private emitOpen(): void {
    this.dispatchEvent(new CustomEvent<boolean>(WARDROBE_OPEN_CHANGE, { detail: this.open }));
  }

  /** The panel never plays audio itself; it says what it wants and H wires it. */
  private sound(kind: WardrobeSoundKind): void {
    this.dispatchEvent(new CustomEvent<WardrobeSoundKind>(WARDROBE_SOUND, { detail: kind }));
  }
}

/* ---------------------------------------------------------------------------
   Styles.

   Injected from here rather than added to src/styles.css because that file is
   owner H's (§7.5) and is being edited in parallel. Every value below is a
   token already declared in styles.css `:root` — no colour, radius or size is
   invented here — so this block can be lifted into styles.css verbatim, as a
   §7 REQUEST, with no edits at all.
--------------------------------------------------------------------------- */

const STYLE_ID = 'wardrobe-ui-css';

const CSS = `
/* The HUD's Dress button, so it reads as a sibling of Map and Menu rather than
   a plain cream square. Blush, the one palette slot those two do not use. */
.tool-btn--wardrobe {
  background: rgba(247, 178, 193, var(--panel-alpha));
}

#wardrobe-root {
  position: absolute;
  inset: 0;
  z-index: var(--z-overlay);
  pointer-events: none;
}

/*
 * Docked to the bottom, NOT centred, and deliberately not blurred.
 *
 * This is the one layout rule the whole feature rests on. §6.1 says "the
 * character standing in the shop IS the preview — there is no mannequin, no
 * preview window", which is what earns the panel the right to have no
 * explanatory copy at all: she taps a hat and looks at her bear. Centred at
 * 760px the panel covered 57% of a laptop and 91% of a phone, with a 6px blur
 * over the rest, so the bear was not visible at ALL — and tapping a hat gave a
 * pre-reader nothing but a tick and a word she cannot read.
 *
 * So: the panel gets the bottom, the character keeps the top, and the scrim
 * fades to clear over her so the tint never touches the thing being previewed.
 */
.wr-scrim {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
  background: linear-gradient(
    to bottom,
    rgba(143, 160, 200, 0) 0%,
    rgba(143, 160, 200, 0) 34%,
    rgba(143, 160, 200, 0.34) 62%,
    rgba(143, 160, 200, 0.42) 100%
  );
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms var(--ease);
}

.wr-scrim.is-open {
  opacity: 1;
  pointer-events: auto;
}

.wr-scrim.is-open .wr-panel {
  transform: none;
}

.wr-panel {
  width: min(760px, 100%);
  /* Leaves the top ~38% of the screen to the bear at every viewport. The rack
     scrolls inside .wr-body, so a shorter panel costs reach, never content. */
  max-height: 62vh;
  gap: 0;
}

.wr-head {
  gap: 10px;
  padding-right: calc(var(--tool-size) + 14px);
}

.wr-purse {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: var(--tap-min);
  margin-left: auto;
  padding: 4px 16px 4px 12px;
  border-radius: var(--r-pill);
  background: rgba(255, 216, 102, 0.9); /* Butter */
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--ink-faint);
  line-height: 1;
}

/* The currency mark is an inline <svg>, not an emoji, so it needs a BOX: an
   svg with no width/height and no CSS size lays out at 0x0 and the price
   silently becomes a bare numeral. Same trick .chip-icon uses in styles.css. */
.wr-purse-icon,
.wr-cost-icon {
  display: block;
  flex: 0 0 auto;
}

.wr-purse-icon svg,
.wr-cost-icon svg {
  display: block;
  width: 100%;
  height: 100%;
}

.wr-purse-icon {
  width: calc(24px * var(--ui-scale));
  height: calc(24px * var(--ui-scale));
}

.wr-purse-count {
  font-size: var(--fs-lg);
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.wr-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* The inherited "there is more below" fade is a flex item here, so it has to
   eat the column gap as well as its own height to sit flush on the edge. */
.wr-body::after {
  margin-top: -38px;
}

.wr-rack {
  padding: 10px 10px 12px;
  border-radius: var(--r-lg);
  background: rgba(var(--panel-alt-rgb), 0.7);
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--ink-faint);
}

.wr-rack-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-size: var(--fs-md);
  font-weight: 800;
}

.wr-rack-icon {
  font-size: calc(22px * var(--ui-scale));
  line-height: 1;
}

/* One scroll direction in the whole panel. A horizontal rack inside a vertical
   scroller is the classic way to hide half a catalogue from a small hand. */
.wr-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 8px;
}

.wr-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: calc(94px * var(--ui-scale));
  padding: 5px;
  border-radius: var(--r-md);
  background: rgba(var(--panel-rgb), 0.92);
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--ink-faint);
}

/* Shape, not colour: a thing you do not own yet has a DASHED edge. */
.wr-tile[data-state="shop"],
.wr-tile[data-state="notyet"] {
  background: rgba(var(--panel-rgb), 0.55);
  box-shadow: none;
  outline: var(--line-w-thin) dashed var(--ink-faint);
  outline-offset: calc(var(--line-w-thin) * -1);
}

/* Worn: a ring AND the ✓ badge below. Either alone would be a colour signal. */
.wr-tile[data-state="worn"] {
  background: rgba(166, 227, 203, 0.85); /* Mint */
  box-shadow:
    inset 0 0 0 var(--line-w) var(--line),
    var(--drop-soft);
}

.wr-piece {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: calc(72px * var(--ui-scale));
  padding: 4px 2px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink);
  font-family: inherit;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
}

.wr-piece-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: calc(38px * var(--ui-scale));
  height: calc(38px * var(--ui-scale));
  font-size: calc(30px * var(--ui-scale));
  line-height: 1;
  text-rendering: auto;
}

.wr-piece-name {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: var(--fs-xs);
  font-weight: 700;
  line-height: 1.15;
  text-align: center;
}

.wr-piece--none .wr-glyph {
  width: 100%;
  height: 100%;
  color: var(--ink-soft);
}

.wr-badge {
  position: absolute;
  top: -6px;
  left: -6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: calc(26px * var(--ui-scale));
  height: calc(26px * var(--ui-scale));
  border-radius: var(--r-pill);
  background: var(--c-grass);
  box-shadow: 0 0 0 var(--line-w-thin) var(--line);
  color: var(--ink);
  pointer-events: none;
}

.wr-badge .wr-glyph {
  width: 78%;
  height: 78%;
}

.wr-chip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: var(--tap-min);
  padding: 4px 8px;
  border: 0;
  border-radius: var(--r-pill);
  background: rgba(255, 216, 102, 0.92); /* Butter */
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--line);
  color: var(--ink);
  font-family: inherit;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
}

.wr-chip--back {
  background: rgba(166, 227, 203, 0.92); /* Mint */
}

.wr-chip--back .wr-glyph {
  width: calc(20px * var(--ui-scale));
  height: calc(20px * var(--ui-scale));
}

/* "Not yet" is a PALE, DASHED chip carrying an extra tag. Three signals, none
   of them a hue, and no upsell anywhere near it. */
/*
 * Dashed, matching the dashed tile it sits in. The shortfall tag used to be the
 * only non-colour thing separating this from an affordable chip, and it is now
 * suppressed at a balance of zero (where it was a duplicate numeral) — so
 * without a dash here "you can't buy this yet" would come down to hue alone,
 * which §12.7 rules out.
 */
.wr-tile[data-state="notyet"] .wr-chip {
  flex-direction: column;
  gap: 1px;
  background: rgba(var(--panel-alt-rgb), 0.8);
  box-shadow: none;
  outline: var(--line-w-thin) dashed var(--ink-soft);
  outline-offset: calc(var(--line-w-thin) * -1);
}

.wr-cost {
  display: flex;
  align-items: center;
  gap: 3px;
}

.wr-cost-icon {
  width: calc(19px * var(--ui-scale));
  height: calc(19px * var(--ui-scale));
}

.wr-cost-num {
  font-size: var(--fs-sm);
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.wr-short {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.82;
}

.wr-short-plus {
  font-size: var(--fs-xs);
  font-weight: 900;
}

.wr-short .wr-cost-icon {
  width: calc(14px * var(--ui-scale));
  height: calc(14px * var(--ui-scale));
}

.wr-short .wr-cost-num {
  font-size: var(--fs-xs);
}

.wr-confirm {
  min-height: max(var(--tap-min), calc(64px * var(--ui-scale)));
  background: var(--c-grass);
  box-shadow:
    inset 0 0 0 var(--line-w) var(--line),
    var(--drop-soft);
  color: var(--ink);
}

.wr-glyph {
  display: block;
  width: calc(24px * var(--ui-scale));
  height: calc(24px * var(--ui-scale));
}

.wr-glyph--big {
  width: calc(40px * var(--ui-scale));
  height: calc(40px * var(--ui-scale));
}

.wr-glyph--tick {
  width: 62%;
  height: 62%;
}

.wr-colours {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 6px 8px;
  border-radius: var(--r-lg);
  background: rgba(var(--panel-rgb), 0.85);
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--ink-faint);
}

.wr-colours-lead {
  font-size: calc(24px * var(--ui-scale));
  line-height: 1;
}

.wr-swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  width: max(var(--tap-min), calc(48px * var(--ui-scale)));
  height: max(var(--tap-min), calc(48px * var(--ui-scale)));
  padding: 0;
  border: 0;
  border-radius: var(--r-pill);
  background: linear-gradient(135deg, var(--wr-main) 0 58%, var(--wr-trim) 58% 100%);
  box-shadow: inset 0 0 0 var(--line-w-thin) var(--line);
  color: var(--ink);
  cursor: pointer;
  touch-action: manipulation;
}

.wr-swatch[aria-pressed="true"] {
  box-shadow:
    inset 0 0 0 var(--line-w) var(--line),
    0 0 0 var(--sticker-rim) rgba(var(--panel-rgb), 0.95),
    0 0 0 calc(var(--sticker-rim) + var(--line-w-thin)) var(--line);
}

.wr-foot {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-top: 12px;
}

.wr-surprise,
.wr-done {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: max(var(--tap-min), calc(58px * var(--ui-scale)));
  padding: 0 18px;
  border: 0;
  border-radius: var(--r-pill);
  color: var(--ink);
  font-family: inherit;
  font-weight: 800;
  cursor: pointer;
  touch-action: manipulation;
}

.wr-surprise {
  background: var(--c-lilac);
  box-shadow:
    inset 0 0 0 var(--line-w-thin) var(--line),
    0 var(--lip) 0 var(--lip-color-warm);
}

.wr-done {
  flex: 1 1 auto;
  background: var(--c-grass);
  box-shadow:
    inset 0 0 0 var(--line-w-thin) var(--line),
    0 var(--lip) 0 rgba(79, 158, 68, 0.9);
}

.wr-surprise-icon,
.wr-done-icon {
  font-size: calc(22px * var(--ui-scale));
  line-height: 1;
}

.wr-surprise-word,
.wr-done-word {
  font-size: var(--fs-md);
  font-weight: 900;
}

/* -- motion ---------------------------------------------------------------- */

.wr-burst {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-md);
  pointer-events: none;
}

.wr-spark {
  position: absolute;
  top: 50%;
  left: 50%;
  font-size: calc(14px * var(--ui-scale));
  animation: wr-spark-out 600ms var(--ease) forwards;
  animation-delay: calc(var(--i) * 28ms);
}

.wr-burst-check {
  display: flex;
  align-items: center;
  justify-content: center;
  width: calc(52px * var(--ui-scale));
  height: calc(52px * var(--ui-scale));
  border-radius: var(--r-pill);
  background: var(--c-grass);
  box-shadow: 0 0 0 var(--line-w-thin) var(--line);
  color: var(--ink);
  animation: wr-pop 420ms var(--ease);
}

.wr-tile.is-new {
  animation: wr-pop 420ms var(--ease);
}

@keyframes wr-spark-out {
  from {
    opacity: 1;
    transform: translate(-50%, -50%) rotate(0deg) translateY(0) scale(0.6);
  }
  to {
    opacity: 0;
    transform: translate(-50%, -50%) rotate(calc(var(--i) * 60deg)) translateY(-42px) scale(1);
  }
}

@keyframes wr-pop {
  0% {
    transform: scale(0.86);
  }
  60% {
    transform: scale(1.06);
  }
  100% {
    transform: scale(1);
  }
}

.wr-chip.is-not-yet {
  animation: wr-nudge 420ms var(--ease);
}

/*
 * A hop TOWARD the purse, not a horizontal shake.
 *
 * The shake was the universal "wrong / rejected" gesture — the one a password
 * field makes when you get it wrong. GAME_DESIGN §0: "the worst outcome in this
 * game is 'let's try that again!' said cheerfully." Moving the price upward,
 * at the purse it needs to reach, points at the thing that has to grow instead
 * of slapping her hand. Same 420 ms, same soft chime.
 */
@keyframes wr-nudge {
  0%,
  100% {
    transform: translateY(0);
  }
  40% {
    transform: translateY(-5px);
  }
  70% {
    transform: translateY(-1px);
  }
}

.wr-piece:active,
.wr-chip:active,
.wr-swatch:active {
  transform: scale(0.96);
}

/* Calm mode and the OS setting say the same thing: keep every state readable,
   drop the travel. The check, the pop and the dashed edge all survive. */
html[data-motion="calm"] .wr-spark,
html[data-motion="calm"] .wr-scrim,
html[data-motion="calm"] .wr-panel {
  transition: none;
}

html[data-motion="calm"] .wr-spark {
  display: none;
}

html[data-motion="calm"] .wr-chip.is-not-yet {
  animation: none;
  box-shadow:
    inset 0 0 0 var(--line-w) var(--line),
    0 0 0 var(--sticker-rim) rgba(238, 107, 142, 0.35);
}

@media (prefers-reduced-motion: reduce) {
  .wr-spark {
    display: none;
  }

  .wr-scrim,
  .wr-panel,
  .wr-tile.is-new,
  .wr-burst-check,
  .wr-chip.is-not-yet {
    animation: none;
    transition: none;
  }

  .wr-piece:active,
  .wr-chip:active,
  .wr-swatch:active {
    transform: none;
  }
}

/* -- phone landscape: vertical room is the scarce thing ------------------- */
@media (max-height: 480px) and (max-width: 950px) {
  .wr-rack {
    padding: 8px 8px 10px;
  }

  .wr-body {
    gap: 10px;
  }

  /* Bottom-docking would leave the bear a letterbox slit here, so the panel
     takes a side instead and she keeps a full-height view of what she is
     dressing. Same rule as above, rotated. */
  .wr-scrim {
    align-items: stretch;
    justify-content: flex-end;
    background: linear-gradient(
      to right,
      rgba(143, 160, 200, 0) 0%,
      rgba(143, 160, 200, 0) 38%,
      rgba(143, 160, 200, 0.34) 62%,
      rgba(143, 160, 200, 0.42) 100%
    );
  }

  .wr-panel {
    width: min(470px, 58%);
    max-height: 100%;
  }
}

/* -- high-contrast / forced colours: state must survive a repaint --------- */
@media (forced-colors: active) {
  .wr-tile,
  .wr-chip,
  .wr-swatch {
    forced-color-adjust: none;
  }

  .wr-tile[data-state="worn"] {
    outline: 3px solid CanvasText;
  }
}
`;

function injectStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}
