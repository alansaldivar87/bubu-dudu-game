import * as THREE from 'three';
import { ACTIONS, ACTION_BY_CODE, type ActionId, type ActionSpec } from './actions';

/**
 * One on-screen thumbstick. Pointer drag becomes a clamped unit vector in
 * screen axes (+x right, +y DOWN) — the same convention the keyboard fallback
 * uses, so callers can add the two together.
 */
class VirtualStick {
  readonly value = new THREE.Vector2();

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
    const travel = 38;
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
  /** Desktop mouse-look surface (the canvas): drag to swing the camera. */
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
    this.lookDragPointer = event.pointerId;
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }
  };

  private readonly onLookDragMove = (event: PointerEvent) => {
    if (this.lookDragPointer === null || event.pointerId !== this.lookDragPointer) return;
    this.lookDrag.x += event.movementX ?? 0;
    this.lookDrag.y += event.movementY ?? 0;
  };

  private readonly onLookDragUp = (event: PointerEvent) => {
    if (event.pointerId !== this.lookDragPointer) return;
    this.lookDragPointer = null;
  };

  constructor(private readonly elements: InputElements) {
    this.moveStick = new VirtualStick(elements.moveStick, elements.moveKnob);
    this.lookStick = new VirtualStick(elements.lookStick, elements.lookKnob);
    this.buildButtons(elements.actionCluster);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    elements.lookSurface?.addEventListener('pointerdown', this.onLookDragDown);
    elements.lookSurface?.addEventListener('pointermove', this.onLookDragMove);
    elements.lookSurface?.addEventListener('pointerup', this.onLookDragUp);
    elements.lookSurface?.addEventListener('pointercancel', this.onLookDragUp);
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
  private buildButtons(container: HTMLElement): void {
    container.replaceChildren();
    const triggers = document.createElement('div');
    triggers.className = 'trigger-row';
    const diamond = document.createElement('div');
    diamond.className = 'face-diamond';
    container.append(triggers, diamond);

    for (const spec of ACTIONS) {
      const button = this.createButton(spec);
      (spec.slot === 'trigger' ? triggers : diamond).append(button);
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
    return this.isHeld('run');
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
    this.elements.lookSurface?.removeEventListener('pointerdown', this.onLookDragDown);
    this.elements.lookSurface?.removeEventListener('pointermove', this.onLookDragMove);
    this.elements.lookSurface?.removeEventListener('pointerup', this.onLookDragUp);
    this.elements.lookSurface?.removeEventListener('pointercancel', this.onLookDragUp);
  }
}
