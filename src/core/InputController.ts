import * as THREE from 'three';
import { ACTIONS, ACTION_BY_CODE, type ActionId, type ActionSpec } from './actions';

/**
 * One on-screen thumbstick. Pointer drag becomes a clamped unit vector in
 * screen axes (+x right, +y DOWN) — the same convention the keyboard fallback
 * uses, so callers can add the two together.
 */
class VirtualStick {
  readonly value = new THREE.Vector2();

  /**
   * 0..1 deflection of THIS stick alone. Deliberately separate from
   * `readMovement()`, which sums the keyboard in and normalises — see the
   * warning in `updateRun()`.
   */
  get magnitude(): number {
    return this.value.length();
  }

  private pointerId: number | null = null;
  private centerX = 0;
  private centerY = 0;
  private radius = 1;

  private readonly onDown = (event: PointerEvent) => {
    event.preventDefault();
    const rect = this.base.getBoundingClientRect();
    this.pointerId = event.pointerId;
    this.centerX = rect.left + rect.width / 2;
    this.centerY = rect.top + rect.height / 2;
    this.radius = rect.width * 0.42;
    try {
      this.base.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }
    this.moveTo(event.clientX, event.clientY);
  };

  private readonly onMove = (event: PointerEvent) => {
    if (this.pointerId === null || event.pointerId !== this.pointerId) return;
    event.preventDefault();
    this.moveTo(event.clientX, event.clientY);
  };

  private readonly onUp = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return;
    event.preventDefault();
    this.pointerId = null;
    this.value.set(0, 0);
    this.updateKnob();
  };

  constructor(
    private readonly base: HTMLElement,
    private readonly knob: HTMLElement,
  ) {
    this.base.addEventListener('pointerdown', this.onDown);
    this.base.addEventListener('pointermove', this.onMove);
    this.base.addEventListener('pointerup', this.onUp);
    this.base.addEventListener('pointercancel', this.onUp);
  }

  dispose(): void {
    this.base.removeEventListener('pointerdown', this.onDown);
    this.base.removeEventListener('pointermove', this.onMove);
    this.base.removeEventListener('pointerup', this.onUp);
    this.base.removeEventListener('pointercancel', this.onUp);
  }

  private moveTo(clientX: number, clientY: number): void {
    this.value.set((clientX - this.centerX) / this.radius, (clientY - this.centerY) / this.radius);
    if (this.value.lengthSq() > 1) this.value.normalize();
    this.updateKnob();
  }

  private updateKnob(): void {
    // Proportional, not a hardcoded 38px: the stick is now 118–156px depending
    // on breakpoint, and a fixed travel makes the knob under-shoot badly on a
    // tablet — the stick looks broken because the knob never reaches the rim.
    // 0.6 of the input radius keeps the knob (46% of the ring) inside the ring
    // at full deflection.
    //
    // `radius` is only assigned on pointerdown; updateKnob also runs from onUp,
    // where `value` is (0,0), so a stale radius cannot matter.
    const travel = this.radius * 0.6;
    this.knob.style.transform = `translate(calc(-50% + ${this.value.x * travel}px), calc(-50% + ${this.value.y * travel}px))`;
  }
}

export type InputElements = {
  /** Left stick: character movement. */
  moveStick: HTMLElement;
  moveKnob: HTMLElement;
  /** Right stick: camera orbit. */
  lookStick: HTMLElement;
  lookKnob: HTMLElement;
  /**
   * Container the action buttons are BUILT into (it is emptied first). The
   * controller renders them from `ACTIONS` rather than reading them out of the
   * markup, so a button can never advertise a key it is not bound to.
   */
  actionCluster: HTMLElement;
  /**
   * Optional container for `slot: 'trigger'` buttons. When present the Run pill
   * builds HERE — above the move stick, under the left thumb — instead of in
   * the action cluster on the far side of the screen. Absent = old behaviour.
   */
  triggerDock?: HTMLElement;
  /**
   * Desktop mouse-look surface (the canvas): drag to swing the camera, wheel
   * or ctrl+wheel (trackpad pinch) to zoom. Also the touch pinch-to-zoom
   * surface: two fingers down on it swing the arm in/out instead of orbiting.
   */
  lookSurface?: HTMLElement;
};

/** Live state of one bound verb. */
type ActionState = {
  down: boolean;
  /** Latched on the rising edge, cleared by consumePressed(). */
  pressed: boolean;
  /**
   * Monotonic rising-edge count. Never cleared, so a second observer (the voice)
   * can see a press WITHOUT stealing it from the system that acts on it — the
   * jump edge belongs to `Player`, and Bubu still has to grunt when it happens.
   */
  presses: number;
  button: HTMLElement | null;
};

export class InputController {
  private readonly keys = new Set<string>();
  private readonly keyVector = new THREE.Vector2();
  private readonly moveStick: VirtualStick;
  private readonly lookStick: VirtualStick;
  /** Mouse-look pixels banked since the last consumeLookDrag(). */
  private readonly lookDrag = new THREE.Vector2();
  private lookDragPointer: number | null = null;

  /**
   * Every pointer currently down on the look surface, keyed by pointer id.
   * Tracked independently of `lookDragPointer` so a second finger landing
   * mid-swing is recognised as the start of a pinch rather than silently
   * stealing the drag.
   */
  private readonly pinchPointers = new Map<number, THREE.Vector2>();
  /** Two-finger distance last frame; 0 whenever fewer than two are down. */
  private pinchLastDistance = 0;
  /** Pinch spread banked since the last consumePinchZoom(): +px = fingers spreading (zoom in). */
  private pinchZoomDrag = 0;
  /** Wheel / trackpad-pinch zoom banked since the last consumeWheelZoom(): +value = zoom in. */
  private wheelZoomDrag = 0;

  /**
   * Double-tap/double-click zoom recenter. A lost-zoom five-year-old has no
   * other way back to a known-good distance, so this is a required affordance
   * (kids-ux-guardian), not a nicety. Tracked from the SAME pointerdown stream
   * as pinch/swing rather than a separate `dblclick` listener: `dblclick`'s
   * synthesis from touch is inconsistent across browsers once a pointer is
   * captured, while raw pointerdown timing/distance works identically for a
   * real double-click and a double-tap.
   */
  private static readonly DOUBLE_TAP_MS = 350;
  private static readonly DOUBLE_TAP_RADIUS_PX = 40;
  private lastTapTime = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  /** Latched by a double-tap/double-click; consumeZoomReset() reads and clears it. */
  private zoomResetRequested = false;

  private readonly actions = new Map<ActionId, ActionState>(
    ACTIONS.map((action) => [
      action.id,
      { down: false, pressed: false, presses: 0, button: null },
    ]),
  );
  /** Pointer handlers per button, kept so dispose() can unbind them. */
  private readonly buttonTeardown: (() => void)[] = [];

  // Some environments (soft keyboards, IMEs, synthetic events) send an empty
  // event.code; normalize event.key to the equivalent code so input still works.
  private static keyCode(event: KeyboardEvent): string {
    if (event.code) return event.code;
    const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
    if (/^[A-Z]$/.test(key)) return `Key${key}`;
    if (key === ' ') return 'Space';
    if (key === 'Shift') return 'ShiftLeft';
    return key; // ArrowUp etc. already match their code names.
  }

  // Space USED to mean dash. It is now jump, and Shift alone is run/dash — the
  // motor grew a real jump arc (§4.2) and one key cannot mean both. Every
  // binding now comes from `ACTIONS`; nothing here names a key.
  private readonly onKeyDown = (event: KeyboardEvent) => {
    const code = InputController.keyCode(event);
    const repeat = this.keys.has(code);
    this.keys.add(code);
    const id = ACTION_BY_CODE.get(code);
    if (!id) return;
    // Rising edge only: holding a key must not re-trigger every frame.
    this.press(id, !repeat && !event.repeat);
    if (code === 'Space') event.preventDefault(); // stop Space scrolling the page
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    const code = InputController.keyCode(event);
    this.keys.delete(code);
    const id = ACTION_BY_CODE.get(code);
    if (id) this.release(id);
  };

  private readonly onLookDragDown = (event: PointerEvent) => {
    this.pinchPointers.set(event.pointerId, new THREE.Vector2(event.clientX, event.clientY));
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }

    if (this.pinchPointers.size >= 2) {
      // Second finger down: hand off from single-finger swing to pinch, so the
      // two gestures never fight over the same drag delta.
      this.lookDragPointer = null;
      this.pinchLastDistance = this.pinchDistance();
    } else if (this.lookDragPointer === null) {
      this.lookDragPointer = event.pointerId;
      // Only the FIRST finger of a fresh gesture counts as a tap — the second
      // finger of a pinch lands here too (pinchPointers.size still reads 1
      // for it on some browsers' event ordering) but must not double-count.
      this.checkDoubleTap(event.clientX, event.clientY);
    }
  };

  private checkDoubleTap(x: number, y: number): void {
    const now = performance.now();
    const dx = x - this.lastTapX;
    const dy = y - this.lastTapY;
    if (
      now - this.lastTapTime <= InputController.DOUBLE_TAP_MS &&
      Math.hypot(dx, dy) <= InputController.DOUBLE_TAP_RADIUS_PX
    ) {
      this.zoomResetRequested = true;
      this.lastTapTime = 0; // consumed: a third tap starts a fresh pair, not another reset
    } else {
      this.lastTapTime = now;
      this.lastTapX = x;
      this.lastTapY = y;
    }
  }

  private readonly onLookDragMove = (event: PointerEvent) => {
    if (this.pinchPointers.has(event.pointerId)) {
      this.pinchPointers.set(event.pointerId, new THREE.Vector2(event.clientX, event.clientY));
    }
    if (this.pinchPointers.size >= 2) {
      const distance = this.pinchDistance();
      // First sample after a finger joins has no prior distance to diff against.
      if (this.pinchLastDistance > 0) this.pinchZoomDrag += distance - this.pinchLastDistance;
      this.pinchLastDistance = distance;
      return; // Pinching: don't also feed the single-finger swing below.
    }
    if (this.lookDragPointer === null || event.pointerId !== this.lookDragPointer) return;
    this.lookDrag.x += event.movementX ?? 0;
    this.lookDrag.y += event.movementY ?? 0;
  };

  private readonly onLookDragUp = (event: PointerEvent) => {
    this.pinchPointers.delete(event.pointerId);
    if (this.pinchPointers.size < 2) this.pinchLastDistance = 0;
    if (event.pointerId === this.lookDragPointer) this.lookDragPointer = null;
    // One finger still down after a pinch ends: let it resume the swing rather
    // than requiring a fresh tap.
    if (this.lookDragPointer === null && this.pinchPointers.size === 1) {
      for (const id of this.pinchPointers.keys()) this.lookDragPointer = id;
    }
  };

  private readonly onWheel = (event: WheelEvent) => {
    // Must preventDefault: browsers treat ctrl+wheel (how trackpad pinch is
    // reported) as a page-zoom gesture by default, and a plain wheel would
    // scroll whatever page the canvas sits in.
    event.preventDefault();
    // deltaMode 0 = pixels (typical trackpad and most mice), 1 = lines
    // (some mice), 2 = pages. Normalize to a pixel-ish scale so a line-mode
    // wheel notch feels roughly like a pixel-mode trackpad swipe.
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1;
    // Natural scroll: wheel/pinch "down" (positive deltaY) zooms OUT, matching
    // maps and most creative tools — same sign convention as pinchZoomDrag,
    // where fingers spreading apart (zoom IN) is positive.
    this.wheelZoomDrag += -event.deltaY * scale;
  };

  private pinchDistance(): number {
    const points = [...this.pinchPointers.values()];
    return points.length >= 2 ? points[0].distanceTo(points[1]) : 0;
  }

  constructor(private readonly elements: InputElements) {
    this.moveStick = new VirtualStick(elements.moveStick, elements.moveKnob);
    this.lookStick = new VirtualStick(elements.lookStick, elements.lookKnob);
    this.buildButtons(elements.actionCluster, elements.triggerDock);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    elements.lookSurface?.addEventListener('pointerdown', this.onLookDragDown);
    elements.lookSurface?.addEventListener('pointermove', this.onLookDragMove);
    elements.lookSurface?.addEventListener('pointerup', this.onLookDragUp);
    elements.lookSurface?.addEventListener('pointercancel', this.onLookDragUp);
    // { passive: false } is required for preventDefault() to take effect inside onWheel.
    elements.lookSurface?.addEventListener('wheel', this.onWheel, { passive: false });
  }

  /** Rising edge (`edge`) plus hold. Idempotent for a key already held down. */
  private press(id: ActionId, edge: boolean): void {
    const state = this.actions.get(id);
    if (!state) return;
    if (edge && !state.down) {
      state.pressed = true;
      state.presses += 1;
    }
    state.down = true;
    state.button?.classList.add('is-pressed');
  }

  private release(id: ActionId): void {
    const state = this.actions.get(id);
    if (!state) return;
    state.down = false;
    state.button?.classList.remove('is-pressed');
  }

  /**
   * Build the gamepad cluster from the binding table: a trigger row above a
   * face-button diamond, each circle carrying its icon, its name and its keycap.
   * The legend cannot drift from the binding because both are the same row.
   */
  private buildButtons(container: HTMLElement, dock?: HTMLElement): void {
    container.replaceChildren();
    const triggers = document.createElement('div');
    triggers.className = 'trigger-row';
    const diamond = document.createElement('div');
    diamond.className = 'face-diamond';
    container.append(triggers, diamond);

    // When a dock is supplied, trigger-slot buttons build over there instead.
    // The in-cluster row still exists and is collapsed by
    // `#action-cluster .trigger-row:empty { display: none }`, so no gap is left.
    let dockRow: HTMLElement | null = null;
    if (dock) {
      dock.replaceChildren();
      dockRow = document.createElement('div');
      dockRow.className = 'trigger-row';
      dock.append(dockRow);
    }

    for (const spec of ACTIONS) {
      const button = this.createButton(spec);
      const parent = spec.slot === 'trigger' ? (dockRow ?? triggers) : diamond;
      parent.append(button);
      const state = this.actions.get(spec.id);
      if (state) state.button = button;
    }
  }

  private createButton(spec: ActionSpec): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `action-${spec.id}`;
    button.className = `action-btn action-btn--${spec.id} slot-${spec.slot}`;
    button.dataset.action = spec.id;
    button.title = `${spec.description} (${spec.keyLabel})`;
    button.setAttribute('aria-label', `${spec.label}. ${spec.description}. Key ${spec.keyLabel}`);

    const icon = document.createElement('span');
    icon.className = 'action-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = spec.icon;

    const label = document.createElement('span');
    label.className = 'action-label';
    label.textContent = spec.label;

    const key = document.createElement('kbd');
    key.className = 'action-key';
    key.textContent = spec.keyLabel;

    button.append(icon, label, key);

    if (spec.latch) {
      // Toggle, not press-and-hold. Deliberately does NOT go through
      // press()/release(): keeping the latch out of ActionState means a stray
      // Shift keyup cannot silently cancel a latch the player set by tapping,
      // and a latched run survives the player lifting every finger.
      const toggle = (event: PointerEvent) => {
        event.preventDefault();
        this.runLatched = !this.runLatched;
        button.classList.toggle('is-pressed', this.runLatched);
        this.syncRunVisual();
      };
      button.addEventListener('pointerdown', toggle);
      this.buttonTeardown.push(() => button.removeEventListener('pointerdown', toggle));
      return button;
    }

    const down = (event: PointerEvent) => {
      event.preventDefault();
      this.press(spec.id, true);
    };
    const up = (event: PointerEvent) => {
      event.preventDefault();
      this.release(spec.id);
    };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('pointerleave', up);
    this.buttonTeardown.push(() => {
      button.removeEventListener('pointerdown', down);
      button.removeEventListener('pointerup', up);
      button.removeEventListener('pointercancel', up);
      button.removeEventListener('pointerleave', up);
    });

    return button;
  }

  /* --- run ------------------------------------------------------------------
     Three sources, one state:

       stick   pushed to the rim and held there    (primary, touch)
       latch   the Run pill, tapped on/tapped off  (fallback, touch + a11y)
       key     Shift, momentary                    (keyboard, unchanged)

     The stick path is the one that matters: it needs no second thumb, so
     steering and running are a single motion. Holding a separate trigger while
     steering with the other thumb is a two-hand differentiation task that a
     five-year-old does not reliably have.

     Force/pressure is deliberately NOT a source. Most hardware reports a
     constant 0.5, so a pressure route would be a control that silently does not
     exist on most devices. If it is ever added it may only ACCELERATE
     engagement, never be the sole way in.
  --------------------------------------------------------------------------- */

  /** Deflection at which the stick starts a run. */
  private static readonly RUN_ENGAGE = 0.82;
  /**
   * ...and the lower one at which it stops. The gap is the whole trick: with a
   * single threshold, a thumb resting near the rim crosses it several times a
   * second and the run state strobes — visibly in the animation state machine
   * and audibly if it ever drives a voice line.
   */
  private static readonly RUN_RELEASE = 0.65;
  /** A flick past the rim while turning is not a request to run. */
  private static readonly RUN_DWELL_MS = 140;

  private stickRunActive = false;
  private stickPastEdgeSince = 0;
  private runLatched = false;

  /** Call once per frame from `Game.update`, BEFORE `readMovement()`. */
  updateRun(nowMs: number = performance.now()): void {
    // !!! moveStick.magnitude, NOT readMovement().length().
    // readMovement() sums keyVector + stick and normalises, so a single WASD
    // press is magnitude 1.0 by construction — reading it here would put the
    // keyboard into a permanent run and make Shift meaningless.
    const magnitude = this.moveStick.magnitude;

    if (this.stickRunActive) {
      if (magnitude < InputController.RUN_RELEASE) {
        this.stickRunActive = false;
        this.stickPastEdgeSince = 0;
      }
    } else if (magnitude >= InputController.RUN_ENGAGE) {
      if (this.stickPastEdgeSince === 0) this.stickPastEdgeSince = nowMs;
      else if (nowMs - this.stickPastEdgeSince >= InputController.RUN_DWELL_MS) {
        this.stickRunActive = true;
      }
    } else {
      this.stickPastEdgeSince = 0;
    }

    this.syncRunVisual();
  }

  /**
   * Running is shown three ways — the stick ring appears, it spins, and the
   * pill slides on — so the state survives colour-blindness AND reduced motion.
   */
  private syncRunVisual(): void {
    const running = this.isRunning();
    this.elements.moveStick.classList.toggle('is-running', running);
    const button = this.actions.get('run')?.button;
    button?.classList.toggle('is-running', running);
    button?.classList.toggle('is-auto', this.stickRunActive && !this.runLatched);
    button?.setAttribute('aria-pressed', String(running));
  }

  /** Latch OR stick OR key. */
  isRunning(): boolean {
    return this.runLatched || this.stickRunActive || this.isHeld('run');
  }

  /**
   * Set the run latch directly. `simulatePress('run')` presses and releases, so
   * it cannot express a SUSTAINED run — this is the honest hook for a test or a
   * scripted demo that needs the player to keep running.
   */
  setRunLatched(on: boolean): void {
    if (this.runLatched === on) return;
    this.runLatched = on;
    this.actions.get('run')?.button?.classList.toggle('is-pressed', on);
    this.syncRunVisual();
  }

  /** Movement intent in screen axes (+y = away from the camera is -y). */
  readMovement(target: THREE.Vector2): THREE.Vector2 {
    this.keyVector.set(0, 0);
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) this.keyVector.x -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) this.keyVector.x += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) this.keyVector.y -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) this.keyVector.y += 1;

    target.copy(this.keyVector).add(this.moveStick.value);
    if (target.lengthSq() > 1) target.normalize();
    return target;
  }

  /**
   * Camera intent as a rate, -1..1 (+x = swing right, +y = push stick down).
   * Right stick, or Q/E + R/F on the keyboard.
   */
  readLook(target: THREE.Vector2): THREE.Vector2 {
    this.keyVector.set(0, 0);
    if (this.keys.has('KeyQ')) this.keyVector.x -= 1;
    if (this.keys.has('KeyE')) this.keyVector.x += 1;
    if (this.keys.has('KeyR')) this.keyVector.y -= 1;
    if (this.keys.has('KeyF')) this.keyVector.y += 1;

    target.copy(this.keyVector).add(this.lookStick.value);
    if (target.lengthSq() > 1) target.normalize();
    return target;
  }

  /** Mouse-look pixels banked since the last call; reading them clears them. */
  consumeLookDrag(target: THREE.Vector2): THREE.Vector2 {
    target.copy(this.lookDrag);
    this.lookDrag.set(0, 0);
    return target;
  }

  /**
   * Two-finger pinch spread banked since the last call, in screen pixels;
   * reading clears it. Positive = fingers spread apart (zoom in), negative =
   * fingers pinched together (zoom out).
   */
  consumePinchZoom(): number {
    const value = this.pinchZoomDrag;
    this.pinchZoomDrag = 0;
    return value;
  }

  /**
   * Mouse-wheel / trackpad-pinch zoom banked since the last call; reading
   * clears it. Positive = zoom in, matching `consumePinchZoom()`'s sign.
   */
  consumeWheelZoom(): number {
    const value = this.wheelZoomDrag;
    this.wheelZoomDrag = 0;
    return value;
  }

  /**
   * True once when a double-tap/double-click landed on the look surface since
   * the last call; reading it clears the latch. The recenter affordance for a
   * player who has zoomed somewhere she can't find her way back from.
   */
  consumeZoomReset(): boolean {
    const value = this.zoomResetRequested;
    this.zoomResetRequested = false;
    return value;
  }

  /** Is this verb currently held (key or button)? */
  isHeld(id: ActionId): boolean {
    return this.actions.get(id)?.down ?? false;
  }

  /** True once per press; reading it CLEARS the latch. One consumer per action. */
  consumePressed(id: ActionId): boolean {
    const state = this.actions.get(id);
    if (!state?.pressed) return false;
    state.pressed = false;
    return true;
  }

  /**
   * Total presses since load — never cleared, so this is the read for observers
   * that must not steal the edge from whoever acts on it (the voice watches
   * every action; `Player` still consumes the jump).
   */
  pressCount(id: ActionId): number {
    return this.actions.get(id)?.presses ?? 0;
  }

  /**
   * Tap an action programmatically (test hooks, scripted demos). Press and
   * release in one call: the edge latch and the press count both advance, and
   * nothing is left stuck down — a held `run` that never lifts would keep the
   * player sprinting for the rest of the capture.
   */
  simulatePress(id: ActionId): void {
    this.press(id, true);
    this.release(id);
  }

  // --- `PlayerInput` structural adapters (entities/Player.ts) ---

  isDashHeld(): boolean {
    return this.isRunning();
  }

  isJumpHeld(): boolean {
    return this.isHeld('jump');
  }

  /** True once per press; reading it clears the latch (feeds the jump buffer). */
  consumeJumpPressed(): boolean {
    return this.consumePressed('jump');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.moveStick.dispose();
    this.lookStick.dispose();
    for (const teardown of this.buttonTeardown) teardown();
    this.buttonTeardown.length = 0;
    this.elements.actionCluster.replaceChildren();
    this.elements.triggerDock?.replaceChildren();
    this.elements.lookSurface?.removeEventListener('pointerdown', this.onLookDragDown);
    this.elements.lookSurface?.removeEventListener('pointermove', this.onLookDragMove);
    this.elements.lookSurface?.removeEventListener('pointerup', this.onLookDragUp);
    this.elements.lookSurface?.removeEventListener('pointercancel', this.onLookDragUp);
    this.elements.lookSurface?.removeEventListener('wheel', this.onWheel);
    this.pinchPointers.clear();
  }
}
