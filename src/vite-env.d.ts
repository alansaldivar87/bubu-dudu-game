/// <reference types="vite/client" />

/*
 * The hand-maintained mirror of the runtime globals `Game.ts` publishes.
 *
 * Subsystem rows deliberately borrow the REAL exported types via inline
 * `import(...)` rather than restating their fields. Seven builders land systems
 * in parallel here; every field restated by hand is a field that silently rots
 * the moment its owner adds one, and the rot only surfaces as a tsc failure in
 * somebody else's file. Inline import types keep this a global script (no
 * top-level import — that would make it a module and drop `interface Window`
 * augmentation on the floor) while making drift a compile error at the source.
 */

interface ThreeGameDiagnostics {
  frame: number;
  elapsed: number;
  score: number;
  targetScore: number;
  complete: boolean;
  /**
   * Time of day (core/WorldClock.ts). Present from frame one and the input every
   * NPC schedule resolves against, so a capture can assert the hour it asked for
   * rather than inferring it from what the town happens to be doing.
   */
  clock: import('./core/WorldClock').WorldClockDiagnostics;
  player: {
    position: { x: number; y: number; z: number };
    speed: number;
    /** Named street whose right-of-way contains the player, or null off-road (streetNames.ts). */
    street: string | null;
    /** Venue id whose shop floor the player is standing on, or null on the street. */
    interior: string | null;
  };
  /**
   * The follow camera's indoor state (systems/InteriorCamera.ts). `interiorWeight`
   * is 0 outdoors and 1 once the short indoor arm is fully in; `clearance` is the
   * fraction of that arm the room's walls left standing; `throughDoorway` is true
   * while the arm is trailing out through the open door instead of being cut.
   */
  camera: {
    interiorWeight: number;
    clearance: number;
    throughDoorway: boolean;
    y: number;
    /** Street-arm length, world units (systems/CameraRig.ts's pinch/wheel zoom band, 7..32). */
    zoomRadius: number;
  };
  renderer: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
    /**
     * Screen-space grade state. `calls`/`triangles` above are blind to it —
     * post adds fullscreen passes, not draw calls — so this row is the only
     * way a capture can tell a running stack from a bypassed one.
     */
    post: {
      tier: 'off' | 'mobile' | 'desktop';
      /** Effect names merged into the pass, in chain order. Empty when off. */
      effects: string[];
      passes: number;
    };
  };
  canvas: {
    clientWidth: number;
    clientHeight: number;
    width: number;
    height: number;
    dpr: number;
  };
  /**
   * Fullscreen / pop-out / wake lock (systems/ScreenMode.ts). Published because
   * "is it actually fullscreen" is otherwise unprovable from pixels alone — the
   * canvas fills its box either way, and the capability flags record WHY a
   * control is missing on a given browser instead of leaving it a mystery.
   */
  screen: import('./systems/ScreenMode').ScreenDiagnostics;
  /** Costumes and Petals — see docs/WARDROBE.md §8.4. */
  wardrobe?: {
    /** Current balance. */
    petals: number;
    /** Pieces owned, including free and granted. */
    owned: number;
    /** Sockets currently filled, 0..7. */
    worn: number;
    /** COSTUMES.length — catches an accidental catalogue truncation. */
    catalogue: number;
    /** Pieces the rack is currently offering (grows as grant sources register). */
    forSale: number;
    /** Meshes the costume layer has added across all rigs. 2 per worn piece. */
    meshes: number;
  };
  /**
   * Populated once the World system exists; props stream in after frame one, so
   * poll `world.ready` before trusting any count. Flat `WorldStats` totals and the
   * per-subsystem rows are merged into one object (§5.3) so `world.ready` and
   * `world.npcs.rendered` read the same way.
   */
  world?: import('./world/World').WorldStats & import('./world/World').WorldSubsystemStats;
  /** Kinematic motor + collider broadphase (§5.3). Present from frame one. */
  physics?: {
    stepIndex: number;
    substepsLastFrame: number;
    grounded: boolean;
    verticalVelocity: number;
    stepUps: number;
    surface: string;
    /** Monotonic total of mid-air (double) jumps performed by the player. */
    airJumps: number;
    colliders: number;
    triggers: number;
    queries: number;
    /** False until `World.populate()` finishes and bakes the grid. */
    baked: boolean;
    companionGrounded: boolean;
  };
  /** Punch/mallet combat counters. `hits` counts props connected with, not swings. */
  combat?: { swings: number; hits: number; mallet: boolean };
  /**
   * The opening cinematic (systems/IntroSequence.ts).
   *
   * `active` is the gate every capture waits on: while it is true a dark curtain
   * is over the canvas, and `canvas.screenshot()` would read that as a blank
   * render and fail the CLAUDE.md contract for a reason unrelated to the change
   * under test. Wait for `intro.active === false` before photographing anything.
   */
  intro: import('./systems/IntroSequence').IntroDiagnostics;
  /**
   * The title card on screen (systems/PlaceTitles.ts): which place it names, at
   * what opacity, and how blurred the world behind it is. `here` is the place the
   * player is actually standing in, announced or not, so a probe can assert the
   * region/venue lookup without waiting for a card.
   */
  titles: import('./systems/PlaceTitles').PlaceTitlesDiagnostics;
  /**
   * Character voice + gesture counters (systems/VoiceBank.ts). `source` is
   * `'samples'` when a real syllable bank decoded and `'synth'` when Bubu is
   * babbling procedurally — the latter is normal on a clean clone, because the
   * voice files are gitignored (src/assets/voice/README.md). `lines` counts
   * utterances actually played, so it stays 0 until the audio context unlocks.
   */
  audio?: {
    source: 'samples' | 'synth';
    samples: number;
    lines: number;
    /** Wave/talk overlays the rig actually accepted (refusals are not counted). */
    gestures: number;
    /** Whether the original main-theme loop (systems/MusicSystem.ts) is playing. */
    musicPlaying: boolean;
  };
}

interface ThreeGameTestHooks {
  /** Re-seed the game RNG; all gameplay randomness must flow through it. */
  seed(value: number): void;
  /**
   * Jump to a named state for baselines. THROWS on an unknown name — a silent
   * no-op hook captures the spawn point and produces a flaky baseline (CLAUDE.md).
   * Call `states()` for the live list.
   */
  setState(name: string): void;
  /** Every name `setState` accepts, including venue interiors and street vantages. */
  states(): string[];
  /** Drop the pair at an arbitrary world point — cheap deterministic shopfront shots. */
  teleport(x: number, z: number): void;
  /**
   * End the opening cinematic now, landing the camera where the flight was
   * headed. Exactly what a tap on the screen does. `setState` and `teleport`
   * call it for you; this is for a probe that wants the played game without a
   * state jump. Idempotent.
   */
  skipIntro(): void;
  /** Replay the opening cinematic from the top, curtain and all. */
  playIntro(): void;
  /**
   * Announce the place the pair is standing in, exactly as walking in would —
   * region card outdoors, name-and-purpose card plus scene blur indoors. Runs the
   * real `announce` path, so a probe never has to walk a boundary and wait out
   * the 0.3 s stability gate.
   */
  announcePlace(): void;
  /**
   * The road cross-section at a point: nearest class, the band covering it, and
   * the lateral offset from that road's centre line. `cls` is null past every
   * right of way. Lets a probe assert geometry — "the boulevard has a planted
   * median here" — against the profile tables instead of against pixels.
   */
  roadProfileAt(
    x: number,
    z: number,
  ): { cls: string | null; band: string | null; lateral: number };
  /**
   * The terrain grade audit: worst grade on any carriageway and any footway,
   * how many 1 m samples exceed the 8 % cap (must be 0), and the district's
   * relief. Walks the road graph rather than a fixed rectangle, so it stays
   * honest when the lattice changes.
   */
  gradeReport(): {
    cap: number;
    maxCarriageway: number;
    atCarriageway: readonly [number, number];
    carriagewaySamples: number;
    maxSidewalk: number;
    atSidewalk: readonly [number, number];
    sidewalkSamples: number;
    samplesOverCap: number;
    outsideDistrict: {
      maxGrade: number;
      at: readonly [number, number];
      samples: number;
      samplesOverCap: number;
    };
    districtRelief: number;
    reliefMin: number;
    reliefMax: number;
    maxTerrainGrade: number;
    atTerrain: readonly [number, number];
  };
  /**
   * The zoning decision, block by block: which zone each block drew, which
   * interior its alley bisects, how deep the shopfront strips came out, and the
   * totals — including the two that are hard invariants, `downgraded` and
   * `violations` (both must be 0 for a build to be legal under §D.5).
   */
  zoningReport(): {
    blocks: {
      cx: number;
      cz: number;
      zone: 'civic' | 'commercial' | 'residential' | 'park';
      interiorX: number;
      interiorZ: number;
      alleyAxis: 'x' | 'z' | null;
      stripDepth: number;
      highwayVetoed: boolean;
      civicPromoted: boolean;
      plots: number;
      blocked: number;
    }[];
    totals: {
      blocks: number;
      civic: number;
      commercial: number;
      residential: number;
      park: number;
      plots: number;
      commercialPlots: number;
      downgraded: number;
      violations: number;
      kerbBays: number;
      alleyBays: number;
      alleys: number;
      highwayVetoed: number;
      civicPromoted: number;
      highwayBlocked: number;
    };
  };
  /** Cap the townsfolk instanced batch. Simulation is unaffected. */
  setNpcCount(count: number): void;
  /**
   * Where every simulated townsperson is standing and what they are doing.
   *
   * Covers the WHOLE population, not the render budget, because the bug this
   * exists to police -- somebody idling in a live traffic lane -- is a
   * simulation fact and stays true whether or not that agent is drawn this
   * frame. `surface` is the road band under their feet from
   * `surfaceAt`, so a probe can assert "no stationary NPC on a carriageway"
   * without re-deriving the road cross-section.
   *
   * `road` is the CLASS that band belongs to, and the band alone is not enough
   * without it: a service alley (§D.3) is a shared surface whose whole width is
   * a `travel` band, and standing on one is the intended behaviour, not the bug.
   * `'offroad'` when the point is past every right of way.
   */
  npcCensus(): {
    x: number;
    z: number;
    activity: string;
    speed: number;
    crossing: boolean;
    surface: string;
    road: string;
  }[];
  /** Freeze the simulation while continuing to render the current frame. */
  setPausedForScreenshot(paused: boolean): void;
  /**
   * Switch the post stack. `'off'` bypasses the composer entirely and renders
   * the pre-PostFx way, which is the A/B baseline the grade is measured
   * against. Caveat: `'off'` also has no MSAA (the WebGL context is created
   * with `antialias: false` now that the composer owns antialiasing), so edge
   * density is not comparable across tiers — colour and luminance are.
   */
  setPostTier(tier: 'off' | 'mobile' | 'desktop'): void;
  /**
   * Freeze ambient/idle animation time so screenshots are stable. Also LATCHES
   * the world clock at the current hour — it does not rewind it.
   */
  setReducedMotion(enabled: boolean): void;
  /**
   * Jump the town to a local hour, 0..24 fractional, keeping the day. THROWS
   * outside that range. Shop hours, staffing and NPC schedules all key off this,
   * so it is how a capture reaches "the bakery at opening time".
   */
  setHour(hour: number): void;
  /** Hide debug UI (lil-gui) before capturing. */
  hideDebugUi(hidden: boolean): void;
  /**
   * Pin every eyelid in the world — hero, townsfolk and fleet — to `lid`
   * (1 open .. 0 shut), or `null` to resume the natural cadence. A blink is
   * 0.185 s in 4.2 s, so this is the only way a capture can prove it.
   */
  setBlinkLid(lid: number | null): void;
  /** Reposition the follow camera (portrait/inspection captures). */
  setCameraOffset(x: number, y: number, z: number): void;
  /**
   * Zoom the follow camera exactly as a pinch or wheel gesture would:
   * `deltaRadius` is world units added to the current street-arm length,
   * clamped to the same 7..32 band the gesture is (systems/CameraRig.ts).
   * Positive zooms out, negative zooms in. Read the current length back from
   * `__THREE_GAME_DIAGNOSTICS__.camera.zoomRadius`.
   */
  setCameraZoom(deltaRadius: number): void;
  /** Throw a punch exactly as the J key would (rig cooldown still applies). */
  punch(): void;
  /**
   * Tap any bound action (`run`/`jump`/`punch`/`wave`/`talk`) through the real
   * input path — latch, then voice, then rig — so a probe cannot keep passing
   * after the binding breaks. THROWS on an unbound id; effects land next frame.
   */
  action(id: import('./core/actions').ActionId): void;
  /** The live binding table: assert printed keycaps against this, not markup. */
  bindings(): {
    id: import('./core/actions').ActionId;
    label: string;
    keyLabel: string;
    codes: string[];
    slot: import('./core/actions').ActionSlot;
  }[];
  /**
   * Set life directly. `hearts` 0 puts her in the sat-down "wait for a hug"
   * state; `rescues` is how many hugs the companion has left before she wakes
   * up at home. THROWS outside 0..max — a clamped setter would bake a capture
   * script's typo into a plausible-looking baseline.
   */
  setHearts(hearts: number, rescues?: number): void;
  /** Open or close the settings overlay. Opening pauses the simulation. */
  setSettingsOpen(open: boolean): void;
  isSettingsOpen(): boolean;
  /**
   * Open or close the map overlay (systems/MapOverlay.ts) — a top-down
   * reference view of the current world state (zoning, roads, every placed
   * building/venue, transit stops, player position). Opening pauses the
   * simulation, same as settings; the two overlays are mutually exclusive.
   */
  setMapOpen(open: boolean): void;
  isMapOpen(): boolean;
  /**
   * Open or close the dress-up rack (systems/WardrobeUi.ts). Pauses like the
   * other two full-screen overlays, and closing it reverts every piece she was
   * only trying on (docs/WARDROBE.md §6.1) — so a capture that wants a preview
   * on the rig must leave it open.
   */
  setWardrobeOpen(open: boolean): void;
  isWardrobeOpen(): boolean;
  /**
   * Latch running on without holding a pointer down — the same latch the Run
   * pill sets, so a running capture exercises the real path.
   */
  setRunLatched(on: boolean): void;
  /** True if ANY run source is live: the latch, the stick at the rim, or Shift. */
  isRunning(): boolean;
  /** Skip the meadow walk: put the mallet straight into the player's hand. */
  giveMallet(): void;
  /**
   * Nearest live unbroken hittable prop to the player, or null before the world
   * is populated. Live slots are scattered — probes navigate via this, not guesses.
   */
  nearestHittable(kind: 'tree' | 'breakable'): { x: number; z: number } | null;
}

/**
 * Document Picture-in-Picture (Chrome 116+). Not in TypeScript's DOM lib as of
 * 6.0, and `systems/ScreenMode.ts` feature-detects it at runtime — this only
 * gives the detection something to typecheck against. Optional on purpose: it is
 * absent in every other browser, and code that reads it must prove it exists.
 */
interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
  preferInitialWindowPlacement?: boolean;
}

interface DocumentPictureInPicture extends EventTarget {
  readonly window: Window | null;
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
}

interface Window {
  __THREE_GAME_DIAGNOSTICS__?: ThreeGameDiagnostics;
  __THREE_GAME_TEST_HOOKS__?: ThreeGameTestHooks;
  documentPictureInPicture?: DocumentPictureInPicture;
}
