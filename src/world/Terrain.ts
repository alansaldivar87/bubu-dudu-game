import * as THREE from 'three';
import {
  WORLD,
  createGroundMaskTexture,
  createGroundVariationTexture,
  heightAt,
} from './worldMap';

const TEXTURE_ROOT = 'assets/textures/polyhaven';

/** Poly Haven ground layers, in splat-mask channel order (R, G, B, A). */
const LAYERS = [
  { id: 'grass', tiling: 1 / 13, roughness: 0.98 },
  { id: 'soil', tiling: 1 / 9, roughness: 0.95 },
  { id: 'asphalt', tiling: 1 / 15, roughness: 0.72 },
  { id: 'concrete', tiling: 1 / 11, roughness: 0.84 },
] as const;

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
 */
export class Terrain {
  readonly mesh: THREE.Mesh;

  private readonly material: THREE.MeshStandardMaterial;
  private readonly maskTexture: THREE.DataTexture;
  private readonly variationTexture: THREE.DataTexture;
  private readonly placeholder: THREE.DataTexture;
  private readonly loadedTextures: THREE.Texture[] = [];
  private readonly uniforms: Record<string, THREE.IUniform> = {};

  constructor(private readonly renderer: THREE.WebGLRenderer, loadingManager?: THREE.LoadingManager) {
    this.maskTexture = createGroundMaskTexture();
    this.variationTexture = createGroundVariationTexture();
    this.placeholder = createPlaceholder(0xffffff);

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
    for (const layer of LAYERS) {
      this.uniforms[`u${layer.id}Map`] = { value: this.placeholder };
      this.uniforms[`u${layer.id}Arm`] = { value: this.placeholder };
    }

    this.material = new THREE.MeshStandardMaterial({
      // Tinted so the world still reads as a sunlit meadow during the one or two
      // frames before the ground textures resolve — the canvas is never blank.
      color: new THREE.Color(0x7d9a52),
      roughness: 1,
      metalness: 0,
      dithering: true,
    });
    this.material.onBeforeCompile = (shader) => this.patchShader(shader);

    this.mesh = new THREE.Mesh(this.createGeometry(), this.material);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.name = 'terrain';
    // The heightfield spans the whole world and is always in view.
    this.mesh.frustumCulled = false;

    this.loadTextures(loadingManager);
  }

  /** Ground height under a world position — the authoritative sampler. */
  heightAt(x: number, z: number): number {
    return heightAt(x, z);
  }

  dispose(): void {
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
    for (let i = 0; i < position.count; i += 1) {
      position.setY(i, heightAt(position.getX(i), position.getZ(i)));
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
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
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWorldPosition;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vGroundWorldPosition = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vGroundWorldPosition;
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
        uniform float uWorldHalf;
        uniform float uWorldSize;
        uniform vec4 uLayerRoughness;
        uniform vec4 uLayerTiling;

        // Set in <map_fragment>, consumed by the roughness and AO chunks below.
        float gGroundRoughness = 1.0;
        float gGroundAo = 1.0;`,
      )
      .replace(
        '#include <map_fragment>',
        `
        vec2 groundUv = ( vGroundWorldPosition.xz + uWorldHalf ) / uWorldSize;
        vec4 groundWeights = texture2D( uMaskMap, groundUv );
        // Renormalise: mipmapping and linear filtering both drift the sum off 1.
        groundWeights /= max( dot( groundWeights, vec4( 1.0 ) ), 1e-4 );

        vec3 groundAlbedo =
            texture2D( ugrassMap, vGroundWorldPosition.xz * uLayerTiling.x ).rgb * groundWeights.r
          + texture2D( usoilMap, vGroundWorldPosition.xz * uLayerTiling.y ).rgb * groundWeights.g
          + texture2D( uasphaltMap, vGroundWorldPosition.xz * uLayerTiling.z ).rgb * groundWeights.b
          + texture2D( uconcreteMap, vGroundWorldPosition.xz * uLayerTiling.w ).rgb * groundWeights.a;

        vec4 groundArm =
            texture2D( ugrassArm, vGroundWorldPosition.xz * uLayerTiling.x ) * groundWeights.r
          + texture2D( usoilArm, vGroundWorldPosition.xz * uLayerTiling.y ) * groundWeights.g
          + texture2D( uasphaltArm, vGroundWorldPosition.xz * uLayerTiling.z ) * groundWeights.b
          + texture2D( uconcreteArm, vGroundWorldPosition.xz * uLayerTiling.w ) * groundWeights.a;

        // Macro tint (stored around 0.5) only colours the natural layers, so
        // roads and pavement stay neutral grey across the whole map.
        vec3 groundTint = texture2D( uVariationMap, groundUv ).rgb * 2.0;
        float naturalWeight = groundWeights.r + groundWeights.g * 0.4;
        groundAlbedo *= mix( vec3( 1.0 ), groundTint, naturalWeight );

        gGroundRoughness = dot( uLayerRoughness, groundWeights ) * groundArm.g;
        gGroundAo = groundArm.r;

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
