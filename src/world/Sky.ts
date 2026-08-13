import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

const HDRI_URL = 'assets/hdri/farm_field_puresky_2k.hdr';

/** Pale horizon of the clear-day HDRI; fog and the pre-load background match it. */
export const HORIZON_COLOR = 0xbcd0e4;

/** Direction the sun *comes from*, matched by eye to the HDRI's sun disc. */
const SUN_DIRECTION = new THREE.Vector3(0.48, 0.68, 0.55).normalize();
const SUN_DISTANCE = 150;

/** Half-extent of the sun's shadow frustum, which travels with the player. */
const SHADOW_RADIUS = 58;

/**
 * Daylight for the open world.
 *
 * A Poly Haven "puresky" HDRI supplies both the visible sky and the image-based
 * ambient light, so the meadow picks up sky-blue bounce and the buildings get
 * real horizon gradients. The directional sun on top of it is what actually
 * casts shadows, and its shadow camera follows the player because a single
 * frustum cannot cover 512 x 512 units at a usable texel density.
 */
export class SkySystem {
  readonly sun: THREE.DirectionalLight;

  private readonly hemisphere: THREE.HemisphereLight;
  private readonly pmrem: THREE.PMREMGenerator;
  private environment: THREE.Texture | null = null;
  private background: THREE.DataTexture | null = null;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    loadingManager?: THREE.LoadingManager,
  ) {
    // Pre-load look: a flat sky-blue clear colour plus hemisphere light. This is
    // what the first frames render, so it has to stand on its own.
    scene.background = new THREE.Color(HORIZON_COLOR);
    scene.fog = new THREE.Fog(HORIZON_COLOR, 150, 470);

    this.hemisphere = new THREE.HemisphereLight(0xdcecff, 0x6d7a4a, 1.45);
    this.hemisphere.position.set(0, 60, 0);
    scene.add(this.hemisphere);

    this.sun = new THREE.DirectionalLight(0xfff3d6, 2.5);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(SUN_DISTANCE);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);

    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.near = 1;
    shadowCamera.far = SUN_DISTANCE + SHADOW_RADIUS * 2.5;
    shadowCamera.left = -SHADOW_RADIUS;
    shadowCamera.right = SHADOW_RADIUS;
    shadowCamera.top = SHADOW_RADIUS;
    shadowCamera.bottom = -SHADOW_RADIUS;
    shadowCamera.updateProjectionMatrix();
    // Terrain is a huge, gently sloped surface: normalBias is what keeps it from
    // shadow-acneing on the lit side of every hill.
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;

    scene.add(this.sun);
    scene.add(this.sun.target);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.loadHdri(loadingManager);
  }

  /** Keep the shadow frustum centred on the player as they cross the world. */
  update(focus: THREE.Vector3): void {
    // Snap to whole texels so the shadow edges do not shimmer while walking.
    const texelSize = (SHADOW_RADIUS * 2) / this.sun.shadow.mapSize.x;
    const snappedX = Math.round(focus.x / texelSize) * texelSize;
    const snappedZ = Math.round(focus.z / texelSize) * texelSize;

    this.sun.target.position.set(snappedX, focus.y, snappedZ);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIRECTION, SUN_DISTANCE);
    this.sun.updateMatrixWorld();
  }

  dispose(): void {
    this.disposed = true;
    this.scene.remove(this.hemisphere, this.sun, this.sun.target);
    this.hemisphere.dispose();
    this.sun.dispose();
    this.sun.shadow.dispose();
    this.environment?.dispose();
    this.background?.dispose();
    this.pmrem.dispose();
    if (this.scene.environment === this.environment) this.scene.environment = null;
  }

  private loadHdri(loadingManager?: THREE.LoadingManager): void {
    new HDRLoader(loadingManager).load(
      HDRI_URL,
      (texture) => {
        // A dispose() can land while the 5 MB HDRI is still in flight.
        if (this.disposed) {
          texture.dispose();
          return;
        }
        texture.mapping = THREE.EquirectangularReflectionMapping;
        this.background = texture;
        this.environment = this.pmrem.fromEquirectangular(texture).texture;

        this.scene.background = texture;
        this.scene.environment = this.environment;
        this.scene.backgroundIntensity = 1;
        // The sun light already carries the key; the HDRI is fill, so dial the
        // IBL back to keep midtones from washing out under ACES.
        this.scene.environmentIntensity = 0.72;
        // Sky is now doing the ambient work the placeholder light was faking.
        this.hemisphere.intensity = 0.35;
      },
      undefined,
      (error) => {
        console.warn('Sky HDRI failed to load; keeping the flat-colour fallback.', error);
      },
    );
  }
}
