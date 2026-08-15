/**
 * Place names — the layer that lets the game SAY where you are.
 *
 * Two questions are answered here and nowhere else:
 *
 *   1. `regionAt(x, z)`  — which named part of the world is this point in?
 *   2. `venuePlace(spec)` — what is this building called, and what is it FOR?
 *
 * Both return the same `Place` shape (icon + h1 + h2) because the two title
 * cards in `systems/PlaceTitles.ts` render the same three fields; only the size
 * and the timing differ between "you have arrived in Bellflower Park" and "you
 * walked into the bakery".
 *
 * DERIVED, NOT AUTHORED. Every boundary below is read back from the functions
 * that actually build the world — `cityParkRect()`, `downtownRadius()`, the
 * zoning table, `fieldPlotAt()` — so a region can never name a patch of ground
 * the generator has since moved. The one thing written down by hand is the
 * *names*, which is the only part a generator cannot know.
 *
 * Pure and side-effect free: no module-level calls into `worldMap`/`RoadNetwork`
 * (they evaluate each other — see `worldMap.ts`'s header), so everything here
 * resolves lazily on first use.
 *
 * Reading level: GAME_DESIGN §0 — icon first, and every subtitle is a phrase a
 * six-year-old can read out loud. Nothing here is ever text-only.
 */

import { cityParkRect } from './RoadNetwork';
import type { VenueKind, VenueSpec } from './VenueCatalogue';
import { cityBlocks, downtownRadius, type Zone } from './Zoning';
import { CITY, FARMSTEADS, fieldPlotAt } from './worldMap';

/**
 * One named place, ready to render.
 *
 * `title` is the h1 and `subtitle` the h2 — the two-tier card the owner asked
 * for. For a region the subtitle is where the region *is*; for a building it is
 * what the building is *for*.
 */
export interface Place {
  /** Stable key. The title system dedupes announcements on this, never on the text. */
  readonly id: string;
  /** h1 — the name. */
  readonly title: string;
  /** h2 — where it is (regions) or what it is for (venues). */
  readonly subtitle: string;
  /** Icon first (GAME_DESIGN §0): the card never announces with text alone. */
  readonly icon: string;
}

/**
 * The hub town's name, from docs/GAME_DESIGN.md §4 (normative for content).
 *
 * One constant, used by the opening card and by every region subtitle, so
 * renaming the town is a one-line change.
 */
export const TOWN_NAME = 'Bubu Town';

/** How far from the park's crest still counts as being on the hill, in world units. */
const HILL_RADIUS = 26;
/** How close to a barn counts as being in its yard. */
const FARMSTEAD_RADIUS = 34;

const REGIONS = {
  hill: {
    id: 'region:bellflower-hill',
    title: 'Bellflower Hill',
    subtitle: 'The top of the park',
    icon: '⛰️',
  },
  park: {
    id: 'region:bellflower-park',
    title: 'Bellflower Park',
    subtitle: TOWN_NAME,
    icon: '🌳',
  },
  downtown: {
    id: 'region:downtown',
    title: 'Downtown',
    subtitle: TOWN_NAME,
    icon: '🏙️',
  },
  market: {
    id: 'region:market-rows',
    title: 'Market Rows',
    subtitle: TOWN_NAME,
    icon: '🛍️',
  },
  civic: {
    id: 'region:civic-green',
    title: 'Civic Green',
    subtitle: TOWN_NAME,
    icon: '🏛️',
  },
  cocoa: {
    id: 'region:cocoa-quarter',
    title: 'Cocoa Quarter',
    subtitle: `Where ${TOWN_NAME} sleeps`,
    icon: '🏡',
  },
  fields: {
    id: 'region:sunny-fields',
    title: 'Sunny Fields',
    subtitle: 'Rows and rows of green',
    icon: '🌾',
  },
  pasture: {
    id: 'region:clover-pasture',
    title: 'Clover Pasture',
    subtitle: 'Long grass and fences',
    icon: '🐄',
  },
  farmstead: {
    id: 'region:hazel-farm',
    title: 'Hazel Farm',
    subtitle: 'A barn and a big silo',
    icon: '🚜',
  },
  prairie: {
    id: 'region:whisper-prairie',
    title: 'Whisper Prairie',
    subtitle: 'The wide open east',
    icon: '🌤️',
  },
  meadow: {
    id: 'region:buttercup-meadow',
    title: 'Buttercup Meadow',
    subtitle: `Just outside ${TOWN_NAME}`,
    icon: '🌼',
  },
} as const satisfies Record<string, Place>;

/** Zone → the neighbourhood that zone reads as, once you are past downtown. */
const REGION_BY_ZONE: Readonly<Record<Zone, Place>> = {
  civic: REGIONS.civic,
  commercial: REGIONS.market,
  residential: REGIONS.cocoa,
  park: REGIONS.park,
};

/**
 * Block list, resolved once on first ask.
 *
 * `cityBlocks()` walks the whole lattice, and the region lookup runs every
 * frame while the player is walking. Lazy rather than top-level for the reason
 * in this file's header: reading the lattice at module-evaluation time reaches
 * into `worldMap` while it is still initialising.
 */
let blockCache: ReturnType<typeof cityBlocks> | null = null;

function zoneAt(x: number, z: number): Zone {
  blockCache ??= cityBlocks();
  let best: Zone = 'residential';
  let bestDistance = Infinity;
  for (const block of blockCache) {
    // Chebyshev, not Euclidean: blocks are rectangles on a grid, and the
    // nearest-centre test should pick the one you are standing IN even when a
    // diagonal neighbour's centre happens to be closer as the crow flies.
    const distance = Math.max(Math.abs(x - block.centreX), Math.abs(z - block.centreZ));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = block.zone;
    }
  }
  return best;
}

/**
 * The named region containing a world point. Total — every point on the map
 * answers something, because a title card that sometimes has nothing to say is
 * a card the player learns to ignore.
 *
 * Order is resolution order, tightest first: the hill is inside the park, the
 * park is inside the district, and the district is inside the meadow.
 */
export function regionAt(x: number, z: number): Place {
  const park = cityParkRect();
  if (park && x >= park.x0 && x <= park.x1 && z >= park.z0 && z <= park.z1) {
    // The dome in `worldMap.landformsAt` is the circle inscribed in this
    // rectangle, so its centre IS the crest — see `ScatterField.parkCrestDistance`,
    // which derives the same point the same way rather than hard-coding it.
    const crestX = (park.x0 + park.x1) / 2;
    const crestZ = (park.z0 + park.z1) / 2;
    return Math.hypot(x - crestX, z - crestZ) <= HILL_RADIUS ? REGIONS.hill : REGIONS.park;
  }

  const inCity =
    Math.abs(x - CITY.centerX) <= CITY.halfX && Math.abs(z - CITY.centerZ) <= CITY.halfZ;
  if (inCity) {
    if (Math.hypot(x - CITY.centerX, z - CITY.centerZ) <= downtownRadius()) {
      return REGIONS.downtown;
    }
    return REGION_BY_ZONE[zoneAt(x, z)];
  }

  const field = fieldPlotAt(x, z);
  if (field) return field.kind === 2 ? REGIONS.pasture : REGIONS.fields;

  for (const farm of FARMSTEADS) {
    if (Math.hypot(x - farm.x, z - farm.z) <= FARMSTEAD_RADIUS) return REGIONS.farmstead;
  }

  // The dry east/south quarter (`drynessAt` > 0 territory): open ground with no
  // crop rows and no town in sight.
  if (x > 96 && z > 96) return REGIONS.prairie;
  return REGIONS.meadow;
}

/**
 * What each kind of building is FOR, in one line, plus its icon.
 *
 * This is the h2 of the interior card and it is the whole reason that card
 * exists: "Sugarpaw Bakery" tells a five-year-old which door she is looking at,
 * "Fresh bread and cake" tells her why she would go in. Kept to four or five
 * short words — it is read while she is walking, not studied.
 */
const VENUE_PURPOSE: Readonly<Record<VenueKind, { purpose: string; icon: string }>> = {
  bakery: { purpose: 'Fresh bread and cake', icon: '🥐' },
  clinic: { purpose: 'Feel better here', icon: '🩺' },
  school: { purpose: 'Learn and play', icon: '✏️' },
  cafe: { purpose: 'Cocoa and a sit down', icon: '☕' },
  library: { purpose: 'Borrow a story', icon: '📚' },
  post: { purpose: 'Send a letter', icon: '✉️' },
  fire: { purpose: 'The fire trucks live here', icon: '🚒' },
  police: { purpose: 'Ask for help', icon: '🚓' },
  grocer: { purpose: 'Fruit, milk and snacks', icon: '🧺' },
  florist: { purpose: 'Flowers for a friend', icon: '💐' },
  icecream: { purpose: 'Scoops and sprinkles', icon: '🍦' },
  toys: { purpose: 'Toys and games', icon: '🧸' },
  bank: { purpose: 'Keep your Bearos safe', icon: '🪙' },
  station: { purpose: 'Catch the little train', icon: '🚉' },
  townhall: { purpose: 'The town office', icon: '🏛️' },
  pavilion: { purpose: 'Shade in the park', icon: '⛱️' },
  gym: { purpose: 'Jump, stretch, wiggle', icon: '🤸' },
  music: { purpose: 'Songs and shiny drums', icon: '🎵' },
  petshop: { purpose: 'Say hello to the pets', icon: '🐾' },
  salon: { purpose: 'A brand new hairdo', icon: '💇' },
  arcade: { purpose: 'Games and prizes', icon: '🕹️' },
  home: { purpose: 'Somebody lives here', icon: '🏠' },
  apartment: { purpose: 'Lots of homes in one', icon: '🏢' },
};

/**
 * The card for a building you can walk into: its own name, and what it is for.
 *
 * The name comes from the venue's `displayName` (the catalogue is the authority
 * — the sign over the door and this card must never disagree) and the purpose
 * from its kind, so a new venue of an existing kind needs no new copy.
 */
export function venuePlace(spec: VenueSpec): Place {
  const meaning = VENUE_PURPOSE[spec.kind];
  return {
    id: `venue:${spec.id}`,
    title: spec.displayName,
    subtitle: meaning.purpose,
    icon: meaning.icon,
  };
}

/** Every region name, for the map legend and for `states()`. Stable order. */
export function allRegions(): readonly Place[] {
  return Object.values(REGIONS);
}
