import * as THREE from 'three';
import { applyCuteGrade } from './AssetLibrary';
import { type GrassField, type GrassUpdateContext, buildGrassField } from './GrassField';
import {
  WORLD,
  createGroundMaskTexture,
  createGroundVariationTexture,
  heightAt,
} from './worldMap';

const TEXTURE_ROOT = 'assets/textures/polyhaven';

/**
 * Poly Haven ground layers, in splat-mask channel order (R, G, B, A).
 *
 * `detail` is the second, much tighter sample of the *same* map used to break up
 * tiling (see `patchShader`). Only the two natural layers need it: they cover
 * open ground where a 13-unit repeat is visible from a hilltop, while asphalt
 * and concrete are only ever seen in narrow strips at a glancing angle.
 *
 * `tint` multiplies that layer's albedo before the shared cute grade runs. The
 * scans are photographically neutral, and neutral is the problem: a 50%-grey
 * concrete apron is the single largest contributor to the "North Korea" read
 * (ART_BIBLE 9, check 11 — no grey-family surface over 20% of frame). Each tint
 * is a near-1 multiplier, so the layer keeps its own value structure and only
 * gains a cast: warm slate on asphalt, warm sand on pavement.
 */
const LAYERS = [
  { id: 'grass', tiling: 1 / 13, roughness: 0.98, detail: 0.75, tint: [1.0, 1.05, 0.9] },
  { id: 'soil', tiling: 1 / 9, roughness: 0.95, detail: 0.6, tint: [1.08, 0.96, 0.84] },
  { id: 'asphalt', tiling: 1 / 15, roughness: 0.72, detail: 0.45, tint: [1.16, 1.07, 0.95] },
  { id: 'concrete', tiling: 1 / 11, roughness: 0.84, detail: 0.4, tint: [1.2, 1.11, 0.96] },
] as const;

/** Second sampling scale, as a multiple of each layer's own tiling. */
const DETAIL_SCALE = 5.7;

/** Cavity AO probe geometry — 8 compass directions at two radii. */
const CAVITY_DIRECTIONS = 8;
const CAVITY_RADII = [2.5, 7.0] as const;

function createPlaceholder(hex: number): THREE.DataTexture {
  const color = new THREE.Color(hex);
  const data = new Uint8Array([
    Math.round(color.r * 255),
    Math.round(color.g * 255),
    Math.round(color.b * 255),
    255,
  ]);
  const texture = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

/**
 * The open-world ground: one heightfield mesh whose surface material is a
 * four-way splat blend (meadow grass / farm soil / road asphalt / city concrete)
 * driven by the mask baked in `worldMap.ts`.
 *
 * Everything is sampled from world XZ rather than mesh UVs, so the ground keeps
 * a constant texel density no matter how the terrain is subdivided.
 *
 * ### Why this is not a photoscan
 *
 * The maps underneath are scanned ground, and left alone they render exactly
 * like scanned ground: one visible 13-unit tile repeated to the horizon, a wet
 * sheen on the grass, and a value range that bottoms out in near-black. The
 * shader below is ART_BIBLE 8.1 applied point by point --
 *
 * | tell                | fix here                                              |
 * |---------------------|-------------------------------------------------------|
 * | visible tiling      | two-scale sampling, second sample rotated 90 degrees   |
 * | flat macro coverage | variation map plus two shader-side noise bands         |
 * | no terrain shading  | per-vertex cavity AO baked from the height grid        |
 * | wet plastic grass   | specular flatten (shared grade)                        |
 * | mud-coloured greens | HSV hue/saturation grade (shared grade)                |
 * | crushed blacks      | value lift (shared grade)                              |
 * | mirror/chalk swings | roughness remapped into a narrow window (shared grade)  |
 *
 * Triplanar projection is deliberately skipped: `heightAt` never produces a
 * slope steeper than ~30 degrees, so the stretch it would fix does not exist and
 * it would triple the sample count for nothing.
 */
export type TerrainOptions = {
  /**
   * Set false to build the ground without its grass field — for the integrator,
   * if `World` would rather own the `GrassField` instance itself. Leaving it on
   * is the supported path: see `grass` below.
   */
  grass?: boolean;
  /** Grass instance-count multiplier. 1 desktop, ~0.45 mobile (WORLD_STANDARDS 6.2). */
  grassDensity?: number;
  /** Force the mobile grass ring set instead of sniffing the viewport. */
  mobile?: boolean;
};

export class Terrain {
  readonly mesh: THREE.Mesh;

  /**
   * The instanced grass, parented to the terrain mesh.
   *
   * Ground cover belongs to the ground: the field's only two questions are "how
   * high is it here" and "is this even grass", and this class is the authority on
   * both. Parenting it here also means the world gets grass the moment it gets
   * terrain, with no wiring in `World` — but it must then be *driven*, so call
   * `update()` once a frame (see the integration note in the ground report).
   *
   * Null only when `TerrainOptions.grass` is false.
   */
  readonly grass: GrassField | null;

  private readonly material: THREE.MeshStandardMaterial;
  private readonly maskTexture: THREE.DataTexture;
  private readonly variationTexture: THREE.DataTexture;
  private readonly placeholder: THREE.DataTexture;
  private readonly loadedTextures: THREE.Texture[] = [];
  private readonly uniforms: Record<string, THREE.IUniform> = {};

  /** The rendered surface, sampled on the mesh's own grid. See `sampleGroundHeight`. */
  private readonly gridCount = WORLD.segments + 1;
  private readonly gridStep = WORLD.size / WORLD.segments;
  private readonly heightGrid = new Float32Array((WORLD.segments + 1) ** 2);
  private readonly maskData: Uint8Array;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    loadingManager?: THREE.LoadingManager,
    options: TerrainOptions = {},
  ) {
    this.maskTexture = createGroundMaskTexture();
    this.variationTexture = createGroundVariationTexture();
    // The variation map is a linear MULTIPLIER, not a colour, so it must not
    // carry a colour space. That is now asserted where the texture is built
    // (`worldMap.createGroundVariationTexture`) rather than re-forced from out
    // here -- two files stating opposite things about one texture is how the
    // "North Korea" ground regressed the first time.
    this.placeholder = createPlaceholder(0xffffff);
    this.maskData = this.maskTexture.image.data as Uint8Array;

    this.uniforms.uMaskMap = { value: this.maskTexture };
    this.uniforms.uVariationMap = { value: this.variationTexture };
    this.uniforms.uWorldHalf = { value: WORLD.half };
    this.uniforms.uWorldSize = { value: WORLD.size };
    this.uniforms.uLayerRoughness = {
      value: new THREE.Vector4(...LAYERS.map((layer) => layer.roughness)),
    };
    this.uniforms.uLayerTiling = {
      value: new THREE.Vector4(...LAYERS.map((layer) => layer.tiling)),
    };
    this.uniforms.uLayerDetail = {
      value: new THREE.Vector4(...LAYERS.map((layer) => layer.detail)),
    };
    this.uniforms.uDetailScale = { value: DETAIL_SCALE };
    for (const layer of LAYERS) {
      this.uniforms[`u${layer.id}Map`] = { value: this.placeholder };
      this.uniforms[`u${layer.id}Arm`] = { value: this.placeholder };
      this.uniforms[`u${layer.id}Tint`] = { value: new THREE.Vector3(...layer.tint) };
    }

    this.material = new THREE.MeshStandardMaterial({
      // Tinted so the world still reads as a sunlit meadow during the one or two
      // frames before the ground textures resolve — the canvas is never blank.
      color: new THREE.Color(0x7d9a52),
      roughness: 1,
      metalness: 0,
      dithering: true,
    });
    this.material.name = 'terrain';
    this.material.onBeforeCompile = (shader) => this.patchShader(shader);
    // Ground has no silhouette, so no rim — a rim term on a heightfield paints a
    // bright halo along the whole horizon where the surface turns edge-on.
    applyCuteGrade(this.material, {
      rimStrength: 0,
      toonMix: 0.5,
      roughRange: [0.55, 0.75],
      key: 'cuteGrade|terrain',
    });

    this.mesh = new THREE.Mesh(this.createGeometry(), this.material);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.name = 'terrain';
    // The heightfield spans the whole world and is always in view.
    this.mesh.frustumCulled = false;

    this.loadTextures(loadingManager);

    // Built last: the field samples `grassWeightAt` and `sampleGroundHeight`, so
    // the mask and the height grid both have to exist first.
    this.grass =
      options.grass === false
        ? null
        : buildGrassField(this, { density: options.grassDensity, mobile: options.mobile });
    if (this.grass) this.mesh.add(this.grass.group);
  }

  /**
   * Advances the ground's animated layer. Call once a frame.
   *
   * Pass the *animation* clock, not the wall clock — the one `Game` already
   * zeroes under reduced motion — so `--freeze` captures stay bit-stable.
   */
  update(focus: THREE.Vector3, context?: GrassUpdateContext): void {
    this.grass?.update(focus, context);
  }

  /** Ground height under a world position — the authoritative sampler. */
  heightAt(x: number, z: number): number {
    return heightAt(x, z);
  }

  /**
   * Height of the *rendered* surface, bilinear on the mesh's own 4-unit grid.
   *
   * Scatter uses the analytic `heightAt`, which is right for props big enough to
   * hide the couple of centimetres the tessellation loses. Grass blades are 0.18
   * tall — that same error is a visible gap under a whole field of them, so the
   * grass reads the grid the triangles were actually built from. It is also two
   * array reads instead of five fbm octaves, which matters when it runs per
   * blade rather than per prop.
   */
  sampleGroundHeight(x: number, z: number): number {
    const n = this.gridCount;
    const fx = THREE.MathUtils.clamp((x + WORLD.half) / this.gridStep, 0, n - 1.0001);
    const fz = THREE.MathUtils.clamp((z + WORLD.half) / this.gridStep, 0, n - 1.0001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const grid = this.heightGrid;
    const row0 = iz * n + ix;
    const row1 = row0 + n;
    const top = grid[row0] * (1 - tx) + grid[row0 + 1] * tx;
    const bottom = grid[row1] * (1 - tx) + grid[row1 + 1] * tx;
    return top * (1 - tz) + bottom * tz;
  }

  /**
   * Grass channel of the baked splat mask, 0..1 at 1 texel per world unit.
   * This is the authority on where the grass field may grow: it already excludes
   * road asphalt, city pavement and ploughed soil.
   */
  grassWeightAt(x: number, z: number): number {
    const resolution = WORLD.maskResolution;
    const column = THREE.MathUtils.clamp(
      Math.floor(((x + WORLD.half) / WORLD.size) * resolution),
      0,
      resolution - 1,
    );
    const row = THREE.MathUtils.clamp(
      Math.floor(((z + WORLD.half) / WORLD.size) * resolution),
      0,
      resolution - 1,
    );
    return this.maskData[(row * resolution + column) * 4] / 255;
  }

  /** Macro colour drift, shared with the grass so both layers dry out together. */
  get variationMap(): THREE.DataTexture {
    return this.variationTexture;
  }

  dispose(): void {
    this.grass?.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.maskTexture.dispose();
    this.variationTexture.dispose();
    this.placeholder.dispose();
    for (const texture of this.loadedTextures) texture.dispose();
  }

  private createGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.PlaneGeometry(
      WORLD.size,
      WORLD.size,
      WORLD.segments,
      WORLD.segments,
    );
    // Bake the rotation in so vertex positions are already world-space XZ; the
    // shader can then key everything off position instead of mesh UVs.
    geometry.rotateX(-Math.PI / 2);

    const position = geometry.attributes.position as THREE.BufferAttribute;
    const n = this.gridCount;
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const z = position.getZ(i);
      const y = heightAt(x, z);
      position.setY(i, y);
      // Indexed by grid cell rather than by vertex order, so the AO pass below
      // and `sampleGroundHeight` do not depend on how PlaneGeometry lays out.
      const ix = Math.round((x + WORLD.half) / this.gridStep);
      const iz = Math.round((z + WORLD.half) / this.gridStep);
      this.heightGrid[iz * n + ix] = y;
    }
    position.needsUpdate = true;

    const cavityGrid = this.computeCavity();
    const cavity = new Float32Array(position.count);
    for (let i = 0; i < position.count; i += 1) {
      const ix = Math.round((position.getX(i) + WORLD.half) / this.gridStep);
      const iz = Math.round((position.getZ(i) + WORLD.half) / this.gridStep);
      cavity[i] = cavityGrid[iz * n + ix];
    }
    geometry.setAttribute('aCavity', new THREE.BufferAttribute(cavity, 1));

    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }

  /**
   * Per-vertex cavity AO, baked from the height grid.
   *
   * Eight compass directions at two radii: the short probe finds the creases a
   * normal map would have carried, the long one shades whole valley floors. This
   * is what stops the hills reading as a flat texture stretched over a bump —
   * IBL alone gives a heightfield almost no self-shading at midday.
   */
  private computeCavity(): Float32Array {
    const n = this.gridCount;
    const out = new Float32Array(n * n);
    const grid = this.heightGrid;

    // Precomputed so the inner loop is array reads and a divide.
    const offsets: { dx: number; dz: number; radius: number }[] = [];
    for (let d = 0; d < CAVITY_DIRECTIONS; d += 1) {
      const angle = (d / CAVITY_DIRECTIONS) * Math.PI * 2;
      for (const radius of CAVITY_RADII) {
        offsets.push({ dx: Math.cos(angle) * radius, dz: Math.sin(angle) * radius, radius });
      }
    }
    const inverseSamples = 1 / offsets.length;

    for (let iz = 0; iz < n; iz += 1) {
      const z = -WORLD.half + iz * this.gridStep;
      for (let ix = 0; ix < n; ix += 1) {
        const x = -WORLD.half + ix * this.gridStep;
        const height = grid[iz * n + ix];
        let occlusion = 0;
        for (const offset of offsets) {
          const rise = (this.sampleGroundHeight(x + offset.dx, z + offset.dz) - height) / offset.radius;
          if (rise > 0) occlusion += rise > 1 ? 1 : rise;
        }
        // 1.9 is a gain, not a physical term: it takes the gentle rolling relief
        // this world actually has and makes it legible at a glance.
        const ao = 1 - occlusion * inverseSamples * 1.9;
        out[iz * n + ix] = ao < 0.45 ? 0.45 : ao > 1 ? 1 : ao;
      }
    }
    return out;
  }

  private loadTextures(loadingManager?: THREE.LoadingManager): void {
    const loader = new THREE.TextureLoader(loadingManager);
    const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    // The placeholder tint multiplies the albedo, so it has to be dropped the
    // moment the real maps land — otherwise asphalt and soil render meadow-green.
    let pending = LAYERS.length * 2;
    const onLayerLoaded = () => {
      pending -= 1;
      if (pending === 0) this.material.color.setHex(0xffffff);
    };

    for (const layer of LAYERS) {
      const albedo = loader.load(`${TEXTURE_ROOT}/${layer.id}/diffuse.jpg`, onLayerLoaded, undefined, onLayerLoaded);
      albedo.colorSpace = THREE.SRGBColorSpace;
      const arm = loader.load(`${TEXTURE_ROOT}/${layer.id}/arm.jpg`, onLayerLoaded, undefined, onLayerLoaded);

      for (const texture of [albedo, arm]) {
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = anisotropy;
        this.loadedTextures.push(texture);
      }

      this.uniforms[`u${layer.id}Map`].value = albedo;
      this.uniforms[`u${layer.id}Arm`].value = arm;
    }
  }

  private patchShader(shader: THREE.WebGLProgramParametersWithUniforms): void {
    Object.assign(shader.uniforms, this.uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aCavity;
        // World position (xyz) and baked cavity AO (w) travel as ONE vec4 so
        // they occupy a single interpolator instead of two.
        varying vec4 vGroundData;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vGroundData = vec4( ( modelMatrix * vec4( transformed, 1.0 ) ).xyz, aCavity );`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        // Packed in the vertex stage: xyz = world position, w = cavity AO.
        // See the vertex-side comment before splitting these apart.
        varying vec4 vGroundData;
        uniform sampler2D uMaskMap;
        uniform sampler2D uVariationMap;
        uniform sampler2D ugrassMap;
        uniform sampler2D usoilMap;
        uniform sampler2D uasphaltMap;
        uniform sampler2D uconcreteMap;
        uniform sampler2D ugrassArm;
        uniform sampler2D usoilArm;
        uniform sampler2D uasphaltArm;
        uniform sampler2D uconcreteArm;
        uniform vec3 ugrassTint;
        uniform vec3 usoilTint;
        uniform vec3 uasphaltTint;
        uniform vec3 uconcreteTint;
        uniform float uWorldHalf;
        uniform float uWorldSize;
        uniform float uDetailScale;
        uniform vec4 uLayerRoughness;
        uniform vec4 uLayerTiling;
        uniform vec4 uLayerDetail;

        // Set in <map_fragment>, consumed by the roughness and AO chunks below.
        float gGroundRoughness = 1.0;
        float gGroundAo = 1.0;

        /**
         * Two-scale de-tiling. The second sample is the same map at ~5.7x the
         * frequency with its axes swapped (a 90 degree rotation), so the two
         * repeat lattices never line up. Only the detail sample's *deviation
         * from its own mean* is applied, and both samples are the same image, so
         * the mean of that deviation is zero: the layer keeps its average colour
         * exactly and only gains break-up.
         */
        vec3 groundTwoScale( sampler2D map, vec2 wxz, float tiling, float strength ) {
          vec3 macroSample = texture2D( map, wxz * tiling ).rgb;
          if ( strength <= 0.0 ) return macroSample;
          vec3 detailSample = texture2D( map, wxz.yx * ( tiling * uDetailScale ) ).rgb;
          const vec3 luma = vec3( 0.2126, 0.7152, 0.0722 );
          float macroLuma = dot( macroSample, luma );
          float detailLuma = dot( detailSample, luma );
          float ratio = 1.0 + ( detailLuma - macroLuma ) * strength / max( macroLuma, 0.02 );
          return macroSample * clamp( ratio, 0.55, 1.7 );
        }

        float groundHash( vec2 p ) {
          return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
        }

        float groundNoise( vec2 p ) {
          vec2 i = floor( p );
          vec2 f = fract( p );
          vec2 u = f * f * ( 3.0 - 2.0 * f );
          return mix(
            mix( groundHash( i ), groundHash( i + vec2( 1.0, 0.0 ) ), u.x ),
            mix( groundHash( i + vec2( 0.0, 1.0 ) ), groundHash( i + vec2( 1.0, 1.0 ) ), u.x ),
            u.y );
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `
        vec2 groundWxz = vGroundData.xz;
        float groundCavity = vGroundData.w;
        vec2 groundUv = ( groundWxz + uWorldHalf ) / uWorldSize;
        vec4 groundWeights = texture2D( uMaskMap, groundUv );
        // Renormalise: mipmapping and linear filtering both drift the sum off 1.
        groundWeights /= max( dot( groundWeights, vec4( 1.0 ) ), 1e-4 );

        vec3 groundAlbedo =
            groundTwoScale( ugrassMap, groundWxz, uLayerTiling.x, uLayerDetail.x ) * groundWeights.r
          + groundTwoScale( usoilMap, groundWxz, uLayerTiling.y, uLayerDetail.y ) * groundWeights.g
          + groundTwoScale( uasphaltMap, groundWxz, uLayerTiling.z, uLayerDetail.z ) * groundWeights.b
          + groundTwoScale( uconcreteMap, groundWxz, uLayerTiling.w, uLayerDetail.w ) * groundWeights.a;

        vec4 groundArm =
            texture2D( ugrassArm, groundWxz * uLayerTiling.x ) * groundWeights.r
          + texture2D( usoilArm, groundWxz * uLayerTiling.y ) * groundWeights.g
          + texture2D( uasphaltArm, groundWxz * uLayerTiling.z ) * groundWeights.b
          + texture2D( uconcreteArm, groundWxz * uLayerTiling.w ) * groundWeights.a;

        // Per-layer cast, blended by the same weights, so nothing on this map is
        // photographically neutral. Weights sum to 1, so this is a true blend.
        groundAlbedo *=
            ugrassTint * groundWeights.r
          + usoilTint * groundWeights.g
          + uasphaltTint * groundWeights.b
          + uconcreteTint * groundWeights.a;

        // Macro tint (stored around 0.5) only colours the natural layers, so
        // roads and pavement keep their own warm-slate cast instead.
        vec3 groundTint = texture2D( uVariationMap, groundUv ).rgb * 2.0;
        float naturalWeight = groundWeights.r + groundWeights.g * 0.4;
        groundAlbedo *= mix( vec3( 1.0 ), groundTint, naturalWeight );

        // Two further variation bands. The baked map runs at ~0.008 world
        // frequency, which is a half-kilometre gradient; these are the 30-unit
        // and 120-unit patches the eye actually reads as "different ground".
        float groundBand = groundNoise( groundWxz * 0.031 ) * 0.55
                         + groundNoise( groundWxz * 0.0083 ) * 0.45;
        groundAlbedo *= mix( 1.0, mix( 0.78, 1.24, groundBand ), naturalWeight );

        // Paved ground gets its own, tighter band. Without it the city apron is
        // one flat value over hundreds of square metres, which is exactly what
        // reads as a parade ground however warm the tint is. Half the amplitude
        // of the natural band: concrete varies, but it does not blotch.
        float pavedWeight = groundWeights.b + groundWeights.a;
        float pavedBand = groundNoise( groundWxz * 0.084 + 31.7 ) * 0.5
                        + groundNoise( groundWxz * 0.021 - 12.3 ) * 0.5;
        groundAlbedo *= mix( 1.0, mix( 0.87, 1.13, pavedBand ), pavedWeight );

        // Baked cavity AO: darkens creases and valley floors in albedo as well
        // as in light, which is what reads as terrain rather than as wallpaper.
        groundAlbedo *= mix( 0.82, 1.0, groundCavity );

        gGroundRoughness = dot( uLayerRoughness, groundWeights ) * groundArm.g;
        gGroundAo = groundArm.r * mix( 0.68, 1.0, groundCavity );

        diffuseColor.rgb *= groundAlbedo;
        `,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = clamp( roughness * gGroundRoughness, 0.04, 1.0 );',
      )
      .replace(
        '#include <aomap_fragment>',
        `reflectedLight.indirectDiffuse *= mix( 1.0, gGroundAo, 0.85 );`,
      );
  }
}
