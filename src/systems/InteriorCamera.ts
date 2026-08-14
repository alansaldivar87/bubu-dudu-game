import * as THREE from 'three';
import { CLEAR_HEIGHT, doorSpan, type PlacedVenue } from '../world/VenueCatalogue';

/**
 * The room, as the camera needs to see it.
 *
 * A venue's shell is a box with one hole in the front wall, so the camera does
 * not need the geometry — it needs five planes and the span of the doorway. That
 * is what this is: the axis-aligned room in the venue's OWN local frame, plus the
 * door's local-X span and head height, plus the world transform to get there.
 *
 * `floorY` is passed in rather than read off the venue because the venue matrix
 * is authored at y = 0 while the district sits on levelled pads: the player's own
 * feet are the only honest measure of which floor they are standing on.
 */
export interface RoomVolume {
  readonly venueId: string;
  readonly originX: number;
  readonly originZ: number;
  readonly yaw: number;
  readonly floorY: number;
  /** Inner half-extents, local X and Z. */
  readonly halfWidth: number;
  readonly halfDepth: number;
  readonly clearHeight: number;
  /** Local-X span of the doorway in the +Z (street) wall, and its head height. */
  readonly doorMinX: number;
  readonly doorMaxX: number;
  readonly doorHead: number;
}

/**
 * Clearance the camera keeps from every surface, in metres.
 *
 * 0.30 and not less: the near plane is 0.40, so a camera parked exactly on a wall
 * plane still renders the wall's own inside face, and the wall is 0.30 thick — a
 * smaller margin lets the frustum's near corners poke out into the street.
 */
const MARGIN = 0.3;

/**
 * Shortest arm the pull-in may leave, in metres.
 *
 * The player capsule's radius is 0.55, so anything below ~0.9 puts the camera
 * inside their own head. Backed into a corner the frame goes tight rather than
 * clipping through the shop wall — tight is a look, clipping is a bug.
 */
const MIN_ARM = 0.9;

/**
 * How far the camera rises as the arm is pulled all the way in, in metres.
 *
 * A shortened arm alone would end up staring at the back of the player's head.
 * Lifting as it shortens turns it into an over-the-shoulder frame instead, which
 * is the one third-person answer that survives a room this small.
 */
const SHOULDER_LIFT = 0.55;

/** Builds the camera's view of a venue. `floorY` is the player's own ground height. */
export function roomVolumeOf(venue: PlacedVenue, floorY: number): RoomVolume {
  const door = doorSpan(venue.spec);
  return {
    venueId: venue.spec.id,
    originX: venue.origin.x,
    originZ: venue.origin.z,
    yaw: venue.yaw,
    floorY,
    halfWidth: venue.roomBounds.max.x,
    halfDepth: venue.roomBounds.max.z,
    clearHeight: CLEAR_HEIGHT,
    doorMinX: door.min,
    doorMaxX: door.max,
    doorHead: door.head,
  };
}

/** World point → the room's local frame (floor at y = 0). */
export function toRoomLocal(room: RoomVolume, world: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const dx = world.x - room.originX;
  const dz = world.z - room.originZ;
  const c = Math.cos(room.yaw);
  const s = Math.sin(room.yaw);
  return out.set(dx * c - dz * s, world.y - room.floorY, dx * s + dz * c);
}

/**
 * Is this world point on the shop floor?
 *
 * Deliberately measured against the room's inner faces with no inset, so the test
 * flips exactly at the wall plane — which is where the doorway is. A player
 * standing in the door is *outside* by this test, and that is what makes the
 * transition read as walking in rather than as a switch thrown early.
 */
export function isInsideRoom(room: RoomVolume, x: number, y: number, z: number): boolean {
  const dx = x - room.originX;
  const dz = z - room.originZ;
  const c = Math.cos(room.yaw);
  const s = Math.sin(room.yaw);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const ly = y - room.floorY;
  return (
    Math.abs(lx) <= room.halfWidth &&
    Math.abs(lz) <= room.halfDepth &&
    // Generous vertically on purpose: the test exists to stop a camera dropping
    // indoors because someone walked over a cellar, not to police jump height.
    ly >= -1.0 &&
    ly <= room.clearHeight + 0.5
  );
}

/**
 * How far a world point is from the nearest side wall, in metres.
 *
 * Signed: negative once the point is past a wall. Used to pick which side of the
 * player the companion should stand on indoors — the flank with more floor wins,
 * so Dudu never gets pushed into a wall by a camera that only cares about itself.
 */
export function wallClearance(room: RoomVolume, x: number, z: number): number {
  const dx = x - room.originX;
  const dz = z - room.originZ;
  const c = Math.cos(room.yaw);
  const s = Math.sin(room.yaw);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.min(room.halfWidth - Math.abs(lx), room.halfDepth - Math.abs(lz));
}

export interface ArmResult {
  /** Fraction of the requested arm that survived, 0..1. 1 means nothing was in the way. */
  readonly scale: number;
  /** Extra height to add as the arm shortens — the over-the-shoulder lift. */
  readonly lift: number;
  /** True when the arm left through the doorway rather than being cut by a wall. */
  readonly throughDoor: boolean;
}

const localPivot = new THREE.Vector3();
const localDesired = new THREE.Vector3();

/**
 * How much of the camera arm fits in the room.
 *
 * Walks the segment from the player's head to where the camera wants to be and
 * finds the first of the room's five planes it crosses. One exception, and it is
 * the whole point of the feature: if it crosses the +Z wall *inside the doorway*
 * and below the door head, nothing is cut — the arm is allowed to trail out
 * through the open door, so a player stepping over the threshold keeps a camera
 * that is still outside on the pavement and slides in behind them.
 *
 * Pure function of the room and two points: no scene graph, no raycaster, no
 * per-frame allocation. The room is an axis-aligned box in its own frame, so this
 * is five divisions, not a mesh query.
 */
export function fitArmToRoom(
  room: RoomVolume,
  pivot: THREE.Vector3,
  desired: THREE.Vector3,
): ArmResult {
  toRoomLocal(room, pivot, localPivot);
  toRoomLocal(room, desired, localDesired);

  const limitX = room.halfWidth - MARGIN;
  const limitZ = room.halfDepth - MARGIN;
  const limitY = room.clearHeight - MARGIN;

  const crossing = (from: number, to: number, limit: number): number => {
    const span = to - from;
    if (Math.abs(span) < 1e-6) return 1;
    const t = (limit - from) / span;
    return t >= 0 && t < 1 ? t : 1;
  };

  const tx = crossing(localPivot.x, localDesired.x, localDesired.x > localPivot.x ? limitX : -limitX);
  const tz = crossing(localPivot.z, localDesired.z, localDesired.z > localPivot.z ? limitZ : -limitZ);
  const ty = crossing(localPivot.y, localDesired.y, localDesired.y > localPivot.y ? limitY : 0.35);
  const nearest = Math.min(tx, tz, ty);
  const frontWallFirst = tz === nearest && localDesired.z > localPivot.z;

  if (frontWallFirst && nearest < 1) {
    // The one exception: an arm leaving through the open door is not blocked.
    const x = localPivot.x + (localDesired.x - localPivot.x) * nearest;
    const y = localPivot.y + (localDesired.y - localPivot.y) * nearest;
    const inDoor =
      x >= room.doorMinX + MARGIN && x <= room.doorMaxX - MARGIN && y <= room.doorHead - MARGIN;
    if (inDoor) return { scale: 1, lift: 0, throughDoor: true };
  }

  const armLength = pivot.distanceTo(desired);
  const floor = armLength > 1e-4 ? Math.min(1, MIN_ARM / armLength) : 1;
  const scale = Math.max(floor, Math.min(1, nearest));
  return { scale, lift: (1 - scale) * SHOULDER_LIFT, throughDoor: false };
}
