# Asset provenance ledger

Every external asset in this repo is logged here with source and license **before**
it is committed. CC0 sources preferred: [Kenney](https://kenney.nl),
[Quaternius](https://quaternius.com), [Poly Haven](https://polyhaven.com),
[ambientCG](https://ambientcg.com). See CLAUDE.md → "Asset provenance".

All external assets are installed by [scripts/fetch-assets.mjs](scripts/fetch-assets.mjs),
which is the single source of truth for what gets downloaded and from where. Re-run it
with `node scripts/fetch-assets.mjs` (idempotent) or `--force` to refresh. It writes
`public/assets/inventory.json` listing every file that landed on disk.

| Asset | Path | Source | License | Added |
|---|---|---|---|---|
| Nature Kit — 89 GLB (trees, grass, flowers, rocks, logs, corn/wheat crop rows, dirt rows, fences, cliffs, paths) | `public/assets/models/kenney/nature/` | [kenney.nl/assets/nature-kit](https://kenney.nl/assets/nature-kit) | CC0 1.0 | 2026-08-12 |
| City Kit (Suburban) — 35 GLB (21 house types, driveways, paths, fences, planters, trees) | `public/assets/models/kenney/suburban/` | [kenney.nl/assets/city-kit-suburban](https://kenney.nl/assets/city-kit-suburban) | CC0 1.0 | 2026-08-12 |
| City Kit (Commercial) — 41 GLB (14 mid-rise, 5 skyscrapers, 16 low-detail blocks, awnings/parasols) | `public/assets/models/kenney/commercial/` | [kenney.nl/assets/city-kit-commercial](https://kenney.nl/assets/city-kit-commercial) | CC0 1.0 | 2026-08-12 |
| `aerial_grass_rock` 1k (diffuse/normal/ARM) — meadow + prairie ground | `public/assets/textures/polyhaven/grass/` | [polyhaven.com/a/aerial_grass_rock](https://polyhaven.com/a/aerial_grass_rock) | CC0 1.0 | 2026-08-12 |
| `raked_dirt` 1k (diffuse/normal/ARM) — ploughed farm fields | `public/assets/textures/polyhaven/soil/` | [polyhaven.com/a/raked_dirt](https://polyhaven.com/a/raked_dirt) | CC0 1.0 | 2026-08-12 |
| `aerial_asphalt_01` 1k (diffuse/normal/ARM) — city roads | `public/assets/textures/polyhaven/asphalt/` | [polyhaven.com/a/aerial_asphalt_01](https://polyhaven.com/a/aerial_asphalt_01) | CC0 1.0 | 2026-08-12 |
| `concrete_floor_01` 1k (diffuse/normal/ARM) — city pavement and lots | `public/assets/textures/polyhaven/concrete/` | [polyhaven.com/a/concrete_floor_01](https://polyhaven.com/a/concrete_floor_01) | CC0 1.0 | 2026-08-12 |
| `farm_field_puresky` 2k HDR — **CURRENTLY UNUSED**, see note below | `public/assets/hdri/farm_field_puresky_2k.hdr` | [polyhaven.com/a/farm_field_puresky](https://polyhaven.com/a/farm_field_puresky) | CC0 1.0 | 2026-08-12 |

Total on disk: ~19 MB. Kenney kits ship OBJ/FBX/GLB; only the GLB files the world
actually places are extracted, and the raw zips are cached outside the repo in
`node_modules/.cache/world-assets/`.

The two city kits' GLBs are **not self-contained**: all 76 of them declare an external
`Textures/colormap.png` image, so the fetch script reads each model's glTF JSON chunk and
pulls exactly the sidecars it references into the same kit folder. Without that sidecar the
loader logs ~50 "Couldn't load texture" errors and every building renders untextured.

### Retired: the sky HDRI

`farm_field_puresky_2k.hdr` no longer ships in any frame. `src/world/Sky.ts` replaced it
with an analytic gradient dome (1 draw call, 12 triangles, 0 textures) plus a `PMREMGenerator`
bake over that dome for image-based lighting, so the sky is now authored on the ART_BIBLE
palette instead of being fought back onto it, and the 5 MB download is gone from the load
path. Verified: `grep -rn "RGBELoader|\.hdr" src/` returns nothing.

The file is still on disk (5,033,248 bytes) and `scripts/fetch-assets.mjs` (`PH_HDRIS`) will
re-download it on the next asset fetch. Both are left in place deliberately — the row stays
so the licence is on record if a future time-of-day preset wants a real capture — but
**nothing loads it today**, and it should be deleted along with its `PH_HDRIS` entry if the
analytic dome is kept.

### Rejected texture

- **`aerial_mud_1`** (originally the `soil` layer) — CC0 and correct in principle, but it is
  a dark wet mud that renders almost black under the daylight sun, so every field read as a
  burnt patch. Replaced with `raked_dirt`, which is tilled and sunlit.

### Sourced-then-rejected

Recorded so the same ground is not re-searched:

- **Poly Haven 3D models** — CC0 and reachable, but photoscanned/high-poly. They clash
  with the Kenney low-poly kits and blow the triangle budget. Textures + HDRI only.
- **Quaternius Ultimate Nature Pack** — CC0, but downloads are behind a Google Drive
  folder with no stable direct URL, so it cannot be scripted reproducibly.
- **Kenney `tiny-farm` / `isometric-miniature-farm`** — 2D sprite kits, not 3D.
- **Barns, silos, windmills, tractors** — no CC0 low-poly source found across Kenney,
  Poly Haven or Quaternius. These are authored procedurally in
  [src/world/FarmStructures.ts](src/world/FarmStructures.ts) to match the Kenney palette.

## Vehicles (procedural, no imported assets)

The themed toy-car fleet (strawberry coupe, croissant van, carrot pickup, pea-pod
van, cupcake car, banana buggy, rainbow microbus, unicorn car, mint scooter, sunny
bicycle) is 100% procedural Three.js primitive geometry authored in
[src/vehicles/VehicleCatalog.ts](src/vehicles/VehicleCatalog.ts), baked to vertex
colours in the same style as the farm structures above. No model files, textures or
reference images were sourced or copied — the palette is original pastel work chosen
to sit beside the Kenney kits.

## Character voices (local-only, deliberately unversioned)

`src/assets/voice/<character>/*.{mp3,ogg,wav,m4a}` is the babble bank
[VoiceBank](src/systems/VoiceBank.ts) plays from. **No file in it is committed** —
`.gitignore` blocks the whole tree, so this ledger has no row to certify and a clean
clone ships zero voice bytes. `import.meta.glob` resolves the folder at build time, so
an empty folder is an empty record and issues no request at all; the bank falls back to
procedural synthesis and the game still builds, runs and passes the gates.

| Asset | Path | Source | License | Added |
|---|---|---|---|---|
| `atata-1.mp3` — one Bubu babble syllable (34.96 kB) | `src/assets/voice/bubu/` (**gitignored, local machine only**) | Supplied by Alan from `~/Desktop`, origin unstated | **UNVERIFIED — presumed copyrighted** | 2026-08-13 |

That row is a warning, not a clearance. GAME_DESIGN §11 rules the popular Bubu & Dudu
audio clips out: they are copyrighted recordings tied to the same IP as the characters,
and committing one would compound the exposure that already forces this repo private.
The file is used locally so the feature can be built and heard, and it stops at the
`.gitignore` line.

Before any voice sample may be committed it needs a real row here — source URL, licence,
date — and it must be either CC0/licensed or an original recording. Swapping one in is a
file drop into the same folder; no code changes. See
[src/assets/voice/README.md](src/assets/voice/README.md).

## Character rigs (procedural, no imported assets)

The Bubu/Dudu chibi rigs in `src/characters/` are 100% procedural Three.js
geometry (`plushieGeometry.ts` + primitives) — no model files, textures, or
image assets. They were modeled by *studying* official Bubu & Dudu sticker
artwork found online (2026-08-12, at Alan's request); those reference images
are copyrighted by Huang Xiao B and were **never copied into this repo** —
only measured proportions/colors inform the code. The IP constraint in
CLAUDE.md (repo stays private, nothing published) applies to these rigs.

## Costumes (procedural, no imported assets)

The 29-piece costume catalogue is data, not art: `src/systems/economy/catalogue.ts`
describes every piece as a short list of primitives (dome, disc, band, cone,
sheet, blob, box, star, tube) in rig-local units, and
`src/characters/CostumeBuilder.ts` turns that list into merged Three.js geometry
at runtime. **No model files, textures, image assets or fonts** — nothing was
downloaded, and there is nothing here to license.

Colours come from the existing `PALETTE` in
`src/world/interior/primitives.ts`, so costumes inherit the town's palette
rather than introducing a new one.

Two things this deliberately avoids, both flagged in CLAUDE.md:

- **No sourced accessory models.** The rigs already sit on a sensitive IP
  question; importing third-party hats and capes on top of them would stack a
  second provenance question onto the first.
- **No character identity in the costumes.** Costumes are additive layers on
  sockets exposed by the `CharacterRig` interface
  (`anchors()`/`wear()`), never a replacement rig. If the characters are ever
  swapped out, the whole catalogue moves across unchanged — it dresses a rig,
  not Bubu.
