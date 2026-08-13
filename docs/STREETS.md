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

The game **spawns you downtown**, at `(−94.3, −94)` on the east walkway of Boba
Boulevard, 18 units south of the Custard crossing, facing north up the boulevard
through the signal. `Game.SPAWN` derives that from `CITY.*` and the through-zone
offset, so it follows the lattice if the district moves.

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
| Meadow Highway | `hwy:0` | `(−126,−112) → (120,76)` | T-merges into Custard Blvd mid-block, climbs `x = −126` crossing Toffee & Gingersnap at 90°, then arcs east across the north meadow to the farm belt; the `meadow` vantage `(−8, 30)` sits ~20 units south of the arc |
| Prairie Highway | `hwy:1` | `(−16,54) → (−6,184)` | branches off the Meadow Hwy arc toward the northern prairie |
| Ridgeline Highway | `hwy:2` | `(88,44) → (160,−96)` | branches off Meadow Hwy at the farm-belt fork along the southeast ridge |

Highway junctions (all named crossings a highway takes part in):

| Junction | At | Control |
|---|---|---|
| Meadow Hwy × Custard Boulevard | `(−126, −112)` | T-merge |
| Meadow Hwy × Toffee Street | `(−126, −64)` | stop |
| Meadow Hwy × Gingersnap Street | `(−126, −16)` | stop |
| Meadow Hwy × Prairie Hwy | `(−16, 54)` | fork |
| Meadow Hwy × Ridgeline Hwy | `(88, 44)` | fork |

The old skew diagonal (`(−118,−112) → (8,−10)` through Boba, Tiramisu and
Waffle) is gone: its shallow crossings needed corner trims of 21–26 units,
which swallowed neighbouring junctions and pushed sidewalk geometry across the
carriageways. Every lattice crossing is now orthogonal (trim 8.4).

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
