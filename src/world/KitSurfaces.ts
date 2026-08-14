import * as THREE from 'three';

/**
 * Roof and wall materials for the Kenney city kits (ART_BIBLE §7.3, §7.4).
 *
 * ### The problem
 *
 * The kits are one atlas per kit — a 16×4 grid of flat vertical-gradient
 * swatches — and every building indexes the same grid. That is what makes the
 * whole district cost two draw calls, and it is also why the district reads as
 * a colour scheme rather than a place: every roof in town is the same swatch,
 * every wall is one of four, and no surface has any *material*. §7.3 asks for
 * the opposite of that — "roof colour is **the identity carrier**; roof colour
 * changes per building, wall colour changes per block" — plus roofs that are
 * shingle, tile, slate or seamed metal rather than a coloured plane.
 *
 * Repainting the atlas would not work: the swatches are shared, so moving the
 * wall swatch moves every wall in the kit together, and there is no second
 * swatch to move a *neighbour* to. Splitting materials per building would work
 * and would cost 60 draw calls.
 *
 * ### The approach
 *
 * Recolour in the shader, keyed by a **per-vertex trait** the batch writes, and
 * classify each surface as roof / wall / neither **at bake time from the model's
 * own geometry**, so no per-model authoring table is needed and nothing has to
 * be re-tagged when a kit is swapped.
 *
 * Classification (`classifyKitSurfaces`) is the load-bearing trick. For one
 * model, accumulate triangle area per atlas cell in two buckets — up-facing and
 * vertical — and take the area-dominant cell of each. On a kit whose buildings
 * are flat-shaded swatch boxes, the dominant up-facing cell *is* the roof field
 * and the dominant vertical cell *is* the wall field, while windows, doors,
 * frames, signs and trim sit on other cells and are therefore left alone. That
 * matters more than it sounds: the kit paints its windows and doors into the
 * atlas, so any classifier that recoloured by "is this fragment vertical" would
 * paint brick courses across the glazing.
 *
 * Roles are then assigned per vertex from the vertex's own cell **and** its
 * normal, which also covers the degenerate case where a monochrome building
 * uses one swatch for both roof and wall: the cells tie, and the normal breaks
 * the tie.
 *
 * ### Cost
 *
 * One `vec2` attribute on the city batches, one extra program (the kits already
 * shared one material each), zero extra draw calls, zero extra textures.
 */

// --- The palette -------------------------------------------------------------

/**
 * ART_BIBLE §6's built-world and character rows, verbatim, as one 16-entry table
 * the shader indexes into.
 *
 * One table rather than two so the uniform is one array and a colour keeps the
 * same index whether a roof or a wall is wearing it. `ROOF_TINTS` and
 * `WALL_TINTS` below are the §7.4 role lists — which of these a roof may use,
 * and which a wall may use — and they deliberately overlap only where the bible
 * allows the same colour in both places.
 */
export const KIT_PALETTE: readonly number[] = [
  0xfff8f0, // 0  Cloud Cream
  0xede0c6, // 1  Warm Sand
  0xb9c4a8, // 2  Sage Stone
  0xc89878, // 3  Biscuit Tan
  0xf7b2c1, // 4  Warm Blush
  0xf2b77e, // 5  Honey Blush
  0xa6e3cb, // 6  Mint
  0xffd866, // 7  Butter Yellow
  0xffbfa0, // 8  Sherbet Peach
  0xf1738c, // 9  Strawberry
  0x4f9e44, // 10 Deep Leaf
  0xa87a5c, // 11 Toffee Shade
  0xc6b6f0, // 12 Lilac
  0x8fcbf0, // 13 Sky Blue
  0x8a6b4f, // 14 Cocoa Soil
  0xc9d96a, // 15 Meadow Gold
];

/**
 * Roof colours, §7.3: the identity carrier, so this list is the saturated one.
 * Warm Sand is explicitly banned from roofs by §6.4 and is not here.
 */
export const ROOF_TINTS: readonly number[] = [8, 9, 6, 10, 11, 12, 7, 13];

/**
 * Wall colours, §7.4's three bands in order — two neutral bases, two mid-tones,
 * then the heroes. A block draws from all three, which is what stops a street
 * being either drab or clown vomit.
 */
export const WALL_TINTS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7];

/** Roof constructions. Index into the `kitRoof` switch in the shader. */
export const ROOF_SHINGLE = 0;
export const ROOF_PANTILE = 1;
export const ROOF_SLATE = 2;
export const ROOF_SEAM = 3;

/** Wall constructions. Index into the `kitWall` switch in the shader. */
export const WALL_STUCCO = 0;
export const WALL_BRICK = 1;
export const WALL_TIMBER = 2;
export const WALL_ASHLAR = 3;

/** Vertex role: what this surface is, decided at bake time. */
export const ROLE_NONE = 0;
export const ROLE_WALL = 1;
export const ROLE_ROOF = 2;

/**
 * Pack a construction and a tint into the single float the attribute carries.
 *
 * 32 is the stride rather than 16 so the tint index keeps its own decade and a
 * mis-packed code is obvious by inspection rather than aliasing onto a valid
 * one. Both halves are small integers, so the float is exact.
 */
export function kitCode(construction: number, tint: number): number {
  return construction * 32 + tint;
}

/** The palette as linear-space colours, for the shader uniform. */
export function kitPaletteUniform(): THREE.Color[] {
  return KIT_PALETTE.map((hex) => new THREE.Color(hex));
}

// --- Bake-time classification -------------------------------------------------

const ATLAS_COLS = 16;
const ATLAS_ROWS = 4;
const CELLS = ATLAS_COLS * ATLAS_ROWS;

/**
 * Which atlas swatch a UV lands in.
 *
 * Only used as a bucket id, so which corner `v` counts from does not matter —
 * it only has to be stable across the vertices of one triangle.
 */
function atlasCell(u: number, v: number): number {
  const col = Math.min(ATLAS_COLS - 1, Math.max(0, Math.floor(u * ATLAS_COLS)));
  const row = Math.min(ATLAS_ROWS - 1, Math.max(0, Math.floor(v * ATLAS_ROWS)));
  return row * ATLAS_COLS + col;
}

/** Up-facing enough to be roof; below this a surface is a wall or nothing. */
const ROOF_NORMAL = 0.5;
/** Vertical enough to be wall. Between the two a surface is trim, and untouched. */
const WALL_NORMAL = 0.35;

/**
 * Per-vertex `ROLE_*` for one baked model.
 *
 * Two passes. The first accumulates triangle area per atlas cell, split by
 * facing, and takes the dominant cell of each bucket — the model's roof swatch
 * and wall swatch. The second labels vertices that agree with *both* the cell
 * and the facing.
 *
 * Triangles whose three vertices disagree on the cell are skipped in pass one
 * (a swatch boundary tells us nothing about which swatch owns the surface) but
 * their vertices still get labelled in pass two, so no geometry is orphaned.
 *
 * Area-weighted, not count-weighted: the kits tessellate detail far more finely
 * than the fields, so a building with twelve small window quads and two big wall
 * quads would otherwise elect the window swatch as its wall.
 */
export function classifyKitSurfaces(
  position: Float32Array,
  normal: Float32Array,
  uv: Float32Array,
  index: Uint32Array,
): Uint8Array {
  const upArea = new Float64Array(CELLS);
  const sideArea = new Float64Array(CELLS);

  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = index[t];
    const b = index[t + 1];
    const c = index[t + 2];

    const cell = atlasCell(uv[a * 2], uv[a * 2 + 1]);
    if (cell !== atlasCell(uv[b * 2], uv[b * 2 + 1])) continue;
    if (cell !== atlasCell(uv[c * 2], uv[c * 2 + 1])) continue;

    const ax = position[a * 3];
    const ay = position[a * 3 + 1];
    const az = position[a * 3 + 2];
    const ux = position[b * 3] - ax;
    const uy = position[b * 3 + 1] - ay;
    const uz = position[b * 3 + 2] - az;
    const vx = position[c * 3] - ax;
    const vy = position[c * 3 + 1] - ay;
    const vz = position[c * 3 + 2] - az;

    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const twiceArea = Math.hypot(nx, ny, nz);
    if (twiceArea < 1e-9) continue;

    const facing = ny / twiceArea;
    if (facing > ROOF_NORMAL) upArea[cell] += twiceArea * 0.5;
    else if (Math.abs(facing) < WALL_NORMAL) sideArea[cell] += twiceArea * 0.5;
  }

  /**
   * The cells that own a bucket: the biggest, plus any other clearing `share`
   * of the bucket's total area.
   *
   * `limit` is why this is not just an argmax. The commercial kit bands its
   * elevations — a shop is a plinth swatch under a fascia swatch — so a single
   * dominant cell left most of a shop's wall on the atlas colour while the
   * suburban houses, which are one flat swatch each, came out fully repainted.
   * Two cells covers the banding; the 0.20 floor is what keeps windows out,
   * since no window swatch on either kit reaches a fifth of a building's whole
   * vertical area.
   */
  const dominant = (areas: Float64Array, limit: number, share: number): Set<number> => {
    let total = 0;
    for (let cell = 0; cell < CELLS; cell += 1) total += areas[cell];
    const ranked = [...areas.keys()]
      .filter((cell) => areas[cell] > 0)
      .sort((a, b) => areas[b] - areas[a]);

    const chosen = new Set<number>();
    for (const cell of ranked) {
      if (chosen.size >= limit) break;
      if (chosen.size > 0 && areas[cell] < total * share) break;
      chosen.add(cell);
    }
    return chosen;
  };

  // Roofs stay single-cell: a kit roof is one swatch, and a second cell there
  // would be the fascia board directly under it.
  const roofCells = dominant(upArea, 1, 1);
  const wallCells = dominant(sideArea, 2, 0.2);

  const count = position.length / 3;
  const roles = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    const cell = atlasCell(uv[i * 2], uv[i * 2 + 1]);
    const facing = normal[i * 3 + 1];
    if (roofCells.has(cell) && facing > ROOF_NORMAL) roles[i] = ROLE_ROOF;
    else if (wallCells.has(cell) && Math.abs(facing) < WALL_NORMAL) roles[i] = ROLE_WALL;
  }
  return roles;
}

// --- The shader ---------------------------------------------------------------

const KIT_PARS_VERTEX = /* glsl */ `
attribute vec2 kitTrait;
varying vec2 vKitTrait;
varying vec3 vKitPos;
varying vec3 vKitNormal;
`;

const KIT_MAIN_VERTEX = /* glsl */ `
vKitTrait = kitTrait;
vKitPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vKitNormal = normalize( mat3( modelMatrix ) * objectNormal );
`;

/**
 * All patterns are **world-space**, not UV-space, for one reason: the kit's UVs
 * point at a 32-pixel swatch, so there is no surface parameterisation to tile
 * against. World space also means a course of bricks lines up across two
 * adjacent buildings' walls the way masonry on a real terrace does, and a
 * shingle stays the same size whichever model is wearing it.
 *
 * Every function returns a multiplier on the tint, never a colour, so a material
 * can never fight the §7.4 colour scheme — it only shades it.
 *
 * ### Why there is a fade, and why the contrast is as high as it is
 *
 * The first pass kept every multiplier inside [0.85, 1.06] on the theory that a
 * storybook town wants its materials whispered. Measured on the live page at the
 * `district:facades` vantage that produced a **flat brown pyramid**: at 20 units
 * a 0.52 course is around a pixel, so the courses averaged out and the roof
 * rendered exactly as it had before the whole system existed.
 *
 * The fix is not "turn it up" on its own — that trades an invisible roof for a
 * shimmering one, because there is no mip chain behind a procedural pattern.
 * `kitFade` measures the pattern's own screen-space period with `fwidth` and
 * dissolves it back to flat colour as it approaches a pixel. That buys the
 * contrast to be legible up close (roughly [0.72, 1.08]) *and* a clean, stable
 * far field, which is the pair the first pass could not have.
 */
const KIT_PARS_FRAGMENT = /* glsl */ `
uniform vec3 uKitPalette[ 16 ];
varying vec2 vKitTrait;
varying vec3 vKitPos;
varying vec3 vKitNormal;

// 1.0 away from a seam, 0.0 on it. \`x\` is already in units of the period.
float kitSeam( float x, float halfWidth ) {
  float f = fract( x );
  return smoothstep( 0.0, halfWidth, min( f, 1.0 - f ) );
}

float kitHash( float a, float b ) {
  return fract( sin( a * 12.9898 + b * 78.233 ) * 43758.5453 );
}

// Which way is "along the wall": the horizontal axis this face does NOT face.
float kitAcross( vec3 p, vec3 n ) {
  return abs( n.x ) > abs( n.z ) ? p.z : p.x;
}

// How much of the pattern survives at this screen-space scale. \`w\` is the
// pattern coordinate's own fwidth, in periods per pixel: at 1.0 a whole course
// falls inside one fragment, so anything drawn is aliasing rather than detail.
float kitFade( float w ) {
  return 1.0 - smoothstep( 0.22, 0.70, w );
}

float kitRoof( float mode, vec3 p, vec3 n ) {
  float up = clamp( n.y, 0.0, 1.0 );

  // A flat deck has no courses to run down, so the parapet kits get the panel
  // grid of the membrane roof they actually are rather than fake shingles laid
  // on a horizontal plane.
  if ( up > 0.94 ) {
    float gx = p.x / 1.2;
    float gz = p.z / 1.2;
    float grid = min( kitSeam( gx, 0.08 ), kitSeam( gz, 0.08 ) );
    float fade = kitFade( max( fwidth( gx ), fwidth( gz ) ) );
    return mix( 1.0, mix( 0.84, 1.01, grid ), fade );
  }

  // Course spacing is measured ALONG the slope — divide the height by the sine
  // of the pitch — so a 40-degree roof and a 25-degree roof get the same size
  // shingle rather than the same vertical projection of one.
  float slope = max( sqrt( max( 1.0 - up * up, 0.0 ) ), 0.30 );
  float run = p.y / slope / 0.58;
  float row = floor( run );
  float inRow = fract( run );

  float width = mode > 2.5 ? 0.38 : 0.68;
  // Alternate courses step half a unit, the way a real bond does.
  float across = kitAcross( p, n ) / width + mod( row, 2.0 ) * 0.5;
  float inCol = fract( across );
  float fade = kitFade( max( fwidth( run ), fwidth( across ) ) );

  float shade;
  if ( mode < 0.5 ) {
    // Scalloped shingle: rounded butts, dark in the lap where the course above
    // sits over this one.
    float scallop = 0.5 - 0.5 * cos( inCol * 6.2831853 );
    float lap = smoothstep( 0.0, 0.30, inRow ) * ( 0.55 + 0.45 * scallop );
    shade = mix( 0.70, 1.08, lap );
  } else if ( mode < 1.5 ) {
    // Pantile: barrel ribs running down the slope, so light reads as stripes.
    float barrel = 0.5 + 0.5 * cos( inCol * 6.2831853 );
    shade = mix( 0.72, 1.10, barrel ) * mix( 0.86, 1.0, smoothstep( 0.0, 0.16, inRow ) );
  } else if ( mode < 2.5 ) {
    // Slate: crisp staggered rectangles, one value step per tile.
    float jitter = kitHash( row, floor( across ) );
    shade = mix( 0.86, 1.06, jitter )
      * mix( 0.72, 1.0, smoothstep( 0.0, 0.10, inRow ) )
      * mix( 0.82, 1.0, kitSeam( across, 0.07 ) );
  } else {
    // Standing seam: ribs down the slope and nothing across. The only roof here
    // with no courses at all, which is what makes it read as metal.
    shade = mix( 0.76, 1.09, kitSeam( across, 0.12 ) );
  }
  return mix( 1.0, shade, fade );
}

float kitWall( float mode, vec3 p, vec3 n ) {
  float h = kitAcross( p, n );

  if ( mode < 0.5 ) {
    // Stucco: value grain, no seams. Deliberately the quietest option — it is
    // what a wall wears when the block's identity is carried by its colour.
    float gy = p.y * 9.0;
    float gh = h * 9.0;
    float grain = kitHash( floor( gy ), floor( gh ) );
    float fade = kitFade( max( fwidth( gy ), fwidth( gh ) ) );
    return mix( 1.0, mix( 0.94, 1.03, grain ), fade );
  }
  if ( mode < 1.5 ) {
    // Brick: 0.30 courses on a half bond. The mortar is LIGHTER than the brick,
    // which is what keeps a wall from reading as a grid of black lines.
    float run = p.y / 0.30;
    float row = floor( run );
    float across = h / 0.60 + mod( row, 2.0 ) * 0.5;
    float mortar = min( kitSeam( run, 0.15 ), kitSeam( across, 0.10 ) );
    float jitter = kitHash( row, floor( across ) );
    float fade = kitFade( max( fwidth( run ), fwidth( across ) ) );
    return mix( 1.0, mix( 1.10, mix( 0.84, 1.0, jitter ), mortar ), fade );
  }
  if ( mode < 2.5 ) {
    // Board and batten: 0.36 boards with a proud batten every third seam.
    float run = h / 0.36;
    float board = kitSeam( run, 0.10 );
    float batten = 1.0 - kitSeam( h / 1.08, 0.05 );
    float jitter = kitHash( floor( run ), 3.0 );
    float fade = kitFade( fwidth( run ) );
    return mix( 1.0, mix( 0.78, 1.0, board ) * mix( 0.95, 1.05, jitter ) * mix( 1.0, 1.09, batten ), fade );
  }
  // Ashlar: 1.20 x 0.60 blocks, staggered, light joint. The civic material.
  float run = p.y / 0.60;
  float row = floor( run );
  float across = h / 1.2 + mod( row, 2.0 ) * 0.5;
  float joint = min( kitSeam( run, 0.10 ), kitSeam( across, 0.07 ) );
  float jitter = kitHash( row * 1.7, floor( across ) * 2.3 );
  float fade = kitFade( max( fwidth( run ), fwidth( across ) ) );
  return mix( 1.0, mix( 1.09, mix( 0.86, 1.04, jitter ), joint ), fade );
}
`;

/**
 * Runs at `<map_fragment>` — after the atlas has been sampled, before the cute
 * grade's albedo hook at `<color_fragment>` — so a recoloured roof goes through
 * exactly the same grade as every other surface in the world instead of being a
 * second, differently-lit look.
 */
const KIT_MAIN_FRAGMENT = /* glsl */ `
if ( vKitTrait.x > 0.5 ) {
  float construction = floor( vKitTrait.y / 32.0 );
  int tint = int( vKitTrait.y - construction * 32.0 );
  vec3 n = normalize( vKitNormal );
  float shade = vKitTrait.x > 1.5
    ? kitRoof( construction, vKitPos, n )
    : kitWall( construction, vKitPos, n );
  diffuseColor.rgb = uKitPalette[ tint ] * shade;
}
`;

/**
 * Installs roof and wall materials on a kit material, composing with the cute
 * grade already on it.
 *
 * The caller MUST have given the material the `cuteGrade|kit` program key: this
 * patch adds an attribute and three varyings, so a material wearing it cannot
 * share a compiled program with one that is not.
 */
export function applyKitSurfaces(material: THREE.MeshStandardMaterial): void {
  const palette = kitPaletteUniform();
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uKitPalette = { value: palette };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${KIT_PARS_VERTEX}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${KIT_MAIN_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${KIT_PARS_FRAGMENT}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${KIT_MAIN_FRAGMENT}`);
  };
  material.needsUpdate = true;
}
