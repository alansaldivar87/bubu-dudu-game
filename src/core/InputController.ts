import * as THREE from 'three';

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
  dashButton: HTMLElement;
  /** Optional on-screen jump button (mobile). Keyboard jump works without it. */
  jumpButton?: HTMLElement;
  /** Optional on-screen punch button (mobile). Keyboard punch (J) works without it. */
  punchButton?: HTMLElement;
  /** Desktop mouse-look surface (the canvas): drag to swing the camera. */
  lookSurface?: HTMLElement;
};

export class InputController {
  private readonly keys = new Set<string>();
  private readonly keyVector = new THREE.Vector2();
  private readonly moveStick: VirtualStick;
  private readonly lookStick: VirtualStick;
  /** Mouse-look pixels banked since the last consumeLookDrag(). */
  private readonly lookDrag = new THREE.Vector2();
  private lookDragPointer: number | null = null;

  private dashDown = false;
  private jumpDown = false;
  /** Latched on the rising edge, cleared by consumeJumpPressed(). */
  private jumpPressed = false;
  private punchDown = false;
  /** Latched on the rising edge, cleared by consumePunchPressed(). */
  private punchPressed = false;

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
  // motor grew a real jump arc (§4.2) and one key cannot mean both.
  private readonly onKeyDown = (event: KeyboardEvent) => {
    const code = InputController.keyCode(event);
    const repeat = this.keys.has(code);
    this.keys.add(code);
    if (code === 'Space') {
      // Rising edge only: holding Space must not re-trigger every frame.
      if (!repeat && !event.repeat) this.jumpPressed = true;
      this.jumpDown = true;
      event.preventDefault(); // stop Space scrolling the page
    }
    if (code === 'ShiftLeft' || code === 'ShiftRight') this.dashDown = true;
    // J punches (E/F/Q/R are camera keys — don't fight them).
    if (code === 'KeyJ') {
      if (!repeat && !event.repeat) this.punchPressed = true;
      this.punchDown = true;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    const code = InputController.keyCode(event);
    this.keys.delete(code);
    if (code === 'Space') this.jumpDown = false;
    if (code === 'ShiftLeft' || code === 'ShiftRight') this.dashDown = false;
    if (code === 'KeyJ') this.punchDown = false;
  };

  private readonly onDashDown = (event: PointerEvent) => {
    event.preventDefault();
    this.dashDown = true;
  };

  private readonly onDashUp = (event: PointerEvent) => {
    event.preventDefault();
    this.dashDown = false;
  };

  private readonly onJumpDown = (event: PointerEvent) => {
    event.preventDefault();
    if (!this.jumpDown) this.jumpPressed = true;
    this.jumpDown = true;
  };

  private readonly onJumpUp = (event: PointerEvent) => {
    event.preventDefault();
    this.jumpDown = false;
  };

  private readonly onPunchDown = (event: PointerEvent) => {
    event.preventDefault();
    if (!this.punchDown) this.punchPressed = true;
    this.punchDown = true;
  };

  private readonly onPunchUp = (event: PointerEvent) => {
    event.preventDefault();
    this.punchDown = false;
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

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    elements.dashButton.addEventListener('pointerdown', this.onDashDown);
    elements.dashButton.addEventListener('pointerup', this.onDashUp);
    elements.dashButton.addEventListener('pointercancel', this.onDashUp);
    elements.dashButton.addEventListener('pointerleave', this.onDashUp);
    elements.jumpButton?.addEventListener('pointerdown', this.onJumpDown);
    elements.jumpButton?.addEventListener('pointerup', this.onJumpUp);
    elements.jumpButton?.addEventListener('pointercancel', this.onJumpUp);
    elements.jumpButton?.addEventListener('pointerleave', this.onJumpUp);
    elements.punchButton?.addEventListener('pointerdown', this.onPunchDown);
    elements.punchButton?.addEventListener('pointerup', this.onPunchUp);
    elements.punchButton?.addEventListener('pointercancel', this.onPunchUp);
    elements.punchButton?.addEventListener('pointerleave', this.onPunchUp);
    elements.lookSurface?.addEventListener('pointerdown', this.onLookDragDown);
    elements.lookSurface?.addEventListener('pointermove', this.onLookDragMove);
    elements.lookSurface?.addEventListener('pointerup', this.onLookDragUp);
    elements.lookSurface?.addEventListener('pointercancel', this.onLookDragUp);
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

  isDashHeld(): boolean {
    return this.dashDown;
  }

  isJumpHeld(): boolean {
    return this.jumpDown;
  }

  /** True once per press; reading it clears the latch (feeds the jump buffer). */
  consumeJumpPressed(): boolean {
    const pressed = this.jumpPressed;
    this.jumpPressed = false;
    return pressed;
  }

  /** True once per press; reading it clears the latch. */
  consumePunchPressed(): boolean {
    const pressed = this.punchPressed;
    this.punchPressed = false;
    return pressed;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.moveStick.dispose();
    this.lookStick.dispose();
    this.elements.dashButton.removeEventListener('pointerdown', this.onDashDown);
    this.elements.dashButton.removeEventListener('pointerup', this.onDashUp);
    this.elements.dashButton.removeEventListener('pointercancel', this.onDashUp);
    this.elements.dashButton.removeEventListener('pointerleave', this.onDashUp);
    this.elements.jumpButton?.removeEventListener('pointerdown', this.onJumpDown);
    this.elements.jumpButton?.removeEventListener('pointerup', this.onJumpUp);
    this.elements.jumpButton?.removeEventListener('pointercancel', this.onJumpUp);
    this.elements.jumpButton?.removeEventListener('pointerleave', this.onJumpUp);
    this.elements.punchButton?.removeEventListener('pointerdown', this.onPunchDown);
    this.elements.punchButton?.removeEventListener('pointerup', this.onPunchUp);
    this.elements.punchButton?.removeEventListener('pointercancel', this.onPunchUp);
    this.elements.punchButton?.removeEventListener('pointerleave', this.onPunchUp);
    this.elements.lookSurface?.removeEventListener('pointerdown', this.onLookDragDown);
    this.elements.lookSurface?.removeEventListener('pointermove', this.onLookDragMove);
    this.elements.lookSurface?.removeEventListener('pointerup', this.onLookDragUp);
    this.elements.lookSurface?.removeEventListener('pointercancel', this.onLookDragUp);
  }
}
