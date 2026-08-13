import * as THREE from 'three';

/** Keeps the orbit off the ground and out of the player's scalp. */
const MIN_PITCH = THREE.MathUtils.degToRad(6);
const MAX_PITCH = THREE.MathUtils.degToRad(72);
/** How far past the player the camera aims, so the road ahead stays framed. */
const LOOK_AHEAD = 1.2;
/** Impact-shake length. Short and quadratic-decayed — a thump, not an earthquake. */
const SHAKE_DURATION = 0.28;

/**
 * Third-person orbit camera. The follow offset is stored in polar form
 * (radius / yaw / pitch) so the right stick can swing it around the player,
 * and `yaw` is published for gameplay to make movement camera-relative.
 */
export class CameraRig {
  private readonly desiredPosition = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();

  private radius = 1;
  private yawValue = 0;
  private pitch = 0;
  /** Horizontal length of `offset`, cached for the look-ahead direction. */
  private horizontal = 1;
  private shakeRemaining = 0;
  private shakeAmplitude = 0;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    offset = new THREE.Vector3(0, 9.5, 9.5),
  ) {
    this.setOffset(offset.x, offset.y, offset.z);
  }

  /** Camera heading in radians. Movement is rotated by this so "left" is always screen-left. */
  get yaw(): number {
    return this.yawValue;
  }

  /** Test-hook seam: portrait/inspection captures need a lower camera pitch. */
  setOffset(x: number, y: number, z: number): void {
    const horizontal = Math.hypot(x, z);
    this.radius = Math.hypot(horizontal, y);
    this.pitch = THREE.MathUtils.clamp(Math.atan2(y, horizontal), MIN_PITCH, MAX_PITCH);
    this.yawValue = horizontal > 1e-4 ? Math.atan2(x, z) : 0;
    this.applyOffset();
  }

  /** Right stick / mouse look: orbit around the player. Radians. */
  orbit(deltaYaw: number, deltaPitch: number): void {
    if (deltaYaw === 0 && deltaPitch === 0) return;
    this.yawValue += deltaYaw;
    this.pitch = THREE.MathUtils.clamp(this.pitch + deltaPitch, MIN_PITCH, MAX_PITCH);
    this.applyOffset();
  }

  /**
   * Impact screenshake: `strength` is the world-unit jitter amplitude. The
   * caller gates on reduced motion; the rig just plays what it's told.
   */
  impulse(strength: number): void {
    this.shakeRemaining = SHAKE_DURATION;
    this.shakeAmplitude = Math.max(this.shakeAmplitude, strength);
  }

  snapTo(target: THREE.Vector3): void {
    // Snaps are for captures — a mid-shake camera would wobble the baseline.
    this.shakeRemaining = 0;
    this.shakeAmplitude = 0;
    this.desiredPosition.copy(target).add(this.offset);
    this.camera.position.copy(this.desiredPosition);
    this.lookTarget.copy(target).add(new THREE.Vector3(0, 0.4, 0));
    this.camera.lookAt(this.lookTarget);
  }

  update(delta: number, target: THREE.Vector3, lag: number): void {
    this.desiredPosition.copy(target).add(this.offset);
    const factor = 1 - Math.exp(-delta / Math.max(0.001, lag));
    this.camera.position.lerp(this.desiredPosition, factor);
    // Aim just past the player, along the camera's own heading — a fixed -Z
    // lead would swing off to the side as soon as the orbit turns.
    const lead = LOOK_AHEAD / Math.max(this.horizontal, 1e-4);
    this.lookTarget.set(
      target.x - this.offset.x * lead,
      target.y + 0.35,
      target.z - this.offset.z * lead,
    );
    this.camera.lookAt(this.lookTarget);

    // Impact shake, applied AFTER lookAt so it jitters the frame, not the aim.
    // Deterministic (time-based sines, no rng); quadratic decay dies cleanly.
    if (this.shakeRemaining > 0) {
      this.shakeRemaining = Math.max(0, this.shakeRemaining - delta);
      const decay = this.shakeRemaining / SHAKE_DURATION;
      const amp = this.shakeAmplitude * decay * decay;
      const t = (SHAKE_DURATION - this.shakeRemaining) * 43;
      this.camera.position.x += Math.sin(t) * amp;
      this.camera.position.y += Math.sin(t * 1.31 + 1.7) * amp * 0.6;
      if (this.shakeRemaining === 0) this.shakeAmplitude = 0;
    }
  }

  private applyOffset(): void {
    this.horizontal = Math.cos(this.pitch) * this.radius;
    this.offset.set(
      Math.sin(this.yawValue) * this.horizontal,
      Math.sin(this.pitch) * this.radius,
      Math.cos(this.yawValue) * this.horizontal,
    );
  }
}
