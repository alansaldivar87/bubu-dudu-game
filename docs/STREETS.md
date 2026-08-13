# Street map

Every road in the world has a name, so map work can be referenced as "the shop
on Waffle Avenue" instead of coordinates. Names are assigned deterministically
in [src/world/streetNames.ts](../src/world/streetNames.ts) from the road
network's `route` ids ([src/world/RoadNetwork.ts](../src/world/RoadNetwork.ts))
— nothing here is hand-placed, so this table regenerates itself if the lattice
moves. **If `CITY.*` or the name pools change, update this table.**

Compass convention: **north = −z, west = −x** (so "north → south" is ascending
`z`, "west → east" is ascending `x`).

## Boulevards (the two signalised downtown spines, §2.6)

| Name | Runs | Centre line | Extent |
|---|---|---|---|
| **Boba Boulevard** | north–south | `x = −102` | `z −232 … 8` |
| **Custard Boulevard** | east–west | `z = −112` | `x −246 … 42` |

They cross at **(−102, −112)** — the town centre. Every signalised
intersection in the game is on one of these two.

## Avenues (north–south lattice lines, west → east)

| Name | Centre line | Route id |
|---|---|---|
| Butterscotch Avenue | `x = −246` | `st:x:-246` |
| Croissant Avenue | `x = −198` | `st:x:-198` |
| Macaron Avenue | `x = −150` | `st:x:-150` |
| *Boba Boulevard* | `x = −102` | `st:x:-102` |
| Tiramisu Avenue | `x = −54` | `st:x:-54` |
| Waffle Avenue | `x = −6` | `st:x:-6` |
| Pudding Avenue | `x = 42` | `st:x:42` |

All avenues run `z −232 … 8` (the city rectangle).

## Streets (east–west lattice lines, north → south)

| Name | Centre line | Route id |
|---|---|---|
| Cinnamon Street | `z = −208` | `st:z:-208` |
| Mochi Street | `z = −160` | `st:z:-160` |
| *Custard Boulevard* | `z = −112` | `st:z:-112` |
| Toffee Street | `z = −64` | `st:z:-64` |
| Gingersnap Street | `z = −16` | `st:z:-16` |

All streets run `x −246 … 42`.

## Highways

| Name | Route id | Path | Serves |
|---|---|---|---|
| Meadow Highway | `hwy:0` | `(−118,−112) → (120,76)` | city → spawn meadow → farm belt; spawn `(−8, 30)` sits ~24 units north of it |
| Prairie Highway | `hwy:1` | `(8,−10) → (30,176)` | branches off Meadow Hwy toward the northern prairie |
| Ridgeline Highway | `hwy:2` | `(86,52) → (158,−96)` | branches off Meadow Hwy along the southeast ridge |

## Using the names in code and tests

```ts
import { streetAt, findStreet, intersectionOf, namedStreets } from './world/streetNames';

streetAt(-6, -80)?.name;                      // "Waffle Avenue" (right-of-way containment)
findStreet('waffle avenue')?.a;               // extent endpoints, case-insensitive
intersectionOf('Boba Boulevard', 'Toffee Street');  // { x: -102, z: -64 }
namedStreets();                               // the full registry
```

- Diagnostics publish the player's current street every frame:
  `window.__THREE_GAME_DIAGNOSTICS__.player.street` (null when off-road).
- `RoadEdge.route` is the join key from any edge back to its name.
- The street-name blades at intersections ([RoadSigns.ts](../src/world/RoadSigns.ts))
  are still blank slabs; rendering these names onto them is future work.
