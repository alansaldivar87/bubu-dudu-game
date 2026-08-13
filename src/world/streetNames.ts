import { buildRoadNetwork, roadProfile, type RoadClass, type Vec2 } from './RoadNetwork';

/**
 * Display names for every road in the world, keyed by `RoadEdge.route`.
 *
 * The point of this module is *referability*: "move the bakery to Waffle
 * Avenue" beats "the fourth vertical lattice line from the west". Names are
 * assigned deterministically from the network's own route ids, so they never
 * drift between runs and never touch a seed stream:
 *
 * - N-S lattice lines (constant x) are **Avenues**, named west → east.
 * - E-W lattice lines (constant z) are **Streets**, named north → south.
 * - The two signalised downtown spines (§2.6) are **Boulevards** — the median
 *   line of each axis, which by lattice construction is the district centre.
 * - The three authored highway polylines carry fixed **Highway** names.
 *
 * The full name ↔ coordinate table lives in [docs/STREETS.md](../../docs/STREETS.md);
 * regenerate that table if the lattice or the pools below change.
 *
 * Module-eval safety (see the RoadNetwork header): nothing here reads CITY or
 * builds the network at import time — the table is memoised behind `table()`.
 */

export interface NamedStreet {
  /** `RoadEdge.route` id — the join key back into the network. */
  readonly route: string;
  readonly name: string;
  readonly profile: RoadClass;
  /** 'ns' = constant-x avenue, 'ew' = constant-z street, 'route' = highway polyline. */
  readonly orientation: 'ns' | 'ew' | 'route';
  /** Full extent of the named road, first endpoint → last. */
  readonly a: Vec2;
  readonly b: Vec2;
  /** Total arc length in world units. */
  readonly length: number;
}

/** Fixed names for the authored `HIGHWAYS` polylines, by index. */
const HIGHWAY_NAMES: readonly string[] = [
  'Meadow Highway', // city → spawn meadow → farm belt
  'Prairie Highway', // northbound branch toward the prairie
  'Ridgeline Highway', // southeast branch along the ridge
];

/** N-S avenue names, dealt west → east. Dessert-cart tone, per the cozy-town bible. */
const AVENUE_POOL: readonly string[] = [
  'Butterscotch Avenue',
  'Croissant Avenue',
  'Macaron Avenue',
  'Tiramisu Avenue',
  'Waffle Avenue',
  'Pudding Avenue',
  'Eclair Avenue',
  'Strudel Avenue',
  'Biscotti Avenue',
  'Muffin Avenue',
  'Scone Avenue',
  'Pretzel Avenue',
];

/** E-W street names, dealt north → south. */
const STREET_POOL: readonly string[] = [
  'Cinnamon Street',
  'Mochi Street',
  'Toffee Street',
  'Gingersnap Street',
  'Praline Street',
  'Nougat Street',
  'Brioche Street',
  'Sorbet Street',
  'Marzipan Street',
  'Honeycomb Street',
  'Caramel Street',
  'Taffy Street',
];

/** The signalised spines (§2.6) get Boulevard names instead of a pool draw. */
const NS_BOULEVARD = 'Boba Boulevard';
const EW_BOULEVARD = 'Custard Boulevard';

interface Table {
  readonly list: readonly NamedStreet[];
  readonly byRoute: ReadonlyMap<string, NamedStreet>;
  readonly byKey: ReadonlyMap<string, NamedStreet>;
}

let tableCache: Table | null = null;

/** Lookup key: case-insensitive, punctuation/whitespace-insensitive. */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildTable(): Table {
  const network = buildRoadNetwork();

  // Aggregate edges by route. Edge order within a route follows authoring order
  // (highway sub-segments run head → tail), so first `a` / last `b` span the road.
  const spans = new Map<
    string,
    { profile: RoadClass; a: Vec2; b: Vec2; length: number }
  >();
  for (const edge of network.edges) {
    const found = spans.get(edge.route);
    const b: Vec2 = { x: edge.points[2], z: edge.points[3] };
    if (found) {
      found.b = b;
      found.length += edge.length;
    } else {
      spans.set(edge.route, {
        profile: edge.profile,
        a: { x: edge.points[0], z: edge.points[1] },
        b,
        length: edge.length,
      });
    }
  }

  // The lattice is built symmetric around the district centre with the centre
  // line always present, so the median value of each axis IS the signal spine —
  // no CITY import needed (and none allowed at module scope).
  const xs: number[] = [];
  const zs: number[] = [];
  for (const route of spans.keys()) {
    if (route.startsWith('st:x:')) xs.push(Number(route.slice(5)));
    else if (route.startsWith('st:z:')) zs.push(Number(route.slice(5)));
  }
  xs.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const spineX = xs[(xs.length - 1) >> 1];
  const spineZ = zs[(zs.length - 1) >> 1];

  const pooled = (pool: readonly string[], index: number, fallback: string): string =>
    index < pool.length ? pool[index] : `${fallback} ${index + 1}`;

  const list: NamedStreet[] = [];
  const push = (route: string, name: string, orientation: NamedStreet['orientation']): void => {
    const span = spans.get(route);
    if (!span) return;
    list.push({
      route,
      name,
      orientation,
      profile: span.profile,
      a: span.a,
      b: span.b,
      length: span.length,
    });
  };

  for (let h = 0; spans.has(`hwy:${h}`); h += 1) {
    push(`hwy:${h}`, pooled(HIGHWAY_NAMES, h, 'Highway'), 'route');
  }
  let avenue = 0;
  for (const x of xs) {
    const name = x === spineX ? NS_BOULEVARD : pooled(AVENUE_POOL, avenue++, 'Avenue');
    push(`st:x:${x}`, name, 'ns');
  }
  let street = 0;
  for (const z of zs) {
    const name = z === spineZ ? EW_BOULEVARD : pooled(STREET_POOL, street++, 'Street');
    push(`st:z:${z}`, name, 'ew');
  }

  const byRoute = new Map<string, NamedStreet>();
  const byKey = new Map<string, NamedStreet>();
  for (const named of list) {
    byRoute.set(named.route, named);
    byKey.set(normalise(named.name), named);
    byKey.set(normalise(named.route), named);
  }
  return { list, byRoute, byKey };
}

function table(): Table {
  if (!tableCache) tableCache = buildTable();
  return tableCache;
}

/** Every named road, highways first, then avenues west → east, streets north → south. */
export function namedStreets(): readonly NamedStreet[] {
  return table().list;
}

/** Display name for a `RoadEdge.route` id, or null for an unknown route. */
export function streetName(route: string): string | null {
  return table().byRoute.get(route)?.name ?? null;
}

/**
 * The named street whose right-of-way contains the point, or null off-road.
 * Uses the network's own `nearestEdge` + the class ROW, so "on Waffle Avenue"
 * means sidewalk-to-sidewalk, not just the asphalt.
 */
export function streetAt(x: number, z: number): NamedStreet | null {
  const network = buildRoadNetwork();
  const hit = network.nearestEdge(x, z);
  const edge = network.edges[hit.edge];
  if (!edge) return null;
  // True distance to the clamped projection, NOT `hit.lateral`: past an edge's
  // endpoint the lateral only carries the perpendicular component, so the meadow
  // 22 units off an avenue's end would otherwise still read as "on the avenue".
  const point: Vec2 = { x: 0, z: 0 };
  network.sample(hit.edge, hit.t, point);
  const distance = Math.hypot(x - point.x, z - point.z);
  if (distance > roadProfile(edge.profile).rightOfWay / 2) return null;
  return table().byRoute.get(edge.route) ?? null;
}

/** Look a street up by display name or route id; forgiving about case/punctuation. */
export function findStreet(query: string): NamedStreet | null {
  return table().byKey.get(normalise(query)) ?? null;
}

/**
 * Where two named streets cross, or null if they never meet. Accepts names or
 * route ids ("Boba Boulevard", "st:z:-112"). Diagonal highways may cross a
 * lattice line more than once; the first graph node found wins.
 */
export function intersectionOf(first: string, second: string): Vec2 | null {
  const a = findStreet(first);
  const b = findStreet(second);
  if (!a || !b || a.route === b.route) return null;
  const network = buildRoadNetwork();
  const routes = new Map<number, string>();
  for (const edge of network.edges) routes.set(edge.id, edge.route);
  for (const node of network.nodes) {
    let onA = false;
    let onB = false;
    for (const edgeId of node.approaches) {
      const route = routes.get(edgeId);
      if (route === a.route) onA = true;
      else if (route === b.route) onB = true;
    }
    if (onA && onB) return { x: node.x, z: node.z };
  }
  return null;
}
