import * as THREE from 'three';

/**
 * Sky ramp — ART_BIBLE §6.3, authored in **display sRGB**.
 *
 * These four hexes are the contract: the dome shader decodes them to linear,
 * skips tone mapping entirely and re-encodes through `<colorspace_fragment>`,
 * so the pixel that lands on screen at the zenith *is* `#56a8e6`. That is what
 * makes the ΔE-5 gate in the bible checkable instead of aspirational.
 */
const ZENITH_HEX = 0x56a8e6;
const MID_HEX = 0x8fcbf0;
const HORIZON_HEX = 0xd8ecf8;
/** Below the horizon line: warm ground haze, so the IBL bounce is warm, not blue. */
const GROUND_HAZE_HEX = 0xc6ccae;

/** Cloud Cream / Shadow Violet (§6.2, §6.3). Pure white and pure black are banned. */
const CLOUD_TOP_HEX = 0xfff8f0;
const CLOUD_BELLY_HEX = 0xafc2e0;

/** Warm key, unchanged from the previous grade — ART_BIBLE §5.2. */
const SUN_HEX = 0xfff3d6;

/**
 * Fog Blue (§6.3 swatch 11). Fog is the pre-load background *and* `scene.fog`.
 *
 * r184 runs `fog_fragment` **after** `tonemapping_fragment` and
 * `colorspace_fragment`, so this value is consumed as display sRGB and must be
 * picked against the on-screen horizon pixel, not the linear sky value.
 * The old `0xbcd0e4` was a desaturated grey-blue and is banned by ART_BIBLE §5.4.
 */
export const HORIZON_COLOR = 0xa8d8f0;

/** Direction the sun *comes from*. asin(0.6816) = 42.98° — the "perfect afternoon". */
const SUN_DIRECTION = new THREE.Vector3(0.48, 0.68, 0.55).normalize();
const SUN_DISTANCE = 150;

/** Half-extent of the sun's shadow frustum, which travels with the player. */
const SHADOW_RADIUS = 44;

/**
 * Ramp stop elevations, as sin(elevation).
 *
 * **These are set by the camera, not by taste.** The chase rig is
 * `PerspectiveCamera(fov 52)` at offset `(0, 8.5, 17)`, so it looks ~27° *down*
 * and the sky occupies only the top ~4–7° of the frame. The bible's ramp (§6.3)
 * puts Sky Blue at 35° and Horizon Haze "at and below the horizon line", which
 * on this camera means the player never sees anything but `#D8ECF8` — a
 * near-white band. That is exactly the "sky isn't blue" complaint.
 *
 * So the three authored swatches are kept **exactly** and only their screen
 * mapping moves: Sky Blue becomes the horizon-line colour, Horizon Haze becomes
 * a thin wash hugging the skyline, and Zenith Blue still arrives overhead for
 * when the player orbits the camera up. Palette unchanged, framing fixed.
 */
const HAZE_TOP = Math.sin((3.5 * Math.PI) / 180); // 0.0610 — haze is gone by 3.5°
/**
 * Measured, not guessed: at 0.72 the skyline was 72% Horizon Haze, and since the
 * camera only shows ~2–7° of sky that wash *was* the whole sky. 0.34 keeps a
 * visible atmospheric lift at the treeline while leaving the skyline pixel
 * unambiguously blue (`#A8D6F3` at h = 0).
 */
const HAZE_STRENGTH = 0.34;
const ZENITH_STOP = Math.sin((46.0 * Math.PI) / 180); // 0.7193

/**
 * Cloud-plane constant for the dome projection (see the fragment shader).
 *
 * Smaller = more perspective compression toward the horizon = the cloud field
 * stacks into a distant *bank* instead of one stretched smear. 0.16 puts ~6
 * puffs across the visible band; 0.42 (the previous value) put well under one,
 * which is why the sky read as an empty gradient.
 */
const CLOUD_PLANE = 0.16;

/** Big enough that 256 units of player travel is sub-degree parallax; it follows anyway. */
const DOME_SCALE = 12000;

function srgb(hex: number): THREE.Color {
  return new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
}

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPosition;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPosition = worldPosition.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // Pin to the far plane so the dome never clips and never fights world depth.
  gl_Position.z = gl_Position.w;
}
`;

/**
 * Storybook sky: a 3-stop ramp, a soft sun bloom and rounded cartoon clouds.
 *
 * No Preetham, no HDRI. Preetham gives you a physically plausible sky that then
 * has to be *fought* back to the palette; a directly authored ramp lands on the
 * three swatches exactly, and clouds cost nothing extra because they are one
 * more `mix()` in the same 12-triangle dome.
 *
 * Deliberately **not** tone mapped: `<tonemapping_fragment>` is omitted so the
 * dome is immune to exposure changes and the ramp stays on-palette. The sky is
 * art direction, not a light meter reading.
 */
const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uMid;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uSunColor;
uniform vec3 uCloudTop;
uniform vec3 uCloudBelly;
uniform vec3 uSunDirection;
uniform float uTime;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudScale;
uniform float uCloudSpeed;
uniform float uCloudSoftness;
uniform float uSunGlow;

varying vec3 vWorldPosition;

float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 4; i++) {
    value += amp * vnoise(p);
    p = p * 2.07 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return value;
}

void main() {
  vec3 dir = normalize(vWorldPosition - cameraPosition);
  float h = dir.y;

  // ---- base ramp: Sky Blue at the skyline -> Zenith Blue overhead -----------
  // Sky Blue is the *base*, not a mid stop. On a camera that only ever shows the
  // bottom few degrees of the dome, anything paler than this at the horizon line
  // is the difference between "blue sky" and "white band".
  // pow(t, 0.75) rather than smoothstep: smoothstep is flat near h = 0, which
  // wastes the only few degrees this camera ever shows. The gentle curve lifts
  // ~23% of Zenith Blue into the visible band while still landing on the exact
  // zenith swatch overhead.
  float up = pow(clamp(h / ${ZENITH_STOP.toFixed(4)}, 0.0, 1.0), 0.75);
  vec3 sky = mix(uMid, uZenith, up);

  // ---- soft sun bloom -------------------------------------------------------
  // No hard sun disc on purpose: a disc is what produces PMREM fireflies, and
  // the bloom already carries the "sunlit" read at a fraction of the peak value.
  float cosSun = max(dot(dir, uSunDirection), 0.0);
  float bloom = pow(cosSun, 9.0) * 0.42 + pow(cosSun, 140.0) * 0.85;
  sky = mix(sky, uSunColor, clamp(bloom, 0.0, 1.0) * uSunGlow);

  // ---- storybook clouds -----------------------------------------------------
  // Dome projection, not a flat plane: dividing by (h + CLOUD_PLANE) instead of
  // h keeps the field bounded at the horizon, where a true plane diverges into
  // aliasing. The small constant still leaves enough perspective compression for
  // the puffs to stack into a distant bank, which is the only cloud read
  // available to a camera that sees ~5° of sky.
  float hc = max(h, 0.0);
  vec2 p = dir.xz / (hc + ${CLOUD_PLANE.toFixed(3)}) * uCloudScale;
  p += vec2(uTime * uCloudSpeed, uTime * uCloudSpeed * 0.35);

  // One domain-warp pass turns fbm's stringy ridges into round, lobed puffs.
  vec2 warp = vec2(fbm(p + 5.2), fbm(p * 1.13 + 1.3)) - 0.487;
  vec2 q = p + warp * 0.85;
  float n = fbm(q);

  float edge = mix(0.72, 0.30, uCloudCoverage);
  float mask = smoothstep(edge, edge + uCloudSoftness, n);
  // Fade only in the last ~1.5° so the bank survives into the visible band.
  mask *= smoothstep(0.004, 0.030, h) * mix(0.86, 1.0, smoothstep(0.02, 0.30, h));

  // Sample the same field one step toward the sun: where density drops off in
  // that direction we are on the lit shoulder, where it rises we are the belly.
  // That single difference is the whole cartoon cloud read.
  vec2 sunStep = normalize(uSunDirection.xz + vec2(1e-4)) * 0.22;
  float nLit = fbm(q - sunStep);
  float shade = clamp((n - nLit) * 5.0 + 0.62, 0.0, 1.0);
  vec3 cloud = mix(uCloudBelly, uCloudTop, shade);
  cloud += uSunColor * pow(cosSun, 5.0) * 0.22 * shade;

  sky = mix(sky, cloud, clamp(mask, 0.0, 1.0) * uCloudDensity);

  // ---- atmospheric haze, applied LAST ---------------------------------------
  // Over the clouds as well as the sky: a crisp cloud edge sitting on a hazy
  // treeline is the tell that a sky is a backdrop rather than distance. Washing
  // both toward Horizon Haze is what buys the depth read.
  sky = mix(sky, uHorizon, smoothstep(${HAZE_TOP.toFixed(4)}, 0.0, h) * ${HAZE_STRENGTH.toFixed(2)});

  // Below the horizon line the dome sinks into warm haze, so the lower half of
  // the PMREM bounces sand-green onto undersides instead of more blue.
  sky = mix(sky, uGround, smoothstep(0.0, 0.30, -h));

  gl_FragColor = vec4(sky, 1.0);

  #include <colorspace_fragment>
}
`;

export interface StylizedSkyOptions {
  cloudCoverage: number;
  cloudDensity: number;
  cloudScale: number;
  cloudSpeed: number;
  cloudSoftness: number;
  sunGlow: number;
  sunIntensity: number;
  hemisphereIntensity: number;
  environmentIntensity: number;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  shadowRadius: number;
}

const DEFAULTS: StylizedSkyOptions = {
  // Fat cumulus with plenty of blue between them (ART_BIBLE §5.1).
  cloudCoverage: 0.44,
  cloudDensity: 0.88,
  // Retuned for CLOUD_PLANE 0.16: the projection divisor fell by 2.6x, so
  // holding the same on-screen puff size means scaling this down by the same
  // factor (2.2 -> 0.85), nudged to 0.95 for slightly finer detail in the bank.
  cloudScale: 0.95,
  cloudSpeed: 0.003,
  cloudSoftness: 0.1,
  sunGlow: 0.85,
  sunIntensity: 2.6,
  // Sky #dcecff / ground #8fa858 — green-grass bounce onto white fur.
  //
  // Raised well over the bible's 0.25 for two compounding reasons: the authored
  // dome is dimmer than the Preetham one those numbers were derived against,
  // and `tuning.exposure` in Game.ts still pins the frame at 1.05, which throws
  // away the 1.15 this grade is built for (see the INTEGRATION NOTE).
  //
  // ART_BIBLE §5.2 makes this the sanctioned lever: "nothing may render below
  // L* 30 — if it does, raise hemisphere before touching exposure". L* 30 is
  // sRGB byte 71, and the meadow's 5th-percentile luminance was measuring 23.
  hemisphereIntensity: 0.75,
  environmentIntensity: 1.15,
  fogColor: HORIZON_COLOR,
  fogNear: 190,
  fogFar: 620,
  shadowRadius: SHADOW_RADIUS,
};

/**
 * Daylight for the open world.
 *
 * A 12-triangle analytic dome supplies the visible sky, and `PMREM.fromScene`
 * over that same dome supplies the image-based ambient, so the meadow picks up
 * sky-blue bounce with no 5 MB HDRI download. The directional sun on top of it
 * is what actually casts shadows, and its shadow camera follows the player
 * because a single frustum cannot cover 512 x 512 units at a usable texel
 * density.
 *
 * Public surface is unchanged from the HDRI version — `new SkySystem(scene,
 * renderer, loadingManager?)`, `.sun`, `.update(focus)`, `.dispose()` — so
 * `World.ts` compiles untouched.
 */
export class SkySystem {
  readonly sun: THREE.DirectionalLight;
  /** The dome itself: 1 draw call, 12 triangles, no texture. */
  readonly mesh: THREE.Mesh;

  private readonly options: StylizedSkyOptions;
  private readonly hemisphere: THREE.HemisphereLight;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry: THREE.BoxGeometry;
  private environment: THREE.Texture | null = null;
  private pmremRebuilds = 0;
  private cloudTime = 0;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    _loadingManager?: THREE.LoadingManager,
    options: Partial<StylizedSkyOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };

    // Clear colour behind the dome. The dome covers every pixel, so this only
    // ever shows on the very first frame — but a blue first frame beats a black
    // one, and a Color background is a clear, not a draw call.
    scene.background = srgb(this.options.fogColor);
    scene.fog = new THREE.Fog(this.options.fogColor, this.options.fogNear, this.options.fogFar);

    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.ShaderMaterial({
      name: 'StorybookSky',
      uniforms: {
        uZenith: { value: srgb(ZENITH_HEX) },
        uMid: { value: srgb(MID_HEX) },
        uHorizon: { value: srgb(HORIZON_HEX) },
        uGround: { value: srgb(GROUND_HAZE_HEX) },
        uSunColor: { value: srgb(SUN_HEX) },
        uCloudTop: { value: srgb(CLOUD_TOP_HEX) },
        uCloudBelly: { value: srgb(CLOUD_BELLY_HEX) },
        uSunDirection: { value: SUN_DIRECTION.clone() },
        uTime: { value: 0 },
        uCloudCoverage: { value: this.options.cloudCoverage },
        uCloudDensity: { value: this.options.cloudDensity },
        uCloudScale: { value: this.options.cloudScale },
        uCloudSpeed: { value: this.options.cloudSpeed },
        uCloudSoftness: { value: this.options.cloudSoftness },
        uSunGlow: { value: this.options.sunGlow },
      },
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'sky';
    this.mesh.scale.setScalar(DOME_SCALE);
    this.mesh.frustumCulled = false;

    this.hemisphere = new THREE.HemisphereLight(0xdcecff, 0x8fa858, this.options.hemisphereIntensity);
    this.hemisphere.position.set(0, 60, 0);
    scene.add(this.hemisphere);

    this.sun = new THREE.DirectionalLight(SUN_HEX, this.options.sunIntensity);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(SUN_DISTANCE);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);

    const radius = this.options.shadowRadius;
    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.near = 1;
    shadowCamera.far = SUN_DISTANCE + radius * 2.5;
    shadowCamera.left = -radius;
    shadowCamera.right = radius;
    shadowCamera.top = radius;
    shadowCamera.bottom = -radius;
    shadowCamera.updateProjectionMatrix();
    // Terrain is a huge, gently sloped surface: normalBias is what keeps it from
    // shadow-acneing on the lit side of every hill.
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;

    scene.add(this.sun);
    scene.add(this.sun.target);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.bakeEnvironment();
    scene.add(this.mesh);
  }

  /**
   * Keep the shadow frustum centred on the player as they cross the world, and
   * drift the clouds.
   *
   * `dt` is optional and defaults to 0 so `World.ts` compiles unchanged — with
   * no delta the clouds are frozen, which is the correct (bit-stable) behaviour
   * for `--freeze` captures. Pass `animDelta` from `Game.update` to make them
   * move; that value is already zeroed by the reduced-motion hook.
   */
  update(focus: THREE.Vector3, dt = 0): void {
    if (dt !== 0) {
      this.cloudTime += dt;
      this.material.uniforms.uTime.value = this.cloudTime;
    }

    // The dome rides with the player so 256 units of travel cannot skew the ramp.
    this.mesh.position.set(focus.x, 0, focus.z);

    // Snap to whole texels so the shadow edges do not shimmer while walking.
    const radius = this.options.shadowRadius;
    const texelSize = (radius * 2) / this.sun.shadow.mapSize.x;
    const snappedX = Math.round(focus.x / texelSize) * texelSize;
    const snappedZ = Math.round(focus.z / texelSize) * texelSize;

    this.sun.target.position.set(snappedX, focus.y, snappedZ);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIRECTION, SUN_DISTANCE);
    this.sun.updateMatrixWorld();
  }

  /** Absolute cloud phase, for a deterministic capture harness. */
  setCloudTime(seconds: number): void {
    this.cloudTime = seconds;
    this.material.uniforms.uTime.value = seconds;
  }

  /** `world.sky` diagnostics row (WORLD_STANDARDS §5.3). */
  diagnostics(): { pmremRebuilds: number; sunElevation: number; cloudTime: number } {
    return {
      pmremRebuilds: this.pmremRebuilds,
      sunElevation: THREE.MathUtils.radToDeg(Math.asin(SUN_DIRECTION.y)),
      cloudTime: this.cloudTime,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.scene.remove(this.hemisphere, this.sun, this.sun.target, this.mesh);
    this.hemisphere.dispose();
    this.sun.dispose();
    this.sun.shadow.dispose();
    this.material.dispose();
    this.geometry.dispose();
    this.environment?.dispose();
    this.pmrem.dispose();
    if (this.scene.environment === this.environment) this.scene.environment = null;
  }

  /**
   * IBL without an HDRI.
   *
   * The dome is baked from its own private scene rather than the live one so the
   * bake never sees terrain, props or the previous frame's state.
   * `PMREMGenerator.fromScene` forces `NoToneMapping` and a linear render target
   * internally, and the dome shader is `toneMapped: false` in the main pass too —
   * so the value that lands in the environment map is the same linear value that
   * lands on screen.
   */
  private bakeEnvironment(): void {
    if (this.disposed) return;
    const envScene = new THREE.Scene();
    envScene.add(this.mesh);
    const previous = this.environment;
    this.environment = this.pmrem.fromScene(envScene, 0.04, 1, DOME_SCALE * 2).texture;
    envScene.remove(this.mesh);
    previous?.dispose();
    this.pmremRebuilds += 1;

    this.scene.environment = this.environment;
    this.scene.environmentIntensity = this.options.environmentIntensity;
  }
}
