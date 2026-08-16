/**
 * ScreenMode — the "watch it like a movie" controls.
 *
 * Alan asked (2026-08-15) for player-facing controls like a video player's:
 * make it big, pop it out, put it on the TV. Exactly one of those three is a
 * thing a web page is allowed to do on its own, and this class draws that line
 * so the UI never offers a button that cannot work:
 *
 *   fullscreen   YES — Fullscreen API, plus a screen wake lock and an
 *                orientation hold, all behind the one HUD button.
 *   pop out      YES on Chrome 116+ desktop — Document Picture-in-Picture. The
 *                real DOM moves into the floating window, so the game stays
 *                PLAYABLE there. (The other PiP — canvas.captureStream() into a
 *                <video> — gives a picture she cannot touch, which for a game is
 *                a demo, not a feature. Deliberately not built.)
 *   cast to TV   NO. Not available to any page: Remote Playback only remotes a
 *                <video> with a URL source, and a live canvas stream is not one.
 *                The route is Chrome's own ⋮ → Cast → Cast tab, which is
 *                user-initiated by design. The settings panel says so in words
 *                aimed at a grown-up; there is no button here to pretend
 *                otherwise.
 *
 * Self-contained like the other overlays: it owns its listeners, feature-detects
 * everything, swallows every rejection (a denied fullscreen or a refused wake
 * lock is a normal Tuesday, not an error), and reports state through one event
 * so both the HUD button and the settings panel read the same truth.
 *
 * Web APIs are declared structurally below rather than leaned on from lib.dom —
 * Document PiP is not in the TypeScript DOM lib at all, and the wake-lock and
 * orientation shapes move between lib versions. A local type cannot rot when
 * TypeScript upgrades.
 */

/** Fired on every state change. `detail` is the same object as `diagnostics()`. */
export const SCREEN_CHANGE = 'bubu:screen-change';

export type ScreenDiagnostics = {
  /** The Fullscreen API is present AND permitted in this document. */
  canFullscreen: boolean;
  /** Document Picture-in-Picture is available (Chrome 116+ desktop). */
  canPopOut: boolean;
  fullscreen: boolean;
  poppedOut: boolean;
  /** A screen wake lock is currently held — the display will not sleep. */
  wakeLock: boolean;
};

/* Structural shapes for the three APIs, so none of this depends on lib.dom. */

type WakeLockSentinelLike = {
  readonly released: boolean;
  release(): Promise<void>;
};

type WakeLockLike = {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
};

type OrientationLike = {
  readonly type: string;
  lock?(orientation: string): Promise<void>;
  unlock?(): void;
};

/** The elements whose text this class keeps in sync on the HUD button. */
const ICON_SELECTOR = '.tool-icon';
const LABEL_SELECTOR = '.tool-label';

export class ScreenMode extends EventTarget {
  /** The pop-out window while one is open, else null. */
  private popOut: Window | null = null;
  private wakeLock: WakeLockSentinelLike | null = null;
  /** Mirrors <html>'s classes and data-* into the pop-out document; see `mirrorRoot`. */
  private rootObserver: MutationObserver | null = null;
  private disposed = false;

  private readonly onFullscreenChange = (): void => {
    void this.syncWakeLock();
    this.emit();
  };

  /**
   * A wake lock is released automatically whenever the document is hidden, and
   * is NOT reinstated on the way back. Without this the screen sleeps the first
   * time she switches app and comes back.
   */
  private readonly onVisibilityChange = (): void => {
    void this.syncWakeLock();
  };

  /**
   * Keyboard listeners live on the OPENER's window — InputController,
   * SettingsPanel, MapOverlay and WardrobeUi all bind `window.keydown`. A key
   * pressed inside the pop-out window is delivered to THAT window and would
   * never reach any of them, so the pop-out's keys are cloned across. One
   * forwarder here beats re-binding four systems to a window that may not exist.
   */
  private readonly forwardKey = (event: Event): void => {
    // Duck-typed on purpose. The pop-out is a SEPARATE REALM: its keydown events
    // are built by its own window, so `event instanceof KeyboardEvent` — which
    // tests the OPENER's constructor — is false for every real key she presses,
    // and an instanceof guard here silently swallowed all of them. Test caught
    // it: the forwarder ran and forwarded nothing.
    const key = event as Partial<KeyboardEvent>;
    if (typeof key.code !== 'string' || event.defaultPrevented) return;
    window.dispatchEvent(
      new KeyboardEvent(event.type, {
        key: key.key,
        code: key.code,
        repeat: key.repeat,
        altKey: key.altKey,
        ctrlKey: key.ctrlKey,
        metaKey: key.metaKey,
        shiftKey: key.shiftKey,
        cancelable: true,
      }),
    );
  };

  private readonly onPopOutClosed = (): void => {
    this.restore();
  };

  /**
   * @param app The element that moves into the pop-out window — `#app`, which
   *   holds the canvas, the HUD, the controls and every overlay. Moving the
   *   whole thing (rather than the canvas alone) is what keeps the game playable
   *   in the floating window instead of merely visible.
   */
  constructor(private readonly app: HTMLElement) {
    super();
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /* -- capability ------------------------------------------------------- */

  /**
   * False on iPhone Safari (which grants fullscreen to <video> only) and inside
   * any iframe lacking `allow="fullscreen"`. The button hides rather than
   * failing silently — a control that does nothing is worse than no control.
   */
  static get canFullscreen(): boolean {
    return document.fullscreenEnabled === true &&
      typeof document.documentElement.requestFullscreen === 'function';
  }

  static get canPopOut(): boolean {
    return typeof window.documentPictureInPicture?.requestWindow === 'function';
  }

  /** Nothing to offer at all — hide the control entirely. */
  static get available(): boolean {
    return ScreenMode.canFullscreen || ScreenMode.canPopOut;
  }

  /* -- state ------------------------------------------------------------- */

  get isFullscreen(): boolean {
    return document.fullscreenElement !== null;
  }

  get isPoppedOut(): boolean {
    return this.popOut !== null;
  }

  diagnostics(): ScreenDiagnostics {
    return {
      canFullscreen: ScreenMode.canFullscreen,
      canPopOut: ScreenMode.canPopOut,
      fullscreen: this.isFullscreen,
      poppedOut: this.isPoppedOut,
      wakeLock: this.wakeLock !== null && !this.wakeLock.released,
    };
  }

  /* -- fullscreen -------------------------------------------------------- */

  /**
   * One tap, three effects: fullscreen, the screen stays awake, and the
   * orientation stops flipping. They belong together — every one of them is
   * part of "stop being a web page for a while".
   *
   * Not awaited by callers: the button is a toggle, and the state it reflects
   * arrives via `fullscreenchange` either way.
   */
  toggleFullscreen(): void {
    if (this.isFullscreen) {
      this.unlockOrientation();
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (!ScreenMode.canFullscreen) return;
    // documentElement, not #app: everything the player can see or touch is
    // inside it, and there is no layout to get wrong.
    void document.documentElement
      .requestFullscreen({ navigationUI: 'hide' })
      .then(() => this.lockOrientation())
      .catch(() => {});
  }

  /**
   * HOLD the orientation she is already in; do not force landscape.
   *
   * The game lays out in portrait too (styles.css §14 has the portrait block),
   * so forcing landscape would spin the world on a child holding a tablet
   * upright — a worse bug than the one this fixes. What it does fix is the
   * mid-play flip when she leans over, which in a 3D game costs her the shot she
   * was lining up. Desktop rejects `lock()` outright; that is expected and
   * ignored.
   */
  private lockOrientation(): void {
    const orientation = screen.orientation as unknown as OrientationLike | undefined;
    if (typeof orientation?.lock !== 'function') return;
    const want = orientation.type.startsWith('portrait') ? 'portrait' : 'landscape';
    void orientation.lock(want).catch(() => {});
  }

  private unlockOrientation(): void {
    const orientation = screen.orientation as unknown as OrientationLike | undefined;
    try {
      orientation?.unlock?.();
    } catch {
      // Not supported here. The lock dies with the fullscreen session anyway.
    }
  }

  /* -- pop-out window ---------------------------------------------------- */

  /**
   * Must run synchronously off the click: `requestWindow` consumes the user
   * gesture, and anything awaited before it spends that gesture first and gets
   * the request rejected. Hence `.then()` rather than `async`/`await` here.
   */
  togglePopOut(): void {
    if (this.popOut) {
      this.closePopOut();
      return;
    }
    const api = window.documentPictureInPicture;
    if (!api) return;
    // Fullscreen and a floating window are contradictory requests; the newer one
    // wins.
    if (this.isFullscreen) void document.exitFullscreen().catch(() => {});
    void api
      .requestWindow({
        width: Math.max(320, Math.round(this.app.clientWidth * 0.6)),
        height: Math.max(240, Math.round(this.app.clientHeight * 0.6)),
      })
      .then((win) => this.adopt(win))
      .catch(() => {});
  }

  private adopt(win: Window): void {
    if (this.disposed) {
      win.close();
      return;
    }
    this.popOut = win;
    ScreenMode.copyStyles(win);
    this.mirrorRoot(win);
    win.document.body.append(this.app);
    win.addEventListener('keydown', this.forwardKey);
    win.addEventListener('keyup', this.forwardKey);
    win.addEventListener('pagehide', this.onPopOutClosed, { once: true });
    void this.syncWakeLock();
    this.emit();
  }

  private closePopOut(): void {
    const win = this.popOut;
    // Move the DOM home BEFORE the window dies. A canvas destroyed along with
    // its document does not come back.
    this.restore();
    win?.close();
  }

  /** Idempotent: `close()` fires `pagehide`, so this runs twice on a manual close. */
  private restore(): void {
    const win = this.popOut;
    this.popOut = null;
    this.rootObserver?.disconnect();
    this.rootObserver = null;
    if (win) {
      win.removeEventListener('keydown', this.forwardKey);
      win.removeEventListener('keyup', this.forwardKey);
    }
    // prepend, not append: `#app` is the first child of <body> and the module
    // script is the second. Appending would reverse them.
    if (this.app.ownerDocument !== document || this.app.parentElement !== document.body) {
      document.body.prepend(this.app);
    }
    void this.syncWakeLock();
    if (win) this.emit();
  }

  /**
   * The pop-out is a separate document with its own empty <head>. Every rule the
   * game has lives in the opener's sheets, so they are copied verbatim; a sheet
   * we are not allowed to read (cross-origin) is re-linked by href instead.
   */
  private static copyStyles(win: Window): void {
    for (const sheet of Array.from(document.styleSheets)) {
      let text: string | null = null;
      try {
        text = Array.from(sheet.cssRules)
          .map((rule) => rule.cssText)
          .join('\n');
      } catch {
        text = null;
      }
      if (text !== null) {
        const style = win.document.createElement('style');
        style.textContent = text;
        win.document.head.append(style);
        continue;
      }
      if (!sheet.href) continue;
      const link = win.document.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      win.document.head.append(link);
    }
  }

  /**
   * Settings are carried on the ROOT element — `data-motion`, `data-text-size`,
   * `data-hand`, `lang`, and the `hud-dimmed` / `is-down` classes. SettingsPanel
   * writes them to the opener's <html>, which the pop-out document does not
   * share, so Calm mode and Big Text would silently stop working in the floating
   * window. Mirror them, and keep mirroring while the window is open.
   */
  private mirrorRoot(win: Window): void {
    const source = document.documentElement;
    const target = win.document.documentElement;
    const sync = (): void => {
      target.className = source.className;
      target.lang = source.lang;
      for (const name of source.getAttributeNames()) {
        if (name.startsWith('data-')) target.setAttribute(name, source.getAttribute(name) ?? '');
      }
    };
    sync();
    this.rootObserver = new MutationObserver(sync);
    this.rootObserver.observe(source, { attributes: true });
  }

  /* -- wake lock --------------------------------------------------------- */

  /**
   * Held only while she is actually in big-screen or pop-out mode — that is the
   * moment she asked the device to behave like a television. Holding it for the
   * whole session would keep a tablet's screen lit long after she has wandered
   * off, which is somebody else's battery.
   */
  private async syncWakeLock(): Promise<void> {
    const want =
      !this.disposed &&
      (this.isFullscreen || this.isPoppedOut) &&
      document.visibilityState === 'visible';

    if (want) {
      if (this.wakeLock && !this.wakeLock.released) return;
      const api = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;
      if (!api) return;
      try {
        this.wakeLock = await api.request('screen');
      } catch {
        // Denied, or the document went hidden mid-request. Nothing else cares.
        this.wakeLock = null;
      }
      return;
    }

    const held = this.wakeLock;
    this.wakeLock = null;
    if (held && !held.released) await held.release().catch(() => {});
  }

  /* -- wiring ------------------------------------------------------------ */

  /**
   * Owns the HUD button outright — its click, its icon, its word and its
   * pressed state — because the button's meaning IS this class's state. Hides it
   * when the platform offers nothing (iPhone Safari).
   *
   * The button is fullscreen-first and falls back to pop-out, so the single most
   * likely tap always does the most useful thing available.
   */
  bindTrigger(trigger: HTMLElement): void {
    if (!ScreenMode.available) {
      trigger.hidden = true;
      return;
    }
    trigger.addEventListener('click', () => {
      if (ScreenMode.canFullscreen) this.toggleFullscreen();
      else this.togglePopOut();
    });
    const sync = (): void => {
      const on = this.isFullscreen || this.isPoppedOut;
      const icon = trigger.querySelector(ICON_SELECTOR);
      const label = trigger.querySelector(LABEL_SELECTOR);
      // Two words a five-year-old reads without help, and an icon that carries
      // the meaning on its own for the one who cannot (§0).
      if (icon) icon.textContent = on ? '⤡' : '⛶';
      if (label) label.textContent = on ? 'Back' : 'Big';
      trigger.setAttribute('aria-pressed', String(on));
      trigger.setAttribute('aria-label', on ? 'Leave big screen' : 'Big screen');
    };
    this.addEventListener(SCREEN_CHANGE, sync);
    sync();
  }

  dispose(): void {
    this.disposed = true;
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.closePopOut();
    void this.syncWakeLock();
  }

  private emit(): void {
    this.dispatchEvent(
      new CustomEvent<ScreenDiagnostics>(SCREEN_CHANGE, { detail: this.diagnostics() }),
    );
  }
}
