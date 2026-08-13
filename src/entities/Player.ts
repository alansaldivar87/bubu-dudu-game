import * as THREE from 'three';
import type { InputController } from '../core/InputController';
import { createHeroRig, type CharacterRig } from '../characters/CharacterRig';

export type PlayerTuning = {
  speed: number;
  dashMultiplier: number;
  acceleration: number;
};

export type ArenaBounds = {
  halfWidth: number;
  halfDepth: number;
};

/** World ground height under an XZ position. */
export type GroundSampler = (x: number, z: number) => number;

export class Player {
  readonly group = new THREE.Group();
  readonly velocity = new THREE.Vector3();

  private readonly move = new THREE.Vector2();
  private readonly targetVelocity = new THREE.Vector3();
  // Visuals live behind the CharacterRig seam so final art swaps cleanly.
  private readonly rig: CharacterRig;

  constructor(rig: CharacterRig = createHeroRig()) {
    this.rig = rig;
    this.group.add(this.rig.group);
  }

  update(
    delta: number,
    elapsed: number,
    input: InputController,
    tuning: PlayerTuning,
    bounds: ArenaBounds,
    ground: GroundSampler,
    cameraYaw = 0,
  ): void {
    input.readMovement(this.move);
    const dash = input.isDashHeld() ? tuning.dashMultiplier : 1;
    // Input is camera-relative: rotating the stick vector by the camera heading
    // keeps "left" pointing screen-left however far the right stick has orbited.
    const sin = Math.sin(cameraYaw);
    const cos = Math.cos(cameraYaw);
    this.targetVelocity
      .set(this.move.x * cos + this.move.y * sin, 0, -this.move.x * sin + this.move.y * cos)
      .multiplyScalar(tuning.speed * dash);

    const smoothing = 1 - Math.exp(-tuning.acceleration * delta);
    this.velocity.lerp(this.targetVelocity, smoothing);
    this.group.position.addScaledVector(this.velocity, delta);

    this.group.position.x = THREE.MathUtils.clamp(this.group.position.x, -bounds.halfWidth + 0.8, bounds.halfWidth - 0.8);
    this.group.position.z = THREE.MathUtils.clamp(this.group.position.z, -bounds.halfDepth + 0.8, bounds.halfDepth - 0.8);

    if (this.velocity.lengthSq() > 0.001) {
      // The rigs are modeled facing -Z, so the heading that maps (0,0,-1) onto
      // the velocity is atan2(-x, -z). Dropping the x sign mirrors the turn and
      // makes her moonwalk sideways when you press left or right.
      this.group.rotation.y = Math.atan2(-this.velocity.x, -this.velocity.z);
    }

    // Ride the heightfield instead of a flat floor; the bob rides on top of it.
    this.group.position.y =
      ground(this.group.position.x, this.group.position.z) +
      0.06 +
      Math.sin(elapsed * 9) * Math.min(this.velocity.length() / 40, 0.08);
    this.rig.animate(delta, elapsed, this.velocity.length());
  }

  dispose(): void {
    this.rig.dispose();
  }
}
