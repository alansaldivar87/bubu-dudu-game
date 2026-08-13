#!/usr/bin/env node
// Downloads every external world asset into public/assets/.
//
// Single source of truth for provenance: the MANIFEST below is mirrored into
// ASSETS.md (see CLAUDE.md -> "Asset provenance"). Everything here is CC0.
// Idempotent: existing files are skipped unless --force is passed.
//
//   node scripts/fetch-assets.mjs            # download what is missing
//   node scripts/fetch-assets.mjs --force    # re-download everything
//   node scripts/fetch-assets.mjs --list     # list zip contents, download nothing
//
// Zero runtime dependencies: the ZIP reader below is ~50 lines of inflateRaw so
// the pipeline works the same on Windows, macOS and CI without adding a dep.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public', 'assets');
const CACHE = join(ROOT, 'node_modules', '.cache', 'world-assets');

// --- Manifest ---------------------------------------------------------------

// Kenney kits ship OBJ + FBX + GLB; we keep only the GLB models that the world
// actually places, so the repo does not carry a few hundred unused meshes.
const KENNEY_KITS = [
  {
    slug: 'nature-kit',
    out: 'nature',
    // Meadow/prairie vegetation, farm crops and fencing.
    keep: [
      // Canopy. Deliberately mixed silhouettes so treelines do not read as one shape.
      'tree_default', 'tree_detailed', 'tree_oak', 'tree_tall', 'tree_thin',
      'tree_simple', 'tree_small', 'tree_fat', 'tree_blocks', 'tree_cone',
      'tree_plateau', 'tree_default_fall', 'tree_oak_fall', 'tree_simple_fall',
      'tree_pineDefaultA', 'tree_pineRoundA', 'tree_pineTallA', 'tree_pineSmallA',
      // Ground cover.
      'grass', 'grass_large', 'grass_leafs', 'grass_leafsLarge',
      'plant_bush', 'plant_bushDetailed', 'plant_bushLarge', 'plant_bushSmall',
      'plant_flatShort', 'plant_flatTall',
      'flower_purpleA', 'flower_purpleB', 'flower_redA', 'flower_redB',
      'flower_yellowA', 'flower_yellowB',
      'mushroom_red', 'mushroom_tan',
      // Rocks and deadwood.
      'rock_smallA', 'rock_smallB', 'rock_smallC', 'rock_smallFlatA', 'rock_smallFlatB',
      'rock_largeA', 'rock_largeB', 'rock_tallA', 'rock_tallB',
      'stone_smallA', 'stone_smallB', 'stone_largeA',
      'log', 'log_large', 'log_stack', 'stump_old', 'stump_round', 'stump_square',
      // Farm: crop rows at harvest-ready stages plus the bare soil rows under them.
      'crops_cornStageC', 'crops_cornStageD', 'crops_wheatStageA', 'crops_wheatStageB',
      'crops_leafsStageA', 'crops_leafsStageB', 'crops_bambooStageB',
      'crops_dirtRow', 'crops_dirtRowEnd', 'crops_dirtDoubleRow', 'crops_dirtSingle',
      'crop_carrot', 'crop_melon', 'crop_pumpkin', 'crop_turnip',
      'fence_simple', 'fence_simpleCenter', 'fence_simpleHigh', 'fence_simpleLow',
      'fence_planks', 'fence_planksDouble', 'fence_corner', 'fence_gate', 'fence_bend',
      // Terrain dressing.
      'cliff_rock', 'cliff_block_rock', 'cliff_blockSlope_rock', 'cliff_large_rock',
      'path_stone', 'path_stoneCircle', 'path_wood',
      'campfire_logs', 'sign', 'pot_large', 'tent_smallClosed',
    ],
  },
  {
    slug: 'city-kit-suburban',
    out: 'suburban',
    // Farmhouses, outbuildings and the low-rise town edge.
    keep: [
      'building-type-a', 'building-type-b', 'building-type-c', 'building-type-d',
      'building-type-e', 'building-type-f', 'building-type-g', 'building-type-h',
      'building-type-i', 'building-type-j', 'building-type-k', 'building-type-l',
      'building-type-m', 'building-type-n', 'building-type-o', 'building-type-p',
      'building-type-q', 'building-type-r', 'building-type-s', 'building-type-t',
      'building-type-u',
      'driveway-long', 'driveway-short',
      'path-long', 'path-short', 'path-stones-long', 'path-stones-short',
      'fence', 'fence-low', 'fence-1x2', 'fence-1x3', 'fence-1x4',
      'planter', 'tree-large', 'tree-small',
    ],
  },
  {
    slug: 'city-kit-commercial',
    out: 'commercial',
    // Downtown blocks. The `low-detail-*` set doubles as the distance LOD.
    keep: [
      'building-a', 'building-b', 'building-c', 'building-d', 'building-e',
      'building-f', 'building-g', 'building-h', 'building-i', 'building-j',
      'building-k', 'building-l', 'building-m', 'building-n',
      'building-skyscraper-a', 'building-skyscraper-b', 'building-skyscraper-c',
      'building-skyscraper-d', 'building-skyscraper-e',
      'low-detail-building-a', 'low-detail-building-b', 'low-detail-building-c',
      'low-detail-building-d', 'low-detail-building-e', 'low-detail-building-f',
      'low-detail-building-g', 'low-detail-building-h', 'low-detail-building-i',
      'low-detail-building-j', 'low-detail-building-k', 'low-detail-building-l',
      'low-detail-building-m', 'low-detail-building-n',
      'low-detail-building-wide-a', 'low-detail-building-wide-b',
      'detail-awning', 'detail-awning-wide', 'detail-overhang', 'detail-overhang-wide',
      'detail-parasol-a', 'detail-parasol-b',
    ],
  },
];

// Poly Haven textures. `arm` packs AO/Roughness/Metalness into one RGB file,
// which is one texture unit instead of three on the terrain shader.
const PH_TEXTURES = [
  { slug: 'aerial_grass_rock', out: 'grass', note: 'meadow + prairie ground' },
  // Tilled, sunlit dirt. `aerial_mud_1` reads almost black under the sun light,
  // which made every field look like a burnt patch instead of ploughed soil.
  { slug: 'raked_dirt', out: 'soil', note: 'ploughed farm fields' },
  { slug: 'aerial_asphalt_01', out: 'asphalt', note: 'city roads' },
  { slug: 'concrete_floor_01', out: 'concrete', note: 'city pavement / lots' },
];
const PH_MAPS = [
  { api: 'Diffuse', file: 'diffuse' },
  { api: 'nor_gl', file: 'normal' },
  { api: 'arm', file: 'arm' },
];

// Daylight IBL + sky background.
const PH_HDRIS = [{ slug: 'farm_field_puresky', res: '2k' }];

// --- Tiny helpers -----------------------------------------------------------

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const LIST_ONLY = args.has('--list');

function log(...parts) {
  console.log(...parts);
}

async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

async function fetchBuffer(url, label) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'bubu-dudu-game-asset-fetcher' },
  });
  if (!response.ok) {
    throw new Error(`${label}: HTTP ${response.status} for ${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  log(`    fetched ${label} (${(buffer.length / 1e6).toFixed(2)} MB)`);
  return buffer;
}

// Cache raw downloads outside the repo so re-runs are cheap and `--force` on a
// single kit does not re-pull 30 MB of zips.
async function cachedFetch(url, cacheName, label) {
  const cachePath = join(CACHE, cacheName);
  if (!FORCE && existsSync(cachePath)) {
    log(`    cache hit ${label}`);
    return readFile(cachePath);
  }
  const buffer = await fetchBuffer(url, label);
  await ensureDir(CACHE);
  await writeFile(cachePath, buffer);
  return buffer;
}

async function writeAsset(relativePath, buffer) {
  const target = join(PUBLIC, relativePath);
  await ensureDir(dirname(target));
  await writeFile(target, buffer);
  return target;
}

// --- Minimal ZIP reader (central directory + inflateRaw) --------------------

function readZipEntries(zip) {
  // End-of-central-directory record; scan backwards past the optional comment.
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0 && i > zip.length - 22 - 0xffff; i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive (no end-of-central-directory record).');

  const count = zip.readUInt16LE(eocd + 10);
  let cursor = zip.readUInt32LE(eocd + 16);
  const entries = [];

  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLength);

    entries.push({
      name,
      read() {
        if (zip.readUInt32LE(localOffset) !== 0x04034b50) {
          throw new Error(`Bad local header for ${name}`);
        }
        // The local header repeats the name/extra lengths and they can differ
        // from the central directory's, so always re-read them here.
        const localNameLength = zip.readUInt16LE(localOffset + 26);
        const localExtraLength = zip.readUInt16LE(localOffset + 28);
        const start = localOffset + 30 + localNameLength + localExtraLength;
        const raw = zip.subarray(start, start + compressedSize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw);
        throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
      },
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// --- Kenney -----------------------------------------------------------------

// Kenney serves the archive from a hashed /media/ path that changes whenever a
// kit is revised, so resolve it from the asset page instead of hardcoding it.
async function resolveKenneyZipUrl(slug) {
  const page = await fetch(`https://kenney.nl/assets/${slug}`, { redirect: 'follow' });
  if (!page.ok) throw new Error(`Kenney page for ${slug}: HTTP ${page.status}`);
  const html = await page.text();
  const match = html.match(/https:\/\/kenney\.nl\/media\/pages\/assets\/[^'"]*\.zip/);
  if (!match) throw new Error(`No download link found on Kenney page for ${slug}`);
  return match[0];
}

async function installKenneyKit(kit) {
  log(`  ${kit.slug}`);
  const url = await resolveKenneyZipUrl(kit.slug);
  const zip = await cachedFetch(url, `kenney_${kit.slug}.zip`, `${kit.slug}.zip`);
  const entries = readZipEntries(zip);
  const glbs = entries.filter((entry) => entry.name.toLowerCase().endsWith('.glb'));

  if (LIST_ONLY) {
    log(`    ${entries.length} entries, ${glbs.length} GLB:`);
    for (const entry of glbs) log(`      ${entry.name}`);
    return { kit, url, files: [], skipped: glbs.length };
  }

  const wanted = new Set(kit.keep);
  const written = [];
  const seen = new Set();

  for (const entry of glbs) {
    const base = posix.basename(entry.name).replace(/\.glb$/i, '');
    if (!wanted.has(base) || seen.has(base)) continue;
    seen.add(base);
    const relative = `models/kenney/${kit.out}/${base}.glb`;
    if (!FORCE && existsSync(join(PUBLIC, relative))) {
      written.push(relative);
      continue;
    }
    await writeAsset(relative, entry.read());
    written.push(relative);
  }

  // The city kits' GLBs are not self-contained: they point at a shared
  // `Textures/colormap.png` sidecar next to the model. Pull exactly the URIs
  // the kept models reference rather than guessing at a folder name.
  const sidecars = await installGlbSidecars(kit, entries, written);
  written.push(...sidecars);

  const missing = [...wanted].filter((name) => !seen.has(name));
  log(`    kept ${written.length - sidecars.length} GLB -> public/assets/models/kenney/${kit.out}/`);
  if (sidecars.length) log(`    + ${sidecars.length} referenced texture sidecar(s)`);
  if (missing.length) {
    // Not fatal: kit revisions rename meshes. The world only places what exists.
    log(`    note: ${missing.length} names in this kit's keep-list were not in the zip`);
    log(`          (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''})`);
  }
  return { kit, url, files: written, missing };
}

/** External image URIs declared in a .glb's JSON chunk (empty for embedded textures). */
function glbImageUris(glb) {
  if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) return [];
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength));
  return (json.images ?? [])
    .map((image) => image.uri)
    .filter((uri) => typeof uri === 'string' && !uri.startsWith('data:'));
}

async function installGlbSidecars(kit, entries, glbPaths) {
  const uris = new Set();
  for (const relative of glbPaths) {
    for (const uri of glbImageUris(await readFile(join(PUBLIC, relative)))) uris.add(uri);
  }

  const written = [];
  for (const uri of uris) {
    const relative = `models/kenney/${kit.out}/${uri}`;
    if (!FORCE && existsSync(join(PUBLIC, relative))) {
      written.push(relative);
      continue;
    }
    // The zip nests models under "Models/GLB format/", so the URI is a suffix.
    const suffix = `glb format/${uri.toLowerCase()}`;
    const entry = entries.find((candidate) => candidate.name.toLowerCase().endsWith(suffix));
    if (!entry) {
      log(`    warn: ${uri} referenced by a model but not present in the zip`);
      continue;
    }
    await writeAsset(relative, entry.read());
    written.push(relative);
  }
  return written;
}

// --- Poly Haven -------------------------------------------------------------

async function polyHavenFiles(slug) {
  const response = await fetch(`https://api.polyhaven.com/files/${slug}`);
  if (!response.ok) throw new Error(`Poly Haven files/${slug}: HTTP ${response.status}`);
  return response.json();
}

async function installPolyHavenTexture(texture, resolution) {
  log(`  ${texture.slug} (${texture.note})`);
  const files = await polyHavenFiles(texture.slug);
  const written = [];

  for (const map of PH_MAPS) {
    const entry = files[map.api]?.[resolution]?.jpg ?? files[map.api]?.[resolution]?.png;
    if (!entry?.url) {
      log(`    note: no ${map.api} map at ${resolution}, skipping`);
      continue;
    }
    const extension = entry.url.endsWith('.png') ? 'png' : 'jpg';
    const relative = `textures/polyhaven/${texture.out}/${map.file}.${extension}`;
    if (!FORCE && existsSync(join(PUBLIC, relative))) {
      written.push(relative);
      continue;
    }
    await writeAsset(relative, await fetchBuffer(entry.url, `${texture.out}/${map.file}`));
    written.push(relative);
  }

  log(`    ${written.length} maps -> public/assets/textures/polyhaven/${texture.out}/`);
  return { texture, files: written };
}

async function installPolyHavenHdri(hdri) {
  log(`  ${hdri.slug} (${hdri.res})`);
  const files = await polyHavenFiles(hdri.slug);
  const entry = files.hdri?.[hdri.res]?.hdr;
  if (!entry?.url) throw new Error(`No ${hdri.res} .hdr for ${hdri.slug}`);
  const relative = `hdri/${hdri.slug}_${hdri.res}.hdr`;
  if (!FORCE && existsSync(join(PUBLIC, relative))) {
    log(`    already installed`);
    return { hdri, files: [relative] };
  }
  await writeAsset(relative, await fetchBuffer(entry.url, relative));
  log(`    -> public/assets/${relative}`);
  return { hdri, files: [relative] };
}

// --- Inventory --------------------------------------------------------------

// Written next to the assets so runtime code and ASSETS.md agree on exactly
// which meshes exist, without the loader having to probe for 404s.
async function writeInventory(kitResults, textureResults, hdriResults) {
  const models = {};
  for (const result of kitResults) {
    const dir = join(PUBLIC, 'models', 'kenney', result.kit.out);
    if (!existsSync(dir)) continue;
    models[result.kit.out] = (await readdir(dir))
      .filter((name) => name.endsWith('.glb'))
      .sort();
  }

  const inventory = {
    generatedBy: 'scripts/fetch-assets.mjs',
    license: 'CC0-1.0 (Kenney.nl, PolyHaven.com)',
    models,
    textures: textureResults.map((result) => ({
      id: result.texture.out,
      source: `https://polyhaven.com/a/${result.texture.slug}`,
      files: result.files,
    })),
    hdris: hdriResults.map((result) => ({
      id: result.hdri.slug,
      source: `https://polyhaven.com/a/${result.hdri.slug}`,
      files: result.files,
    })),
  };

  const json = `${JSON.stringify(inventory, null, 2)}\n`;
  await writeAsset('inventory.json', Buffer.from(json, 'utf8'));
  const total = Object.values(models).reduce((sum, list) => sum + list.length, 0);
  log(`\nInventory: ${total} models, ${textureResults.length} texture sets, ${hdriResults.length} HDRI`);
  log(`  sha256 ${createHash('sha256').update(json).digest('hex').slice(0, 16)}`);
}

// --- Main -------------------------------------------------------------------

async function main() {
  log(`Installing CC0 world assets into public/assets/${FORCE ? ' (--force)' : ''}\n`);

  log('Kenney 3D kits (CC0):');
  const kitResults = [];
  for (const kit of KENNEY_KITS) kitResults.push(await installKenneyKit(kit));

  if (LIST_ONLY) return;

  log('\nPoly Haven textures (CC0, 1k):');
  const textureResults = [];
  for (const texture of PH_TEXTURES) textureResults.push(await installPolyHavenTexture(texture, '1k'));

  log('\nPoly Haven HDRI (CC0):');
  const hdriResults = [];
  for (const hdri of PH_HDRIS) hdriResults.push(await installPolyHavenHdri(hdri));

  await writeInventory(kitResults, textureResults, hdriResults);
  log('\nDone. Record any new source in ASSETS.md before committing.');
}

main().catch((error) => {
  console.error(`\nAsset fetch failed: ${error.message}`);
  process.exitCode = 1;
});
