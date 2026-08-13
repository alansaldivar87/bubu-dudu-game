import * as THREE from 'three';
import { createCompanionRig, type CharacterRig } from '../characters/CharacterRig';
import type { ArenaBounds, GroundSampler } from './Player';

const FOLLOW_DISTANCE = 1.6;
const FOLLOW_ACCELERATION = 8;

/**
 * Second character of the duo. Trails the player with a soft spring so the
 * pair reads as walking together rather than one dragging the other.
 */
export class Companion {
  readonly group = new THREE.Group();
  readonly velocity = new THREE.Vector3();

  private readonly rig: CharacterRig;
  private readonly targetPoint = new THREE.Vector3();
  private readonly toTarget = new THREE.Vector3();
  private readonly targetVelocity = new THREE.Vector3();

  constructor(rig: CharacterRig = createCompanionRig()) {
    this.rig = rig;
    this.group.add(this.rig.group);
  }

  snapBehind(playerPosition: THREE.Vector3): void {
    this.group.position.set(playerPosition.x - FOLLOW_DISTANCE, 0.06, playerPosition.z + FOLLOW_DISTANCE * 0.4);
    this.velocity.set(0, 0, 0);
  }

  update(
    delta: number,
    elapsed: number,
    playerPosition: THREE.Vector3,
    playerVelocity: THREE.Vector3,
    maxSpeed: number,
    bounds: ArenaBounds,
    ground: GroundSampler,
  ): void {
    // Aim for a point trailing the player's motion (or just beside them at rest).
    if (playerVelocity.lengthSq() > 0.01) {
      this.targetPoint.copy(playerVelocity).normalize().multiplyScalar(-FOLLOW_DISTANCE).add(playerPosition);
    } else {
      this.targetPoint.set(playerPosition.x - FOLLOW_DISTANCE, 0, playerPosition.z);
    }

    this.toTarget.subVectors(this.targetPoint, this.group.position);
    this.toTarget.y = 0;
    const distance = this.toTarget.length();
    // Dead zone so the companion settles instead of jittering on the target.
    const desiredSpeed = distance > 0.25 ? Math.min(distance * 3.2, maxSpeed) : 0;
    this.targetVelocity.copy(this.toTarget).normalize().multiplyScalar(desiredSpeed);
    if (desiredSpeed === 0) this.targetVelocity.set(0, 0, 0);

    const smoothing = 1 - Math.exp(-FOLLOW_ACCELERATION * delta);
    this.velocity.lerp(this.targetVelocity, smoothing);
    this.group.position.addScaledVector(this.velocity, delta);

    this.group.position.x = THREE.MathUtils.clamp(this.group.position.x, -bounds.halfWidth + 0.8, bounds.halfWidth - 0.8);
    this.group.position.z = THREE.MathUtils.clamp(this.group.position.z, -bounds.halfDepth + 0.8, bounds.halfDepth - 0.8);

    if (this.velocity.lengthSq() > 0.001) {
      // Rigs face -Z; see the matching note in Player.update.
      this.group.rotation.y = Math.atan2(-this.velocity.x, -this.velocity.z);
    }

    this.group.position.y =
      ground(this.group.position.x, this.group.position.z) +
      0.06 +
      Math.sin(elapsed * 9 + 1.7) * Math.min(this.velocity.length() / 40, 0.08);
    this.rig.animate(delta, elapsed, this.velocity.length());
  }

  dispose(): void {
    this.rig.dispose();
  }
}
