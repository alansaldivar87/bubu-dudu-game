import * as THREE from 'three';
import { InputController } from '../core/InputController';
import { ACTIONS, ACTION_BY_ID, type ActionId } from '../core/actions';
import { Loop } from '../core/Loop';
import { EXPOSURE, createRenderer, resizeRenderer } from '../core/Renderer';
import { POST_DEFAULTS, PostFx, type PostFxOptions, type PostTier } from '../core/PostFx';
import { isMobileViewport } from '../core/device';
import type { FrameContext } from '../core/types';
import { setBlinkOverride } from '../characters/blink';
import { START_HOUR, createWorldClock } from '../core/WorldClock';
import { Companion, FOLLOW_DISTANCE } from '../entities/Companion';
import { Pickup } from '../entities/Pickup';
import { Player, type ArenaBounds } from '../entities/Player';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import {
  isInsideRoom,
  roomVolumeOf,
  wallClearance,
  type RoomVolume,
} from '../systems/InteriorCamera';
import { COMPANION_ACTOR, CollisionSystem, PLAYER_ACTOR } from '../systems/CollisionSystem';
import { DebugTools, type DebugTuning } from '../systems/DebugTools';
import { Hud } from '../systems/Hud';
import { IntroSequence } from '../systems/IntroSequence';
import { MapOverlay } from '../systems/MapOverlay';
import { PlaceTitles, type PlaceContext } from '../systems/PlaceTitles';
import { WARDROBE_OPEN_CHANGE, WardrobeUi } from '../systems/WardrobeUi';
import { WardrobeSystem } from '../systems/economy/WardrobeSystem';
import { ScreenMode } from '../systems/ScreenMode';
import { SettingsPanel, type GameSettings } from '../systems/SettingsPanel';
import { createSeededRandom } from '../utils/random';
import { TOWN_NAME, regionAt, type Place } from '../world/places';
import {
  doorSpan,
  rotateLocalToWorld,
  type VenueKind,
  type VenueSpec,
} from '../world/VenueCatalogue';
import { World } from '../world/World';
import { streetAt } from '../world/streetNames';
import {
  cityLineClass,
  cityParkRect,
  footwayCentre,
  roadProfile,
  roadProfileAt,
  walkwayOffset,
} from '../world/RoadNetwork';
import { cityBlocks, cityPlots, zoningReport } from '../world/Zoning';
import { CITY, WORLD, gradeReport } from '../world/worldMap';

/** The whole heightfield is walkable; only the terrain edge is out of bounds. */
const ARENA: ArenaBounds = {
  halfWidth: WORLD.playableHalf,
  halfDepth: WORLD.playableHalf,
};

/** Right-stick orbit speed, radians per second at full deflection. */
const LOOK_YAW_RATE = 2.4;
const LOOK_PITCH_RATE = 1.4;
/** Mouse-look sensitivity, radians per pixel dragged across the canvas. */
const DRAG_YAW_RATE = 0.005;
const DRAG_PITCH_RATE = 0.003;
/**
 * Zoom sensitivity: world units of camera arm per pixel of two-finger pinch
 * spread, and per wheel-delta unit. `CameraRig`'s zoom band is 7..32 (span
 * 25), and a full-screen pinch is roughly 300-600px on a phone, so this rate
 * covers the whole range in one comfortable gesture without feeling twitchy
 * on a small nudge. The wheel rate is lower because a single notch is a much
 * smaller, more deliberate motion than a phone-width pinch.
 */
const PINCH_ZOOM_RATE = 0.06;
const WHEEL_ZOOM_RATE = 0.02;

/**
 * The two lattice lines through the town centre are `arterial`; everything else
 * is `street`. Every vantage below is anchored on one of the centre lines, so
 * they all measure against the boulevard, not the street.
 *
 * These used to be constants folded from `CITY.streetHalfWidth + sidewalkWidth`.
 * That was correct while every line was a street; the moment the centre pair
 * became a 25.00 boulevard it put SPAWN at 7.70 lateral — 0.20 OUTSIDE the 7.50
 * kerb, i.e. in the gutter of a live carriageway.
 */
const CENTRE_LINE = cityLineClass('x', CITY.centerX);
/** Half the right-of-way: the building line, and the junction box half-extent. */
const ROW_HALF = roadProfile(CENTRE_LINE).rightOfWay / 2;
/** Centre of the footway slab: halfway between kerb face and building line. */
const FOOTWAY_CENTRE = footwayCentre(CENTRE_LINE);
/** Zebra crossings sit just outside the junction box (§2: 1.20 setback, 3.60 deep). */
const CROSSWALK_CENTRE = ROW_HALF + 1.2 + 3.6 / 2;
/**
 * Centre of the *clear* walkway, straight off `RoadNetwork.walkwayOffset` so the
 * spawn and the sidewalk graph can never disagree: 7.70 on a street, 10.20 on a
 * boulevard. `FOOTWAY_CENTRE` is the geometric middle of the slab and sits
 * kerbside of this, where the furniture lattice puts lamp posts — fine for a
 * camera vantage, not for a point a character has to stand on.
 */
const WALKWAY_CENTRE = walkwayOffset(CENTRE_LINE);

/**
 * Where the world drops you: the east walkway of Boba Boulevard, 18 units south of
 * the Custard Boulevard crossing — the town centre (docs/STREETS.md), inside
 * `CityDistrict.DOWNTOWN_RADIUS` 96 so the surrounding plots build as commercial
 * mid-rise. The chase camera sits +17z behind, so frame one looks north straight up
 * the boulevard and through the signalised junction.
 *
 * On the through zone, not `FOOTWAY_CENTRE`: the furniture lattice stands lamp posts
 * at 6.00 lateral with a 0.75 collider, and the spawn must not land inside one.
 */
const SPAWN = { x: CITY.centerX + WALKWAY_CENTRE, z: CITY.centerZ + 18 };

/** The old spawn: open meadow, highway arc ~20 units north. Kept as a vantage. */
const MEADOW = { x: -8, z: 30 };

/**
 * Life, in hearts. Five is chosen so the row stays countable at a glance for a
 * five-year-old (three is stingy, and past about six the pips stop being a
 * number you can see and become a bar you have to read).
 */
const MAX_HEARTS = 5;

/**
 * How many times the companion can pick her up before she wakes up back home.
 * Deliberately generous — the hug IS the failure state, and it should be a
 * thing that happens to you rather than a resource you fear spending.
 */
const MAX_RESCUES = 3;

/**
 * Landmarks the test hooks can jump to. Every entry MUST visibly change the frame —
 * a state that does not is a no-op hook and is banned by CLAUDE.md.
 */
const VANTAGES: Record<string, { x: number; z: number }> = {
  meadow: MEADOW,
  city: { x: -118, z: -112 },
  farm: { x: 88, z: 58 },
  prairie: { x: 150, z: 140 },
  // Derived from the city lattice: (centerX, centerZ) is a four-way junction.
  'street-corner': { x: CITY.centerX + FOOTWAY_CENTRE, z: CITY.centerZ + FOOTWAY_CENTRE },
  crosswalk: { x: CITY.centerX, z: CITY.centerZ + CROSSWALK_CENTRE },
  // Mid-block on the east-west boulevard, far enough from a junction that the
  // planted median and the lane dashes run uninterrupted through the frame.
  arterial: { x: CITY.centerX - 72, z: CITY.centerZ },
  // §F.1. Standing ON the median, two blocks west of the square: the 25.00 ROW,
  // four travel lanes and the planted refuge are all in one frame, receding.
  'district:boulevard': { x: CITY.centerX - 40, z: CITY.centerZ },
  // §F.1. The boulevard crossing at kerb height — the signalised arterial x
  // arterial junction, and the 15.00 crossing split into two 7.50 halves.
  'district:boulevard-cross': { x: CITY.centerX + FOOTWAY_CENTRE, z: CITY.centerZ + ROW_HALF + 2 },
  // §C. On the east-west boulevard where it rides over Sunrise Rise, 3.76 m up
  // from the dome alone — the authored relief seen from the road that climbs it.
  // `district:hill` and `district:hilltop` frame the OTHER landform, Bellflower
  // Hill, and live in `ZONING_STATES` below because they resolve off the park
  // rectangle rather than off a literal.
  'district:relief': { x: CITY.centerX - 108, z: CITY.centerZ },
  // The footway beside the main street, where the sidewalk graph is busiest.
  'npc-crowd': { x: CITY.centerX - 16, z: CITY.centerZ + FOOTWAY_CENTRE },
  // Open meadow away from every road, so grass fills the near field.
  'grass-closeup': { x: 20, z: 60 },
  // Kerb, ramp and building wall in one frame (physics builder's demo state).
  'physics-playground': { x: CITY.centerX - 12.8, z: CITY.centerZ },
  // Just south-east of MALLET_SPOT, so the spinning mallet fills the frame.
  mallet: { x: -4.5, z: 39.5 },
};

/**
 * A vantage that aims: where the pair stands, and what the camera must face.
 *
 * The default chase offset is `(0, 9.5, 9.5)` — 45° of pitch, looking down the
 * −Z axis. Every zoning subject here is a ground-level thing (a 6.40 alley, a
 * 2.20 kerb bay) that a 45° camera photographs as roofs, and three of them sit
 * on whichever side of the player the lattice happened to put them, not on −Z.
 * So a zoning vantage carries `look` and `camera` and the state applies both:
 * the frame is aimed at the subject rather than at wherever the rig was left.
 */
interface AimedVantage {
  readonly x: number;
  readonly z: number;
  /** World point the camera is placed to face across the player. */
  readonly look: { x: number; z: number };
  /** Ground distance from player to camera, and camera height above the player. */
  readonly camera: { distance: number; height: number };
}

/**
 * Vantages that zoning has to answer for (§F.1).
 *
 * These are functions, not literals, for two reasons. They resolve at
 * `setState` time so this module never touches `Zoning` — and through it
 * `worldMap` — while it is still initialising, which is the circular-import
 * trap documented at the top of `RoadNetwork.ts`. And each one throws when
 * zoning produced nothing to look at, rather than silently leaving you at the
 * spawn point: a state that does not visibly change the frame is the no-op hook
 * CLAUDE.md bans, and it bakes a wrong screenshot into a baseline.
 */
const ZONING_STATES: Record<string, (world: World) => AimedVantage> = {
  // Standing a quarter of the way down a service alley, looking along it: the
  // 6.40 carriageway recedes between two rows of shopfront backs, with the
  // loading bays either side. Camera low (18° of pitch) — at the default 45°
  // the two roofs either side close over the corridor and eat the frame.
  'district:alley': () => {
    const block = cityBlocks().find((candidate) => candidate.alley);
    if (!block?.alley) {
      throw new Error("Test state 'district:alley': zoning produced no alleys");
    }
    const { ax, az, bx, bz } = block.alley;
    return {
      x: ax + (bx - ax) * 0.25,
      z: az + (bz - az) * 0.25,
      look: { x: ax + (bx - ax) * 0.95, z: az + (bz - az) * 0.95 },
      camera: { distance: 11, height: 3.6 },
    };
  },
  // Standing IN the kerbside bay, looking back at the shop that owns it, so the
  // frame reads bay → pavement → shopfront in that order. The first draft stood
  // at the midpoint of plot centre and bay, which is inside the building: the
  // capture was a blue wall from above and showed nothing it claimed to.
  'district:alley-parking': () => {
    const plot = cityPlots().find((candidate) => candidate.zone === 'commercial' && candidate.kerbBay);
    if (!plot?.kerbBay) {
      throw new Error("Test state 'district:alley-parking': no commercial plot has a kerbside bay");
    }
    return {
      x: plot.kerbBay.x,
      z: plot.kerbBay.z,
      look: { x: plot.x, z: plot.z },
      // 8 up rather than 5: at 5 the frame looked straight down the street to the
      // downtown towers and drew 848 k triangles, over the 750 k desktop budget.
      // The extra pitch drops the far horizon out of frame without losing the bay.
      camera: { distance: 11, height: 8 },
    };
  },
  // The civic core, from the pavement rather than from inside it: `yaw` points a
  // plot's model +Z at the street, so stepping half the plot depth plus a
  // pavement out along that heading puts the whole frontage in frame.
  'district:civic-square': () => {
    const plot = cityPlots().find(
      (candidate) => candidate.zone === 'civic' && !candidate.highwayBlocked,
    );
    if (!plot) {
      throw new Error("Test state 'district:civic-square': zoning produced no buildable civic plot");
    }
    const step = plot.depth / 2 + 8;
    return {
      x: plot.x + Math.sin(plot.yaw) * step,
      z: plot.z + Math.cos(plot.yaw) * step,
      look: { x: plot.x, z: plot.z },
      camera: { distance: 15, height: 8 },
    };
  },
  // §C.9. Standing at the park's east entrance, looking west down the line
  // `z = -160` would have taken if the super-block had not swallowed it.
  //
  // This is the state that proves the truncation is a DECISION and not a hole:
  // the frame has to read street → kerb → lawn, with the carriageway stopping
  // at the boundary and the two truncated lines (`x = -198`, `z = -160`)
  // nowhere to be seen inside it. A dead-end stub poking into the grass is the
  // §2.5 failure this state exists to catch.
  //
  // 6.00 in from the east edge rather than on it: the boundary line `x = -150`
  // bows by up to 4.00 (§B), so standing ON the nominal edge can put the pair
  // in the gutter of a street that moved.
  'district:park': () => {
    const rect = cityParkRect();
    if (!rect) {
      throw new Error("Test state 'district:park': the lattice produced no park super-block");
    }
    const centreZ = (rect.z0 + rect.z1) / 2;
    return {
      x: rect.x1 - 6,
      z: centreZ,
      look: { x: (rect.x0 + rect.x1) / 2, z: centreZ },
      // Low and close (25° of pitch): the subject is ground — where paving
      // stops and grass starts — and the default 45° photographs the roofs of
      // the street wall behind instead.
      camera: { distance: 14, height: 6.5 },
    };
  },
  // §F.1. The landmark sightline: the park's east entrance, looking west at
  // Bellflower Hill. `district:park` stands in the same doorway but photographs
  // the GROUND six metres ahead of it — where paving stops and lawn starts. This
  // one photographs the horizon, so it is a long lens, not a short one: 26 back
  // and 11 up puts the whole 96 m dome plus the spiral climbing it inside the
  // frame, which is the thing a five-year-old is meant to steer towards.
  //
  // 3.00 in from the nominal edge, not on it: `x = -150` bows by up to 4.00 (§B),
  // so standing on the line can put the pair in the gutter of a street that
  // moved. Three is enough to clear it and still read as "at the gate".
  'district:hill': () => {
    const rect = cityParkRect();
    if (!rect) {
      throw new Error("Test state 'district:hill': the lattice produced no park super-block");
    }
    const centreZ = (rect.z0 + rect.z1) / 2;
    return {
      x: rect.x1 - 3,
      z: centreZ,
      look: { x: (rect.x0 + rect.x1) / 2, z: centreZ },
      camera: { distance: 26, height: 11 },
    };
  },
  // §F.1. The crest, looking back east over the town — the reverse of the shot
  // above, and the one that has to prove the follow camera survives a 21.2 %
  // lawn. It is the safest point on the dome for that (the ground falls away in
  // every direction, so the camera's own ground is always BELOW the player's),
  // which is exactly why it is the baseline: if it clips here, it clips
  // everywhere, and §C.7's terrain-clearance item is not a maybe.
  'district:hilltop': () => {
    const rect = cityParkRect();
    if (!rect) {
      throw new Error("Test state 'district:hilltop': the lattice produced no park super-block");
    }
    const centreX = (rect.x0 + rect.x1) / 2;
    const centreZ = (rect.z0 + rect.z1) / 2;
    return {
      x: centreX,
      z: centreZ,
      look: { x: rect.x1 + 96, z: centreZ },
      // Low pitch (20°) on purpose: from 5.00 up, a 45° camera photographs the
      // lawn at the player's feet. The town below is the subject.
      camera: { distance: 17, height: 6 },
    };
  },
  // ART_BIBLE §7.3/§7.4: the roof-and-wall capture. The frame must contain at
  // least two kit buildings, so it can be read for the two rules the district is
  // gated on — neighbouring roofs differ in colour, neighbouring walls on one
  // block do not.
  //
  // Aimed off the BUILT buildings rather than off a plot, unlike the four states
  // above. One residential plot in five is deliberately left as a yard, so a
  // plot-derived vantage has a real chance of framing grass and reporting a pass
  // on a district whose façades never changed at all.
  'district:facades': (world) => {
    const kit = world.placedBuildings.filter((building) => building.kit !== 'procedural');
    if (kit.length < 2) {
      throw new Error("Test state 'district:facades': fewer than two kit buildings were placed");
    }
    // The most crowded one: its neighbours are what the roof rule is about.
    let subject = kit[0];
    let best = -1;
    for (const building of kit) {
      const neighbours = kit.filter(
        (other) =>
          other !== building && Math.hypot(other.x - building.x, other.z - building.z) < 20,
      ).length;
      if (neighbours > best) {
        best = neighbours;
        subject = building;
      }
    }
    // `yaw` points a model's +Z at the street, so stepping out along it clears
    // the building's own depth and lands on the pavement in front of it.
    const step = subject.size.z / 2 + 9;
    return {
      x: subject.x + Math.sin(subject.yaw) * step,
      z: subject.z + Math.cos(subject.yaw) * step,
      look: { x: subject.x, z: subject.z },
      // Back and up enough to hold a whole roof pitch plus its neighbours' —
      // the roof is the subject here, which is the opposite of `district:park`.
      camera: { distance: 20, height: 11 },
    };
  },
};

/**
 * Where the cartoon mallet waits, spinning: in the meadow a few steps from
 * pickup 0, so any playtest that walks the first pickup route finds it.
 */
const MALLET_SPOT = { x: -6, z: 38 };

/**
 * States that resolve against the live venue registry rather than a fixed point,
 * so they keep working when the district relayouts. `inside` puts the pair on the
 * shop floor (the interior streams at build range 14); otherwise they land on the
 * door apron facing the street.
 */
const VENUE_STATES: Record<string, { kind: VenueKind; place: 'inside' | 'apron' | 'doorway' }> = {
  'bakery-interior': { kind: 'bakery', place: 'inside' },
  'clinic-interior': { kind: 'clinic', place: 'inside' },
  'school-interior': { kind: 'school', place: 'inside' },
  // The transition itself, and the only state that photographs it: one step past
  // the threshold, where the camera is still out on the pavement and looking in
  // through the door it is about to follow you through.
  'bakery-doorway': { kind: 'bakery', place: 'doorway' },
  plaza: { kind: 'townhall', place: 'apron' },
  'townhall-interior': { kind: 'townhall', place: 'inside' },
  station: { kind: 'station', place: 'apron' },
  'station-interior': { kind: 'station', place: 'inside' },
};

/** Pickups are spread one per landmark so the run crosses every biome. */
const PICKUP_SPOTS: readonly (readonly [number, number])[] = [
  [-2, 34],
  [-46, 28],
  [62, -78],
  [116, 74],
  [80, 58],
  [-118, -112],
  [-170, -58],
  [150, 140],
];

/**
 * `?intro=off` boots straight into the played game.
 *
 * The escape hatch for anything that must not sit through a 3.8 s cinematic —
 * a bot playtest, a hand-driven debug session, a future "skip intro" setting.
 * Opt-OUT rather than opt-in, so the shot a player sees is the default and the
 * harness has to say so when it wants something else.
 */
function introEnabled(): boolean {
  // A `?state=` jump and a cinematic are incoherent together — the curtain would
  // be pulling back on a camera that has already been teleported elsewhere — so
  // asking for a state implies asking for no intro.
  if (bootState() !== null) return false;
  return new URLSearchParams(window.location.search).get('intro') !== 'off';
}

/**
 * `?state=<name>` boots straight into one of the `setState` test states.
 *
 * The same jump the harness makes through `__THREE_GAME_TEST_HOOKS__`, reachable
 * by URL. That matters because the hook needs a live page to call it on, and a
 * page is not always live when someone wants to look at a state — a hidden
 * preview pane never runs a frame, so `world.ready` never resolves and the hook
 * has nothing to jump. A query param survives the reload instead of racing it.
 *
 * An unknown name throws from `setState`, which is deliberate: a typo that
 * silently dropped you at spawn would look like the state itself was broken.
 */
function bootState(): string | null {
  return new URLSearchParams(window.location.search).get('state');
}

/**
 * Where the `intro` capture state freezes the opening shot, seconds in.
 *
 * Not 0: at t=0 the curtain is fully opaque and `canvas.screenshot()` would
 * read a blank canvas, failing the CLAUDE.md contract for a reason that has
 * nothing to do with the change under test.
 *
 * 1.2 s is the middle of the mechanism rather than either of its endpoints: the
 * curtain is 27 % on, the scene blur is ~3.8 px, the arm is 28.9 of its 30.4 →
 * 19.0 flight and the town card is up. (2.2 s was tried first and is already
 * 99 % revealed — a state that photographs the played game and proves nothing.)
 */
const INTRO_CAPTURE_T = 1.2;

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  /**
   * The screen-space grade. Built in the constructor, after `createRenderer`,
   * because it needs a live renderer to allocate its render targets — which is
   * also why it is not a field initializer like `scene` and `camera` are.
   */
  private readonly postFx: PostFx;
  private readonly postOptions: PostFxOptions = { ...POST_DEFAULTS };
  private readonly scene = new THREE.Scene();
  // Far plane has to clear half a kilometre of terrain plus the skyline.
  private readonly camera = new THREE.PerspectiveCamera(52, 1, 0.4, 900);
  private readonly input: InputController;
  private readonly lookInput = new THREE.Vector2();
  private readonly lookDrag = new THREE.Vector2();
  /** True on any frame the player is actively orbiting; suppresses indoor auto-aim. */
  private lookHeld = false;
  /** The shop floor under the pair's feet, or null on the street. */
  private interiorRoom: RoomVolume | null = null;
  /**
   * The venue that room belongs to — the same fact as `interiorRoom`, kept as the
   * spec so the title card and the camera can never disagree about whether she is
   * indoors. Resolved in `updateInteriorCamera()`, read by `placeContext()`.
   */
  private interiorVenue: VenueSpec | null = null;
  /** Scratch for `companionSlot()`; read and consumed within the same frame. */
  private readonly companionSlotVector = new THREE.Vector3();
  private readonly player = new Player();
  private readonly companion = new Companion();
  private readonly pickups: Pickup[] = [];
  private readonly collision = new CollisionSystem();
  private readonly audio = new AudioSystem();
  private readonly hud = new Hud();
  /**
   * Fullscreen, the pop-out window and the screen wake lock. Declared BEFORE
   * `settings` on purpose — field initializers run in source order, and the
   * panel's options read this one.
   *
   * It is handed `#app` rather than the canvas: the pop-out window has to
   * receive the HUD and the sticks too, or she gets a picture she cannot play.
   */
  private readonly screenMode = new ScreenMode(this.getElement('#app'));
  /**
   * Settings live in their own overlay and own their persistence; the game only
   * subscribes. Opening it pauses — a five-year-old opens a menu because she
   * wants the world to stop, and a world that keeps running behind the panel is
   * how she comes back to a dead bear she never saw get hurt.
   */
  private readonly settings = new SettingsPanel(this.getElement('#settings-root'), {
    onChange: (next) => this.applySettings(next),
    onOpenChange: (open) => {
      this.menuOpen = open;
      // The full-screen overlays must never stack.
      if (open) {
        this.mapOverlay.close();
        this.wardrobeUi.close();
      }
    },
    // Not a no-op: the only save-shaped state that exists today is the run
    // itself, so "start over" starts the run over. When real save data lands,
    // this is the one line that has to grow.
    onResetSave: () => this.resetRun(),
    screen: this.screenMode,
  });
  /**
   * A top-down reference view of the current world state (planning tool for
   * Alan while districts and venues are reworked — see systems/MapOverlay.ts).
   * Full-screen and covers the canvas, so it pauses the same way the settings
   * overlay does; the two are mutually exclusive so they never stack.
   */
  private readonly mapOverlay = new MapOverlay(this.getElement('#map-root'));
  /**
   * Costumes. Owns the Petals wallet, what she owns and what she is wearing,
   * and drives the rig through the additive `wear()` seam — never through
   * character identity ([WARDROBE.md](../../docs/WARDROBE.md) §1).
   */
  private readonly wardrobe = new WardrobeSystem({ rig: this.player.costumeRig });
  /**
   * The rack panel. Full-screen like the other two overlays, so it pauses and
   * is mutually exclusive with them.
   */
  private readonly wardrobeUi = new WardrobeUi(this.getElement('#wardrobe-root'), this.wardrobe);
  /** Drops the HUD's wallet subscription; see where it is set, in the constructor. */
  private wardrobeUnsubscribe: (() => void) | null = null;
  // Pulled back and flattened from the arena framing: a steeper angle frames the
  // ground at the player's feet, which hides the horizon an open world is for.
  private readonly cameraRig = new CameraRig(this.camera, new THREE.Vector3(0, 8.5, 17));
  /**
   * The title cards and the scene transitions that carry them (owner brief,
   * 2026-08-14): the town's name over the opening shot, a region name when she
   * arrives somewhere new, and a name-plus-purpose card behind a soft blur when
   * she walks into — or back out of — a building.
   */
  private readonly placeTitles = new PlaceTitles(this.getElement('#cinema-root'));
  /**
   * The opening shot. Constructed here rather than in the body because the
   * curtain has to be opaque on the very first painted frame — a constructor
   * that raised it later would flash one lit frame of a half-streamed town,
   * which is the thing the curtain exists to hide.
   */
  private readonly intro = new IntroSequence(
    {
      rig: this.cameraRig,
      titles: this.placeTitles,
      target: () => this.player.group.position,
      place: () => this.townCard(),
    },
    introEnabled(),
  );
  /** True once every streamed prop is in the scene — the curtain's cue to lift. */
  private worldStreamed = false;
  private world!: World;
  private readonly loop = new Loop(
    (delta, elapsed) => this.update(delta, elapsed),
    () => this.render(),
  );

  private readonly tuning: DebugTuning = {
    // §4.2 walk speed, retuned 2026-08-13 (owner: "they're sluggy"): 5.20 is
    // 3.8 b-h/s — brisker cartoon pacing, still nowhere near the pre-standard 12.
    speed: 5.2,
    // 5.20 * 1.731 = 9.00, the §4.2 run speed exactly (Player clamps to it).
    dashMultiplier: 1.731,
    acceleration: 14,
    cameraLag: 0.16,
    // Neutral tone mapping needs the brighter key; ACESFilmic's exposure would
    // land this grade ~9% dark (ART_BIBLE §4.3).
    exposure: EXPOSURE,
    maxDpr: 2,
  };

  private readonly debugTools: DebugTools;
  private readonly mobile = isMobileViewport();
  private frame = 0;
  private score = 0;
  private elapsed = 0;
  private complete = false;
  /**
   * Life. Owner decision (Alan, 2026-08-13): she really can lose hearts —
   * enemies out in the woods take one by hitting or by jumping on her. Running
   * out is not a game over: she sits down and cries, the companion runs over
   * and hugs her back to full, and only when the hugs are spent does she wake
   * up at home downtown. Nothing is ever lost.
   *
   * The HUD reads these today; the damage, the crying and the hug are the next
   * pass — this slice is the interface, not the rules.
   */
  private hearts = MAX_HEARTS;
  private rescues = MAX_RESCUES;
  // Route ALL gameplay randomness through this.rng (never Math.random) so the
  // seed() test hook keeps screenshot baselines and bot playtests deterministic.
  private rng = createSeededRandom(1);
  private pausedForScreenshot = false;
  /** True while the settings overlay is up. Pauses simulation, not rendering. */
  private menuOpen = false;
  private reducedMotion = false;
  /**
   * Time of day. Reads `this.elapsed`, never `animElapsed` — see WorldClock's
   * header. Starts at noon so a cold boot matches every baseline shot before it
   * existed.
   */
  private readonly clock = createWorldClock();
  private disposed = false;
  /** Rising-edge latch so a held dash startles the wildlife once, not every frame. */
  private wasDashing = false;

  // --- Combat (punch + mallet) ---
  /** The pickup-able cartoon mallet; null after it moves into the player's hand. */
  private mallet: THREE.Group | null = null;
  private malletBaseY = 0;
  private hasMallet = false;
  private readonly malletGeometries: THREE.BufferGeometry[] = [];
  private readonly malletMaterials: THREE.Material[] = [];
  /** Seconds until the current swing's impact frame resolves; 0 = no swing armed. */
  private punchImpactTimer = 0;
  private swings = 0;
  private punchHits = 0;
  private readonly headingDir = new THREE.Vector3();

  // --- Voice ---
  /**
   * Last observed press count per action. Compared, not consumed: the jump edge
   * belongs to `Player`'s buffer, and Bubu still has to babble on it.
   */
  private readonly lastPressCounts = new Map<ActionId, number>();
  private gestures = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    this.renderer.toneMappingExposure = this.tuning.exposure;
    // Tiered by viewport, not by benchmark: the mobile tier drops MSAA samples
    // (PostFx.SAMPLES), which is the half of the stack that scales with fill
    // rate and therefore the half that threatens the 30 fps mobile budget.
    this.postFx = new PostFx(
      this.renderer,
      this.scene,
      this.camera,
      this.mobile ? 'mobile' : 'desktop',
      this.postOptions,
    );

    this.input = new InputController({
      moveStick: this.getElement('#touch-stick'),
      moveKnob: this.getElement('#touch-knob'),
      lookStick: this.getElement('#look-stick'),
      lookKnob: this.getElement('#look-knob'),
      actionCluster: this.getElement('#action-cluster'),
      // Run builds above the LEFT stick, under the thumb that is already
      // steering, instead of across the screen next to the face buttons.
      triggerDock: this.getElement('#run-dock'),
      lookSurface: canvas,
    });

    this.debugTools = new DebugTools(
      this.tuning,
      () => {
        this.renderer.toneMappingExposure = this.tuning.exposure;
        resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr, this.postFx);
      },
      { options: this.postOptions, onChange: () => this.postFx.applyOptions(this.postOptions) },
    );

    // Owns the button outright — click, icon, word, pressed state — and hides it
    // where the platform has neither fullscreen nor a pop-out (iPhone Safari).
    this.screenMode.bindTrigger(this.getElement('#btn-screen'));
    this.settings.bindTrigger(this.getElement('#btn-settings'));
    // Whatever she chose last session is already loaded; push it into the audio
    // graph now rather than waiting for the first change, or a muted game comes
    // back loud.
    this.applySettings(this.settings.settings);
    // The two full-screen overlays must never stack (mirrors the settings
    // panel's own onOpenChange guard above).
    this.getElement('#btn-map').addEventListener('click', () => {
      if (this.settings.isOpen) this.settings.close();
    });
    this.mapOverlay.bindTrigger(this.getElement('#btn-map'));
    this.getElement('#btn-wardrobe').addEventListener('click', () => {
      if (this.settings.isOpen) this.settings.close();
      this.mapOverlay.close();
    });
    this.wardrobeUi.bindTrigger(this.getElement('#btn-wardrobe'));
    // Walking away from the rack takes off everything she was only trying on
    // (WARDROBE.md §6.1). Wired here rather than inside `close()` so it holds
    // however the panel was dismissed — Done, Escape, or tapping the scrim.
    this.wardrobeUi.addEventListener(WARDROBE_OPEN_CHANGE, (event) => {
      if ((event as CustomEvent<boolean>).detail) return;
      this.wardrobe.revertPreviews();
      this.syncHud();
    });
    // The rack pauses the loop, and `syncHud` only runs unpaused — so a purchase
    // made at the rack left the HUD chip showing the pre-purchase balance while
    // the rack's own purse showed the new one. Two numbers, same currency, both
    // on screen. Harmless when the chip counted flowers; a contradiction now
    // that it reads the wallet.
    this.wardrobeUnsubscribe = this.wardrobe.onChange(() => this.syncHud());

    this.createScene();
    this.syncHud();
    this.moveTo(SPAWN.x, SPAWN.z);
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr, this.postFx);
    this.installTestHooks();
    this.publishDiagnostics();
    this.attachPhysicsWhenReady();
  }

  start(): void {
    this.loop.start();
  }

  /**
   * Fan the panel's values out to the systems that own them. The panel writes
   * `data-motion` / `data-text-size` / `data-hand` on <html> itself (CSS reads
   * those); everything here is the part CSS cannot do.
   */
  private applySettings(next: Readonly<GameSettings>): void {
    this.audio.setMusicVolume(this.settings.channel('music'));
    this.audio.setSfxVolume(this.settings.channel('sound'));
    // Calm mode is the same switch the screenshot harness throws, so one code
    // path serves both the player who needs less movement and the baseline
    // capture that needs none.
    this.reducedMotion = next.motion === 'calm';
    this.clock.setFrozen(this.reducedMotion, this.elapsed);
    // Calm mode drops the scene blur and the camera flight (GAME_DESIGN §12.7:
    // a 3.8 s dolly is the vestibular trigger the setting exists to remove).
    // The cards still play — a name is information, not motion.
    this.placeTitles.setReducedMotion(this.reducedMotion);
    this.intro.setReducedMotion(this.reducedMotion);
  }

  /** Resolves when every streamed world prop is in the scene. */
  get worldReady(): Promise<void> {
    return this.world.ready;
  }

  dispose(): void {
    this.disposed = true;
    this.loop.stop();
    this.input.dispose();
    // Before the panel: it drops the pop-out window, and the panel's own DOM is
    // inside the `#app` subtree that has to come home first.
    this.screenMode.dispose();
    this.settings.dispose();
    this.mapOverlay.dispose();
    this.wardrobeUi.dispose();
    this.wardrobeUnsubscribe?.();
    this.wardrobe.dispose();
    // Intro first: it owns window listeners that would otherwise outlive the
    // DOM the titles are about to remove.
    this.intro.dispose();
    this.placeTitles.dispose();
    this.audio.dispose();
    this.debugTools.dispose();
    this.world.dispose();
    for (const pickup of this.pickups) pickup.dispose();
    for (const geometry of this.malletGeometries) geometry.dispose();
    for (const material of this.malletMaterials) material.dispose();
    this.companion.dispose();
    this.player.dispose();
    // Before `renderer.dispose()`: the composer's render targets are GL
    // resources owned by this context.
    this.postFx.dispose();
    this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
  }

  /**
   * The generators hand their colliders over during `populate()` and the grid is
   * baked at the end of it, so the entities cannot be given the real world until
   * `ready` resolves. Until then both motors run on their own terrain-only
   * fallback world — they fall and follow the heightfield, they just do not
   * collide with props yet.
   */
  private attachPhysicsWhenReady(): void {
    void this.world.ready.then(() => {
      if (this.disposed) return;
      // The curtain waits on this (capped — see IntroSequence.MAX_WAIT), so the
      // reveal never lands on a town whose props are still popping in.
      this.worldStreamed = true;
      this.player.attachPhysics(this.world.physics);
      this.companion.attachPhysics(this.world.physics);
      this.collision.setTriggerWorld(this.world.physics);
      // Buildings and venues stream in as part of `ready`; if the map happens
      // to be open already (or was opened before this resolved), it needs to
      // redraw with the now-complete `placedBuildings` list.
      this.mapOverlay.invalidate();
      // Last, and only once the city exists: `setState` throws before this point
      // by design, so the URL jump has to wait for exactly the same gate the
      // harness waits for.
      // Through the hook, not around it: the URL jump and the harness jump must
      // be the same code path, or `?state=` becomes a second implementation that
      // can drift out of agreement with what the captures actually prove.
      const boot = bootState();
      if (boot !== null) window.__THREE_GAME_TEST_HOOKS__?.setState(boot);
    });
  }

  private update(delta: number, elapsed: number): void {
    this.frame += 1;
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr, this.postFx);
    const paused =
      this.pausedForScreenshot ||
      this.menuOpen ||
      this.mapOverlay.isOpen ||
      this.wardrobeUi.isOpen;
    // Reduced motion freezes ambient animation time so screenshots are stable.
    const animElapsed = this.reducedMotion ? 0 : elapsed;
    const animDelta = this.reducedMotion ? 0 : delta;

    if (!paused) {
      if (!this.complete) this.elapsed += delta;
      const ground = this.ground;
      // Run state before movement is read: the stick-to-the-rim run is derived
      // from the stick's own deflection, and `Player` asks for it via
      // isDashHeld() during its update below.
      this.input.updateRun();

      // Camera first: movement is resolved against the heading you can already see.
      this.updateCameraLook(delta);
      this.updateCameraZoom();
      this.player.update(
        delta,
        animElapsed,
        this.input,
        this.tuning,
        ARENA,
        ground,
        this.cameraRig.yaw,
      );
      this.companion.update(
        delta,
        animElapsed,
        this.player.group.position,
        this.player.velocity,
        this.tuning.speed,
        ARENA,
        ground,
        this.companionSlot(),
      );

      // Footsteps: edge-triggered per planted foot, gated to grounded — see
      // Player/Companion.consumeFootstep. `heavy` just swaps in the companion's
      // lower thud, no character identity involved (§ CLAUDE.md rig seam).
      if (this.player.consumeFootstep()) this.audio.footstep(false);
      if (this.companion.consumeFootstep()) this.audio.footstep(true);

      for (const pickup of this.pickups) {
        pickup.update(animDelta, animElapsed);
      }

      const collected = this.collision.collectPickups(
        this.player.group.position,
        this.pickups,
        0.55,
      );
      for (const pickup of collected) {
        this.score += 1;
        // Picking a flower is the game's first and (today) only earn source.
        // Without this the rack priced 24 of its 29 pieces in a currency the
        // game had no way to hand out: the HUD coin counted flowers and bought
        // nothing, the rack's balance sat at 0 forever, and a child saw a wall
        // of "not yet" with no path through it. One balance, one icon, one name.
        this.wardrobe.earn(1, 'collectible');
        this.audio.pickup(pickup.index);
        this.hud.flashPickup();
      }
      // Dudu walks into venue and quest volumes too, not just Bubu.
      this.collision.update(COMPANION_ACTOR, this.companion.group.position);

      if (this.score >= this.pickups.length) {
        this.complete = true;
      }

      // Every action button gives Bubu a voice, BEFORE the verbs are consumed:
      // this reads press counts rather than the edge latches, so it sees the
      // jump too (which `Player` consumes) without stealing it.
      this.updateVoice();

      // Punch: start the swing on the press edge, land its impact 0.15 s in —
      // when the arm whips forward — rather than on the windup frame.
      if (this.input.consumePressed('punch')) this.startPunch();
      if (this.input.consumePressed('wave')) this.startGesture('wave');
      if (this.input.consumePressed('talk')) this.startGesture('talk');
      if (this.punchImpactTimer > 0) {
        this.punchImpactTimer -= delta;
        if (this.punchImpactTimer <= 0) this.resolvePunchImpact();
      }
      this.updateMallet(animElapsed);

      this.updateDashStartle();
      this.updateInteriorCamera();
      // Both run AFTER the interior test (which owns the indoor blend and the
      // venue the card names) and BEFORE `cameraRig.update()` consumes the arm,
      // because the opening shot drives that arm every frame while it plays.
      this.intro.update(delta, this.worldStreamed);
      this.placeTitles.update(delta, this.placeContext());
      // Indoors, walk and the camera comes round behind you. A room is too small
      // to orbit in and a five-year-old never touches the right stick — but a
      // hand that IS on the stick still wins, and standing still never re-aims.
      if (this.interiorRoom && !this.lookHeld && this.player.velocity.length() > 0.6) {
        this.cameraRig.alignBehind(this.player.group.rotation.y, delta);
      }
      this.cameraRig.update(delta, this.player.group.position, this.tuning.cameraLag);
      this.keepCameraAboveGround();
    }

    const ctx = this.frameContext(paused ? 0 : delta, animElapsed, paused);
    if (!paused) {
      this.world.update(this.player.group.position, ctx);
      this.syncHud();
    }
    // ALWAYS, including on a frozen frame. Outline hulls, NPC tiering and interior
    // streaming key off player/camera position; the inspector jumps state and pauses
    // in one synchronous block, so a presentation pass that only ran while unpaused
    // would photograph systems still posed for the pre-jump vantage.
    this.world.updatePresentation(ctx);
    // No-op unless the map is open (and only redraws if she has actually
    // moved since the last frame it drew) — cheap to call unconditionally.
    this.mapOverlay.render(this.world, this.player.group.position.x, this.player.group.position.z);
    this.publishDiagnostics();
  }

  // Walk height (terrain + kerbs/slabs/decks), so feet land on the pavement the
  // eye sees, not on the dirt 0.18 below it.
  private readonly ground = (x: number, z: number): number => this.world.walkHeightAt(x, z);

  /**
   * One context object per frame, handed to every system (§7.2). Matrices are
   * refreshed first because the NPC director and the outline pass both cull
   * against `camera.matrixWorld`, and the renderer would not update it until
   * after this runs.
   */
  private frameContext(delta: number, elapsed: number, paused: boolean): FrameContext {
    this.camera.updateMatrixWorld();
    return {
      delta,
      elapsed,
      camera: this.camera,
      playerX: this.player.group.position.x,
      playerZ: this.player.group.position.z,
      reducedMotion: this.reducedMotion,
      paused,
      // `this.elapsed`, NOT the `elapsed` argument: that one is `animElapsed`,
      // which reduced motion pins to zero. Feeding it here would snap the town
      // back to noon the moment a capture froze, discarding the hour the state
      // jump had just set.
      hour: this.clock.hourAt(this.elapsed),
      mobile: this.mobile,
    };
  }

  /**
   * Re-pose every presentation system for the current vantage and hour, on a
   * frame where no time passes. A capture calls `setState(...)` and
   * `setPausedForScreenshot(true)` in one synchronous block, so anything that
   * only refreshed on the simulation path would be photographed holding its
   * pre-jump state.
   */
  private reposePresentation(): void {
    this.world.updatePresentation(
      this.frameContext(0, this.reducedMotion ? 0 : this.elapsed, true),
    );
  }

  /**
   * Babble on every action press. Bubu and Dudu have no words (GAME_DESIGN §11)
   * — pressing a button IS the utterance, so the sound fires on the press
   * itself, not on whether the verb was accepted. A punch refused because the
   * rig is mid-swing still gets a grunt, which is what a six-year-old mashing
   * the button expects; `VoiceBank`'s minimum interval keeps that from
   * degenerating into noise.
   */
  private updateVoice(): void {
    for (const spec of ACTIONS) {
      const presses = this.input.pressCount(spec.id);
      if (presses === (this.lastPressCounts.get(spec.id) ?? 0)) continue;
      this.lastPressCounts.set(spec.id, presses);
      this.audio.say('bubu', spec.voice);
    }
  }

  /** A non-combat gesture (wave, talk): rig overlay only, no world effect. */
  private startGesture(action: 'wave' | 'talk'): void {
    if (this.player.perform(action) > 0) this.gestures += 1;
  }

  /** Start a punch swing (input, touch button, or test hook). */
  private startPunch(): void {
    const duration = this.player.punch();
    if (duration <= 0) return; // still mid-swing — the rig is the cooldown
    this.swings += 1;
    this.audio.punch();
    // Impact lands as the arm whips forward (30–55% of the 0.35 s swing).
    this.punchImpactTimer = 0.15;
  }

  /** The swing reaches its forward extent: resolve hits against the live props. */
  private resolvePunchImpact(): void {
    this.punchImpactTimer = 0;
    const position = this.player.group.position;
    const dir = this.player.heading(this.headingDir);
    const strength = this.hasMallet ? 2 : 1;
    const radius = this.hasMallet ? 3.0 : 2.2;
    const result = this.world.punchAt(position.x, position.z, dir.x, dir.z, radius, strength);
    this.punchHits += result.hits;
    if (result.broken > 0) this.audio.pop();
    else if (result.hits > 0) this.audio.thwack();
    if (result.hits > 0) {
      if (!this.reducedMotion) this.cameraRig.impulse(strength === 2 ? 0.09 : 0.05);
      this.world.scareCritters(position.x, position.y, position.z, 12);
    }
  }

  /** Idle spin/bob while the mallet waits in the meadow; pick up on walk-over. */
  private updateMallet(animElapsed: number): void {
    if (this.hasMallet || !this.mallet) return;
    this.mallet.rotation.y = animElapsed * 0.8;
    this.mallet.position.y = this.malletBaseY + Math.sin(animElapsed * 2.1) * 0.07;
    if (this.mallet.position.distanceToSquared(this.player.group.position) < 1.44) {
      this.collectMallet();
    }
  }

  /** Move the mallet from the world into the player's hand (2× punch strength). */
  private collectMallet(): void {
    if (this.hasMallet || !this.mallet) return;
    this.hasMallet = true;
    this.scene.remove(this.mallet);
    // Re-pose for the hand anchor: gripped by the handle butt, held nearly
    // upright so the candy-red head pokes above the shoulder — visible from
    // the follow camera, cartoon-squeaky-hammer style.
    this.mallet.position.set(0, 0, 0);
    this.mallet.rotation.set(-0.4, 0, 0.35);
    this.mallet.scale.setScalar(1.15);
    this.player.holdItem(this.mallet);
    this.audio.pickup(9);
  }

  /**
   * Procedural cartoon mallet: fat candy-red head with cream caps on a warm
   * wooden handle. Origin at the handle butt — the grip point — so the same
   * transform works spinning in the meadow and held in the hand.
   */
  private createMallet(): void {
    const group = new THREE.Group();
    group.name = 'toy-mallet';
    const material = (color: number): THREE.MeshToonMaterial => {
      const m = new THREE.MeshToonMaterial({ color });
      this.malletMaterials.push(m);
      return m;
    };
    const track = <T extends THREE.BufferGeometry>(g: T): T => {
      this.malletGeometries.push(g);
      return g;
    };

    // Oversized on purpose: the head is nearly a third of a character's height,
    // squeaky-toy proportions, so it reads from the follow camera.
    const handle = new THREE.Mesh(
      track(new THREE.CylinderGeometry(0.05, 0.062, 0.72, 12)),
      material(0xc08a4e),
    );
    handle.position.y = 0.36;
    handle.castShadow = true;
    group.add(handle);

    const head = new THREE.Mesh(
      track(new THREE.CylinderGeometry(0.22, 0.22, 0.52, 20)),
      material(0xe8544b),
    );
    head.position.y = 0.82;
    head.rotation.z = Math.PI / 2; // axis horizontal, like a croquet mallet
    head.castShadow = true;
    group.add(head);

    const capGeometry = track(new THREE.CylinderGeometry(0.225, 0.225, 0.06, 20));
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(capGeometry, material(0xf6e7c8));
      cap.position.set(side * 0.26, 0.82, 0);
      cap.rotation.z = Math.PI / 2;
      cap.castShadow = true;
      group.add(cap);
    }

    this.malletBaseY = this.world.walkHeightAt(MALLET_SPOT.x, MALLET_SPOT.z) + 0.25;
    group.position.set(MALLET_SPOT.x, this.malletBaseY, MALLET_SPOT.z);
    // Straight into the scene, not world.group — the outline pass sweeps
    // world.group and would ink a hull onto a prop that changes parents later.
    this.scene.add(group);
    this.mallet = group;
  }

  /** Breaking into a run scatters the birds and bolts the ground critters. */
  private updateDashStartle(): void {
    const dashing = this.input.isDashHeld();
    if (dashing && !this.wasDashing) {
      const position = this.player.group.position;
      this.world.scareCritters(position.x, position.y, position.z, 14);
    }
    this.wasDashing = dashing;
  }

  /**
   * Right stick (or a mouse drag on the canvas) orbits the chase camera:
   * push/drag right to look right, up to tilt the view up.
   */
  private updateCameraLook(delta: number): void {
    const stick = this.input.readLook(this.lookInput);
    const drag = this.input.consumeLookDrag(this.lookDrag);
    // Recorded, not just applied: the indoor camera swings itself back behind the
    // player, and it must not fight a hand that is actively orbiting.
    this.lookHeld = stick.x !== 0 || stick.y !== 0 || drag.x !== 0 || drag.y !== 0;
    this.cameraRig.orbit(
      -(stick.x * LOOK_YAW_RATE * delta + drag.x * DRAG_YAW_RATE),
      stick.y * LOOK_PITCH_RATE * delta + drag.y * DRAG_PITCH_RATE,
    );
  }

  /**
   * Two-finger pinch on the canvas, or mouse wheel / trackpad pinch: moves the
   * chase camera in or out. Frame-rate independent by construction — both
   * sources hand over an already-accumulated screen delta, not a per-second
   * rate, so there is no `delta` to multiply by here.
   *
   * A double-tap/double-click always wins over an in-flight pinch/wheel delta
   * from the same frame: a lost player reaching for "put it back" should never
   * have that tap partially cancelled by whatever gesture residue preceded it.
   */
  private updateCameraZoom(): void {
    const reset = this.input.consumeZoomReset();
    const pinch = this.input.consumePinchZoom();
    const wheel = this.input.consumeWheelZoom();
    if (reset) {
      this.cameraRig.resetZoom();
      return;
    }
    if (pinch === 0 && wheel === 0) return;
    // Fingers spreading apart / scrolling up = zoom IN = a shorter arm, so the
    // gesture delta (positive = zoom in) is negated into CameraRig.zoom's
    // radius delta (positive = zoom out).
    this.cameraRig.zoom(-(pinch * PINCH_ZOOM_RATE + wheel * WHEEL_ZOOM_RATE));
  }

  /**
   * Which shop floor the pair is standing on, resolved once per frame.
   *
   * The registry answers in plan and `isInsideRoom` re-tests in height, because
   * "inside the bakery" and "on the bakery's roof" are the same point in plan and
   * only one of them wants a 3.40 m camera arm.
   *
   * The volume is cached per venue rather than rebuilt: `floorY` is sampled from
   * the player's own feet on the frame they walk in, so rebuilding it every frame
   * would let a jump lift the whole room with them.
   */
  private updateInteriorCamera(): void {
    const position = this.player.group.position;
    const venue = this.world.venues?.containing(position.x, position.z) ?? null;
    let room: RoomVolume | null = null;
    if (venue) {
      const candidate =
        this.interiorRoom?.venueId === venue.spec.id
          ? this.interiorRoom
          : roomVolumeOf(venue, position.y);
      if (isInsideRoom(candidate, position.x, position.y, position.z)) room = candidate;
    }
    this.interiorRoom = room;
    // Only when the height test passed: standing on the bakery's roof is inside
    // it in plan, and a card announcing the bakery up there would be a lie.
    this.interiorVenue = room && venue ? venue.spec : null;
    this.cameraRig.setInterior(room);
    this.world.setOccupiedInterior(this.interiorVenue?.id ?? null);
  }

  /** What the title watcher looks at this frame: where she is, and what she is in. */
  private placeContext(): PlaceContext {
    const position = this.player.group.position;
    return { x: position.x, z: position.z, venue: this.interiorVenue };
  }

  /**
   * The opening card: the town's name over the region she spawned in — the
   * "super 3D fashioned" establishing shot from the owner brief. `TOWN_NAME` is
   * GAME_DESIGN §4's hub name, so renaming the town renames this card.
   */
  private townCard(): Place {
    const position = this.player.group.position;
    return {
      id: 'town',
      title: TOWN_NAME,
      subtitle: regionAt(position.x, position.z).title,
      icon: '🐻',
    };
  }

  /**
   * Where Dudu stands while the indoor arm is in, or null to leave him trailing.
   *
   * The indoor arm is 3.40 m directly behind the player and Dudu's follow slot is
   * 1.90 m directly behind the player, so outdoors-as-written he stands in the
   * lens: the first interior captures had him filling a third of the frame in the
   * bakery and half of it in the doorway. Indoors he is pushed onto a flank —
   * perpendicular to the camera's own axis, which puts him beside Bubu at about
   * 29° off-centre: still in frame, still reading as a pair, no longer the shot.
   *
   * The flank with more floor wins, so a player hugging the left wall gets a
   * companion on their right rather than one shoved through the plaster.
   */
  private companionSlot(): THREE.Vector3 | null {
    const room = this.interiorRoom;
    if (!room) return null;
    const position = this.player.group.position;
    const yaw = this.cameraRig.yaw;
    // The camera sits along (sin yaw, cos yaw) from the player; this is its normal.
    const fx = Math.cos(yaw);
    const fz = -Math.sin(yaw);
    const left = wallClearance(
      room,
      position.x + fx * FOLLOW_DISTANCE,
      position.z + fz * FOLLOW_DISTANCE,
    );
    const right = wallClearance(
      room,
      position.x - fx * FOLLOW_DISTANCE,
      position.z - fz * FOLLOW_DISTANCE,
    );
    const sign = left >= right ? 1 : -1;
    return this.companionSlotVector.set(fx * sign, 0, fz * sign);
  }

  /**
   * Stops the chase camera from dipping into a hillside behind the player.
   *
   * Indoors this is exactly wrong — the terrain under a shop is the pavement
   * outside it, and shoving the camera 3 m above that puts it through the
   * ceiling — so the room's own walls take over (`fitArmToRoom`) and this stands
   * down for as long as the indoor arm has any weight at all.
   */
  private keepCameraAboveGround(): void {
    if (this.cameraRig.interiorWeight > 0) return;
    const floor = this.world.heightAt(this.camera.position.x, this.camera.position.z) + 3;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
  }

  /** Teleports the pair to a world position and re-seats camera and companion. */
  private moveTo(x: number, z: number): void {
    this.player.teleport(x, this.world.walkHeightAt(x, z), z);
    this.player.velocity.set(0, 0, 0);
    // Before `snapTo`, not after: a teleport onto a shop floor must land with the
    // indoor arm already resolved, or the inspector — which pauses on the very
    // next frame — bakes a half-blended 17 m arm into the baseline.
    this.updateInteriorCamera();
    // Adopt the destination WITHOUT announcing it. A teleport is not an arrival
    // she made, and announcing on one would drop a title card into every
    // existing venue and vantage baseline. Fast travel, when it lands, calls
    // `announceHere()` instead — that IS an arrival.
    this.placeTitles.sync(this.placeContext());
    this.cameraRig.snapTo(this.player.group.position);
    // And the companion after BOTH, because indoors his slot is derived from the
    // camera that was just resolved. A frozen capture never runs `update()`, so
    // whatever this puts him on is what the screenshot shows.
    this.companion.snapBehind(this.player.group.position, this.ground, this.companionSlot());
    this.keepCameraAboveGround();
    // Trigger residency is positional; carrying it across a teleport would fire a
    // spurious exit (or swallow a real enter) at the destination.
    this.collision.clearActor(PLAYER_ACTOR);
    this.collision.clearActor(COMPANION_ACTOR);
    // Re-pose the presentation systems for the new vantage immediately: a capture
    // pauses on the very next frame and would otherwise photograph the old one.
    this.reposePresentation();
  }

  /**
   * Teleports the pair AND swings the chase camera to face the vantage's subject.
   *
   * The rig stores its offset in polar form, so the offset vector doubles as the
   * heading: putting the camera on the far side of the player from `look` is the
   * same as aiming the frame at `look`. Order matters — `setOffset` first, then
   * `moveTo`, because `moveTo`'s `snapTo` reads the offset that is current.
   */
  private applyAimedVantage(vantage: AimedVantage): void {
    const dx = vantage.x - vantage.look.x;
    const dz = vantage.z - vantage.look.z;
    const length = Math.hypot(dx, dz);
    // A degenerate look point would collapse the offset to (0, h, 0), which the
    // rig reads as yaw 0 — silently the default heading, i.e. an unaimed frame.
    if (length < 1e-3) throw new Error('Aimed vantage: look point coincides with the stand point');
    const scale = vantage.camera.distance / length;
    this.cameraRig.setOffset(dx * scale, vantage.camera.height, dz * scale);
    this.moveTo(vantage.x, vantage.z);
  }

  private render(): void {
    this.postFx.render();
  }

  private createScene(): void {
    // World owns the ground, the daylight sky and every prop; it renders a lit
    // landscape on frame one and streams the Kenney kits in behind that.
    // The camera goes in because the outline pass range-gates and scales its ink
    // against it every frame.
    this.world = new World(this.scene, this.renderer, this.camera);

    this.scene.add(this.player.group);
    this.scene.add(this.companion.group);
    this.createPickups();
    this.createMallet();
  }

  private createPickups(): void {
    PICKUP_SPOTS.forEach(([x, z], index) => {
      // Hover height is terrain-relative, so a pickup on a hill still floats
      // just above the grass rather than inside it.
      const pickup = new Pickup(index, new THREE.Vector3(x, this.world.heightAt(x, z) + 0.9, z));
      this.pickups.push(pickup);
      this.scene.add(pickup.group);
    });
  }

  /** Every state name the `setState` hook accepts. */
  /**
   * Put the wardrobe in a known state and stand the pair where the camera can
   * see the outfit. Deterministic by construction: a fixed balance and a fixed
   * list of piece ids, colourway 0 throughout, no RNG anywhere.
   */
  /**
   * `rack` opens the panel; `dressed` deliberately does not. The rack states
   * exist to photograph the UI, and `wardrobe-dressed` exists to photograph the
   * COSTUMES — a full-screen panel over the canvas would bury the very thing
   * that state is the baseline for, and on a phone it covers almost all of it.
   * Leaving it closed also keeps the previewed pieces on the bear, since
   * `revertPreviews` only fires when the panel closes.
   */
  private applyWardrobe(petals: number, outfit: readonly string[], rack = true): void {
    this.resetRun();
    this.wardrobe.reset(petals);
    this.wardrobe.setOutfit(outfit);
    if (rack) this.wardrobeUi.openPanel();
    this.syncHud();
    // `resetRun` published diagnostics BEFORE the outfit changed, so without
    // this a test reading straight after the jump sees the previous state.
    this.publishDiagnostics();
  }

  private stateNames(): string[] {
    return [
      'active-play',
      'complete',
      'traffic-demo',
      'metro-demo',
      'sky-demo',
      'bus-dwell',
      'taxi-hail',
      'menu',
      'map',
      'no-hearts',
      'wardrobe-rack',
      'wardrobe-dressed',
      'wardrobe-rich',
      'wardrobe-empty',
      'intro',
      'title:region',
      'title:venue',
      ...Object.keys(VANTAGES),
      ...Object.keys(ZONING_STATES),
      ...Object.keys(VENUE_STATES),
    ];
  }

  /**
   * Stage the vehicle fleet at the central signalised junction and put the pair on
   * the corner footway looking at it. Staging happens BEFORE the teleport so the
   * `updatePresentation` pass inside `moveTo` photographs the queued cars, not
   * their pre-stage positions. Throws before `world.ready` (no silent no-ops).
   */
  private applyTrafficDemo(): void {
    const junction = this.world.stageTrafficDemo(CITY.centerX, CITY.centerZ);
    this.moveTo(junction.x + FOOTWAY_CENTRE, junction.z + ROW_HALF + 9);
  }

  /**
   * Park the train mid-dwell at Berrybell station and stand the pair on the
   * lawn past the stair foot, aimed at the platform. Staging runs BEFORE the
   * teleport (same reasoning as the traffic demo). Throws before `world.ready`.
   */
  private applyMetroDemo(): void {
    const staged = this.world.stageRailDemo();
    this.applyAimedVantage({
      x: staged.x,
      z: staged.z,
      look: staged.look,
      // Close and low: the viaduct deck rides ~3.5 m over the lawn, so a short
      // camera arm keeps train, platform and canopy inside the 52-degree fov.
      camera: { distance: 16, height: 5.5 },
    });
  }

  /**
   * Stage a microbus mid-dwell at the bus stop nearest the district centre and
   * stand the pair on the pavement a few steps from the shelter, so the capture
   * frames the open door, the boarding queue and the alighter in one shot.
   * Staging before the teleport for the same reason as `applyTrafficDemo`.
   */
  private applyBusDwell(): void {
    const stop = this.world.stageBusDwell(CITY.centerX, CITY.centerZ);
    // The stop sits on the kerb RIGHT of the serving lane's travel direction
    // (`(-dirZ, dirX)`). Stand DOWN-LANE of it on the kerb line and aim back up
    // the street, so the sightline runs along the open road corridor and reads
    // kerb → queue → open door → bus. Two earlier drafts failed: an unaimed
    // teleport photographed empty grass, and standing deep on the pavement put
    // the camera behind a shopfront facade.
    this.applyAimedVantage({
      x: stop.x + stop.dirX * 8 - stop.dirZ * 2.2,
      z: stop.z + stop.dirZ * 8 + stop.dirX * 2.2,
      look: { x: stop.x, z: stop.z },
      camera: { distance: 11, height: 6 },
    });
  }

  /**
   * Snap all three aircraft over the park and aim the frame up at the nearest
   * (the helicopter). A long low camera arm raises the apparent horizon enough
   * that the stacked altitude bands all land inside the frustum.
   */
  private applySkyDemo(): void {
    const staged = this.world.stageSkyDemo();
    this.applyAimedVantage({
      x: staged.x,
      z: staged.z,
      look: staged.look,
      camera: { distance: 26, height: 3.5 },
    });
  }

  /**
   * Plant a fare at the kerb near the district centre and roll the honeypot
   * taxi in toward the marker; the pair stands on the pavement downstream of
   * the fare, aimed back up the lane so marker and approaching cab share the
   * frame (the cab is staged 15 m upstream of the hail point).
   */
  private applyTaxiHail(): void {
    const spot = this.world.stageTaxiHail(CITY.centerX + 6, CITY.centerZ + 6);
    // Stand down-lane of the fare on the kerb line and aim back up the street
    // toward the midpoint of marker and cab, so both share the open road
    // corridor in one frame (standing kerb-deep hid the shot behind a prop).
    this.applyAimedVantage({
      x: spot.x + spot.dirX * 7 - spot.dirZ * 1.5,
      z: spot.z + spot.dirZ * 7 + spot.dirX * 1.5,
      look: { x: spot.x - spot.dirX * 8, z: spot.z - spot.dirZ * 8 },
      // Height 5.5 aimed flat down the boulevard and framed the far skyline —
      // 754 k triangles, over the 750 k desktop budget (the same trap
      // documented at 'district:alley-parking'), and the portrait mobile frame
      // is taller still (350 k vs its 300 k at height 8). The steep pitch drops
      // the horizon out of both frames without losing marker or cab.
      camera: { distance: 9.5, height: 10 },
    });
  }

  /**
   * Resolve a venue-backed state against the live registry. Throws rather than
   * silently landing you at the spawn point — a state that does not move the pair
   * is a no-op hook, and no-op hooks produce flaky baselines (CLAUDE.md).
   */
  private applyVenueState(
    name: string,
    target: { kind: VenueKind; place: 'inside' | 'apron' | 'doorway' },
  ): void {
    const venues = this.world.venues;
    if (!venues) {
      throw new Error(`Test state '${name}' needs the city; await world.ready before setState`);
    }
    const venue = venues.nearest(CITY.centerX, CITY.centerZ, target.kind);
    if (!venue) {
      throw new Error(`Test state '${name}': no '${target.kind}' venue was placed in the district`);
    }
    if (target.place === 'doorway') {
      // Aim the rig out through the door BEFORE moving, exactly as
      // `applyAimedVantage` does: the offset doubles as the heading, and the
      // venue's local +Z is its street face, so its own yaw is the direction the
      // arm must trail. Without this the shot depends on wherever the orbit last
      // happened to be left, which is not a baseline.
      const front = rotateLocalToWorld(0, 1, venue.yaw);
      this.cameraRig.setOffset(front.x * 8, 4, front.z * 8);
      const step = doorSpan(venue.spec);
      const centre = (step.min + step.max) / 2;
      // 0.35 past the wall plane: inside the room by the plan test, close enough
      // that the arm still clears the jambs.
      const spot = rotateLocalToWorld(centre, venue.roomBounds.max.z - 0.35, venue.yaw);
      this.moveTo(venue.origin.x + spot.x, venue.origin.z + spot.z);
      return;
    }
    const spot = target.place === 'inside' ? venue.origin : venue.doorApron;
    this.moveTo(spot.x, spot.z);
  }

  /**
   * The `intro` capture state: replay the opening shot and freeze it mid-reveal.
   *
   * `scrub` runs the real timeline — same curtain curve, same eased arm — to
   * `INTRO_CAPTURE_T` in one step, then the card is pinned open because the
   * simulation is about to be paused and a 0.9 s fade would otherwise still be
   * climbing when the shutter fires.
   */
  private applyIntroState(): void {
    this.resetRun();
    this.intro.scrub(INTRO_CAPTURE_T);
    this.placeTitles.hold(this.townCard(), 'grand');
    this.reposePresentation();
  }

  /**
   * The two title-card states. `title:venue` is use case B in full: the smaller
   * name-and-purpose card over a scene-wide blur, exactly what walking through a
   * shop door plays. Both pin the card open for the same reason `applyIntroState`
   * does.
   */
  private applyTitleState(name: string): void {
    if (name === 'title:venue') {
      this.applyVenueState(name, { kind: 'bakery', place: 'inside' });
      const place = this.placeTitles.placeAt(this.placeContext());
      if (!this.interiorVenue) {
        throw new Error(`Test state '${name}': landed outside the bakery's room volume`);
      }
      this.placeTitles.hold(place, 'venue', true);
      return;
    }
    this.resetRun();
    this.placeTitles.hold(this.placeTitles.placeAt(this.placeContext()), 'region');
  }

  private installTestHooks(): void {
    // Deterministic hooks consumed by tests/visual-regression.template.ts and
    // bot playtests. Keep these real when evolving the game: silent no-op hooks
    // produce flaky screenshot baselines.
    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        this.rng = createSeededRandom(value);
        // "Surprise me" rolls off its own seeded stream; without this a reseed
        // would leave the wardrobe shuffle on the previous seed's outfits.
        this.wardrobe.setSeed(value);
      },
      setState: (name: string) => {
        // Every biome, street feature and interior is reachable by name so captures
        // never depend on walking there. Unknown names THROW (§5.2): console.warn
        // does not fail a gate, so a typo used to silently capture the spawn point.
        //
        // The opening shot ends FIRST, always: a state jump that raced a running
        // curtain would photograph a dark canvas and read as a blank render. The
        // three states that want a curtain or a card put one back deliberately.
        this.intro.finish();
        this.placeTitles.clear();
        if (name === 'intro') this.applyIntroState();
        else if (name === 'title:region' || name === 'title:venue') this.applyTitleState(name);
        else if (name === 'active-play') this.resetRun();
        else if (name === 'complete') this.completeRun();
        else if (name === 'traffic-demo') this.applyTrafficDemo();
        else if (name === 'metro-demo') this.applyMetroDemo();
        else if (name === 'sky-demo') this.applySkyDemo();
        else if (name === 'bus-dwell') this.applyBusDwell();
        else if (name === 'taxi-hail') this.applyTaxiHail();
        // The settings overlay over a live world — the only way to photograph
        // the panel, and the state that proves opening it really pauses.
        else if (name === 'menu') {
          this.resetRun();
          this.settings.openPanel();
        }
        // The map overlay over a live world — proves the toggle really pauses
        // and lets a capture photograph the current layout.
        else if (name === 'map') {
          this.resetRun();
          this.mapOverlay.openPanel();
        }
        // Out of hearts: controls faded, vitals grown, "Wait for a hug!".
        else if (name === 'no-hearts') {
          this.resetRun();
          this.setHearts(0);
        }
        // --- Wardrobe (WARDROBE.md §8.3). None of these uses randomness. ---
        else if (name === 'wardrobe-rack') this.applyWardrobe(60, []);
        // The visual baseline AND the maximum-cost render: seven sockets filled,
        // colourway 0 throughout. Measured delta against `wardrobe-rack` is
        // +13 draw calls, desktop and mobile alike. Panel deliberately closed.
        else if (name === 'wardrobe-dressed') {
          this.applyWardrobe(
            60,
            [
              'sun-hat',
              'round-specs',
              'petal-scarf',
              'fiesta-sash',
              'cloud-wings',
              'star-wand',
              'jelly-boots',
            ],
            false,
          );
        }
        // Every price chip affordable.
        else if (name === 'wardrobe-rich') this.applyWardrobe(500, []);
        // Balance 0, nothing owned but the free set — exercises the "not yet" chip.
        else if (name === 'wardrobe-empty') this.applyWardrobe(0, []);
        else if (name in VENUE_STATES) this.applyVenueState(name, VENUE_STATES[name]);
        else if (name in VANTAGES) {
          const vantage = VANTAGES[name];
          this.moveTo(vantage.x, vantage.z);
        } else if (name in ZONING_STATES) {
          this.applyAimedVantage(ZONING_STATES[name](this.world));
        } else {
          throw new Error(
            `Unknown test state: '${name}'. Known states: ${this.stateNames().join(', ')}`,
          );
        }
      },
      states: () => this.stateNames(),
      teleport: (x: number, z: number) => {
        // Same reasoning as `setState`: a curtain still running over a teleport
        // would photograph as a blank canvas.
        this.intro.finish();
        this.moveTo(x, z);
      },
      /**
       * End the opening shot now, at its destination. What a tap on the screen
       * does — the harness path for "boot the game, then get out of my way".
       */
      skipIntro: () => {
        this.intro.finish();
      },
      /** Replay it from the top, curtain and all. Also the `intro` state's engine. */
      playIntro: () => {
        this.intro.restart();
      },
      /**
       * Announce wherever the pair is standing, exactly as walking in would.
       *
       * Real, not a stub: it runs the same `announce` the watcher runs, so a
       * probe can assert the card's text and weight without having to walk a
       * player across a region boundary for 0.3 s of stability first.
       */
      announcePlace: () => {
        this.placeTitles.announceHere(this.placeContext());
      },
      // §F.2: read the road cross-section back at a point. Pure query on the
      // profile tables — the same source the ribbon is lofted from — so a test
      // can assert "there is a planted median here" without a screenshot.
      roadProfileAt: (x: number, z: number) => roadProfileAt(x, z),
      // §F.2: the audit that makes §C falsifiable. Reproduces the spec's probe —
      // 8.00 m central difference, 1 m spacing, every carriageway and both
      // footway centre lines — so the 8 % cap is a measured claim, not a hope.
      gradeReport: () => gradeReport(),
      // §F.2: zoning is a pure function of the lattice, so this hook answers
      // before — and independently of — anything the city places.
      zoningReport: () => zoningReport(),
      setNpcCount: (count: number) => {
        this.world.setNpcRenderBudget(count);
      },
      // Whole population, not the render budget: an NPC stranded in a traffic
      // lane is stranded whether or not it survived the LOD cull this frame.
      //
      // Band AND class, because the band alone cannot answer the question the
      // census exists for. A service alley is a shared surface (§D.3) whose
      // entire 6.40 width reads as `travel`, so a probe that gates on the band
      // alone convicts the delivery-yard cast of standing in traffic.
      npcCensus: () =>
        this.world.agents.map((npc) => {
          const profile = roadProfileAt(npc.x, npc.z);
          return {
            x: npc.x,
            z: npc.z,
            activity: npc.activity,
            speed: npc.speed,
            crossing: npc.crossing,
            surface: profile.band ?? 'offroad',
            road: profile.cls ?? 'offroad',
          };
        }),
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      // The A/B switch for the post stack. `'off'` bypasses the composer and
      // takes the pre-PostFx `renderer.render` path, so two captures of the
      // same frozen frame differ by the grade and nothing else. Note that the
      // baseline it produces is un-antialiased (see `createRenderer`'s
      // `antialias: false` note), so edge density is not comparable across the
      // two — only colour and luminance are.
      setPostTier: (tier: PostTier) => {
        this.postFx.setTier(tier);
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
        this.placeTitles.setReducedMotion(enabled);
        this.intro.setReducedMotion(enabled);
        // LATCH the hour, never reset it. Reduced motion pins `animElapsed` to
        // zero, and a clock that read that would rewind the town to noon here —
        // which is exactly the frame a capture is about to photograph.
        this.clock.setFrozen(enabled, this.elapsed);
      },
      setHour: (hour: number) => {
        // Throws outside 0..24 rather than clamping: a clamping setter turns a
        // typo in a capture script into a plausible-looking wrong baseline.
        this.clock.setHour(hour, this.elapsed);
        // Schedules and shopfronts are hour-derived, so the new hour has to be
        // on screen before the very next frame, which may already be paused.
        this.reposePresentation();
      },
      hideDebugUi: (hidden: boolean) => {
        this.debugTools.setHidden(hidden);
      },
      // One switch for the whole cast: `blink.ts` is the single source the rigs,
      // the NPC packer and the traffic poser all read, so overriding it there
      // shuts every eye in the district on the same frame.
      setBlinkLid: (lid: number | null) => {
        setBlinkOverride(lid);
      },
      setCameraOffset: (x: number, y: number, z: number) => {
        // The opening shot writes the arm every frame; leaving it running would
        // ease straight back over whatever this sets.
        this.intro.finish();
        this.cameraRig.setOffset(x, y, z);
        this.cameraRig.snapTo(this.player.group.position);
      },
      // Drives the same clamp (CameraRig's zoom band, 7..32) a pinch or wheel
      // gesture would, so a capture exercises the real range instead of a
      // shortcut that could keep passing after the clamp changes. Relative,
      // like the gestures themselves: pass the CURRENT reading (diagnostics
      // camera.zoomRadius) plus a delta to reach a specific arm length.
      setCameraZoom: (deltaRadius: number) => {
        this.intro.finish();
        this.cameraRig.zoom(deltaRadius);
        this.cameraRig.snapTo(this.player.group.position);
      },
      punch: () => this.startPunch(),
      // Presses a bound action exactly as its key or button would, so a probe
      // exercises the real chain (latch -> voice -> rig) instead of a shortcut
      // that could keep passing after the binding breaks. Effects land on the
      // next frame, like any real press.
      action: (id: ActionId) => {
        if (!ACTION_BY_ID.has(id)) {
          throw new Error(
            `Unknown action: '${id}'. Bound actions: ${ACTIONS.map((a) => a.id).join(', ')}`,
          );
        }
        this.input.simulatePress(id);
      },
      // The live binding table: what each button shows and which key fires it.
      // A UI probe asserts the printed keycap against THIS, not against markup.
      bindings: () =>
        ACTIONS.map((action) => ({
          id: action.id,
          label: action.label,
          keyLabel: action.keyLabel,
          codes: [...action.codes],
          slot: action.slot,
        })),
      setHearts: (hearts: number, rescues?: number) => this.setHearts(hearts, rescues),
      setSettingsOpen: (open: boolean) => {
        if (open) this.settings.openPanel();
        else this.settings.close();
      },
      isSettingsOpen: () => this.settings.isOpen,
      setMapOpen: (open: boolean) => {
        if (open) this.mapOverlay.openPanel();
        else this.mapOverlay.close();
      },
      isMapOpen: () => this.mapOverlay.isOpen,
      setWardrobeOpen: (open: boolean) => {
        if (open) this.wardrobeUi.openPanel();
        else this.wardrobeUi.close();
      },
      isWardrobeOpen: () => this.wardrobeUi.isOpen,
      // Sustained running without having to hold a pointer down for the length
      // of a capture. Drives the same latch the on-screen pill sets, so a
      // "running" screenshot goes through the real run path.
      setRunLatched: (on: boolean) => {
        this.input.setRunLatched(on);
        this.syncHud();
      },
      isRunning: () => this.input.isRunning(),
      giveMallet: () => this.collectMallet(),
      nearestHittable: (kind: 'tree' | 'breakable') => {
        const position = this.player.group.position;
        return this.world.nearestHittable(position.x, position.z, kind);
      },
    };
  }

  /**
   * The one writer for life state, so the HUD can never disagree with the game.
   * Throws outside range rather than clamping — a capture script that asks for
   * six hearts out of five has a bug, and clamping would hide it in a baseline.
   */
  private setHearts(hearts: number, rescues?: number): void {
    if (!Number.isInteger(hearts) || hearts < 0 || hearts > MAX_HEARTS) {
      throw new Error(`hearts must be an integer in 0..${MAX_HEARTS}, got ${hearts}`);
    }
    if (rescues !== undefined) {
      if (!Number.isInteger(rescues) || rescues < 0 || rescues > MAX_RESCUES) {
        throw new Error(`rescues must be an integer in 0..${MAX_RESCUES}, got ${rescues}`);
      }
      this.rescues = rescues;
    }
    this.hearts = hearts;
    this.syncHud();
  }

  private resetRun(): void {
    // A reset that left an overlay up would pause the very run it just started.
    this.settings.close();
    this.mapOverlay.close();
    this.wardrobeUi.close();
    this.score = 0;
    this.elapsed = 0;
    this.complete = false;
    // A fresh run is a fresh noon. Without this an earlier `setHour` would leak
    // its offset across the reset, so `active-play` would capture at whatever
    // hour the previous state happened to leave behind.
    this.clock.setHour(START_HOUR, 0);
    this.moveTo(SPAWN.x, SPAWN.z);
    for (const pickup of this.pickups) {
      pickup.reset();
      pickup.group.rotation.y = this.rng() * Math.PI * 2;
    }
    this.hearts = MAX_HEARTS;
    this.rescues = MAX_RESCUES;
    this.syncHud();
  }

  private completeRun(): void {
    let earned = 0;
    for (const pickup of this.pickups) {
      if (pickup.active) {
        pickup.collect();
        earned += 1;
      }
    }
    // Pay for them, exactly as walking into them would. Skipping this would
    // make the `complete` state a lie about the wallet — the coin chip reads the
    // wallet now, so it would show 0 on a screen that says she picked them all.
    if (earned > 0) this.wardrobe.earn(earned, 'collectible');
    this.score = this.pickups.length;
    this.complete = true;
    this.syncHud();
  }

  /**
   * Push the whole HUD from game state. Safe to call every frame: every setter
   * in `Hud` early-outs when its value has not changed, which is what stops
   * `setProgress` tearing down and rebuilding its pip elements 60 times a
   * second for a readout that changes eight times a level.
   */
  private syncHud(): void {
    const down = this.hearts <= 0;
    this.hud.setHearts(this.hearts, MAX_HEARTS);
    this.hud.setRescues(this.rescues, MAX_RESCUES);
    // The coin chip reads the WALLET, not the flower count: they are the same
    // currency now, and only the wallet survives a `resetRun`. `score` stays
    // what it always was — objective progress, drawn as pips below.
    this.hud.setCoins(this.wardrobe.petals);
    this.hud.setProgress(this.score, this.pickups.length);
    this.hud.setDown(down);
    // The objective is decided HERE, after setDown, and it has to account for
    // `down` itself: this method runs every frame, so a line that only ever
    // said "Find the flowers" would overwrite the hug prompt one frame after
    // `setDown` wrote it, and the sat-down bear would be telling her to go
    // pick flowers.
    if (down) this.hud.setObjective('🫂', 'Wait for a hug!');
    else {
      this.hud.setObjective(
        this.complete ? '🎉' : '🌸',
        this.complete ? 'All found!' : 'Find the flowers',
      );
    }
    // "Give some transparency, like when running by" — the panels recede while
    // she is moving fast, so the world stays readable through them.
    this.hud.setDimmed(this.input.isRunning());
  }

  private publishDiagnostics(): void {
    const info = this.renderer.info;
    const motor = this.player.diagnostics();
    const colliders = this.world.physics.diagnostics;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.elapsed,
      score: this.score,
      targetScore: this.pickups.length,
      complete: this.complete,
      clock: this.clock.diagnostics(this.elapsed),
      player: {
        position: {
          x: this.player.group.position.x,
          y: this.player.group.position.y,
          z: this.player.group.position.z,
        },
        speed: this.player.velocity.length(),
        street:
          streetAt(this.player.group.position.x, this.player.group.position.z)?.name ?? null,
        interior: this.interiorRoom?.venueId ?? null,
      },
      // The indoor arm, so a capture can assert the camera walked in with the
      // player instead of inferring it from pixels. `clearance` below 1 means a
      // wall pulled the arm in; `throughDoorway` means it is trailing outside.
      camera: {
        interiorWeight: this.cameraRig.interiorWeight,
        clearance: this.cameraRig.armClearance,
        throughDoorway: this.cameraRig.armInDoorway,
        y: this.camera.position.y,
        zoomRadius: this.cameraRig.zoomRadius,
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        // Published so a capture can assert the grade is actually running.
        // Post adds fullscreen passes, not draw calls, so `calls` above cannot
        // tell an enabled stack from a bypassed one — without this row an
        // accidentally-off composer would read as a clean pass.
        post: this.postFx.diagnostics(),
      },
      wardrobe: this.wardrobe.diagnostics(),
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, this.tuning.maxDpr),
      },
      screen: this.screenMode.diagnostics(),
      // Stats and per-subsystem rows are one object so `world.ready` and
      // `world.npcs.rendered` are read the same way (§5.3).
      world: { ...this.world.getStats(), ...this.world.getSubsystemStats() },
      physics: {
        stepIndex: motor.stepIndex,
        substepsLastFrame: motor.substepsLastFrame,
        grounded: motor.grounded,
        verticalVelocity: motor.verticalVelocity,
        stepUps: motor.stepUps,
        surface: motor.surface,
        airJumps: motor.airJumps,
        colliders: colliders.colliders,
        triggers: colliders.triggers,
        queries: colliders.queries,
        baked: colliders.baked,
        companionGrounded: this.companion.grounded,
      },
      combat: { swings: this.swings, hits: this.punchHits, mallet: this.hasMallet },
      // The opening shot, and the card currently on screen. `intro.active` is the
      // gate the canvas inspector and the Playwright specs wait on before they
      // photograph anything — a curtain over the canvas reads as a blank render.
      intro: this.intro.diagnostics,
      titles: this.placeTitles.diagnostics,
      // `source: 'synth'` means the voice folders were empty at build time and
      // Bubu is babbling procedurally — expected on a clean clone, since the
      // samples are gitignored (src/assets/voice/README.md).
      audio: { ...this.audio.voiceStats, gestures: this.gestures, musicPlaying: this.audio.musicPlaying },
    };
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}
