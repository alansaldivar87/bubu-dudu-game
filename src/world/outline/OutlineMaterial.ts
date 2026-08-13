import * as THREE from 'three';
import { OUTLINE_NORMAL_ATTRIBUTE, OUTLINE_SCALE_ATTRIBUTE } from './outlineNormals';

/**
 * Espresso. ART_BIBLE 6.1: pure black is banned everywhere in this project, and
 * this is the same value `CharacterRig` inflates its hulls with, so the world
 * and the characters draw with one ink.
 */
export const OUTLINE_COLOR = 0x332621;

/**
 * Line weight in CSS pixels. `CharacterRig`'s hull is a fixed 0.02-world-unit
 * offset (`LINE` in CharacterRig.ts), not a screen-space one, so it only reads
 * as one ink with the world at a single reference distance. That reference is
 * the hero camera's own follow distance (`Game.ts` offset `(0, 8.5, 17)` ≈ 19
 * world units): `0.02 / (pixelScaleFor(52, 720) * 19) ≈ 0.8`. ART_BIBLE 4.4's
 * old "1.5-2.5 px" figure was tuned in isolation and drew world geometry and
 * NPCs at roughly 3x Bubu and Dudu's own line weight.
 */
export const DEFAULT_OUTLINE_WIDTH_PX = 0.8;

export type OutlineMaterialOptions = {
  color?: THREE.ColorRepresentation;
  /** Screen-space line weight, CSS px. */
  widthPx?: number;
  /** Floor on the world-space offset, so a very close hull never collapses. */
  minWorldWidth?: number;
  /** Ceiling on the world-space offset, so a far hull never swallows its prop. */
  maxWorldWidth?: number;
};

/**
 * The outline material plus the two knobs the system drives per frame.
 *
 * `MeshBasicMaterial` rather than a bare `ShaderMaterial` on purpose: it brings
 * three's fog, tone-mapping and output-colour-space chunks with it, so the ink
 * sits in the same grade as everything else and hazes into the fog at distance
 * instead of staying a hard black cutout on the horizon. Only `project_vertex`
 * is rewritten.
 */
export type OutlineMaterialHandle = {
  readonly material: THREE.MeshBasicMaterial;
  /** `2 * tan(fov / 2) / viewportHeightCss` — see `pixelScaleFor`. */
  setPixelScale(value: number): void;
  setWidthPx(px: number): void;
  readonly widthPx: number;
  dispose(): void;
};

/**
 * Screen-space-constant width, derived rather than tuned.
 *
 * A view-space offset `w` at depth `d` projects to `dy_ndc = w * P11 / d` with
 * `P11 = 1 / tan(fov / 2)`, and NDC maps to `H / 2` pixels. So
 *
 *     pixels = w * H / (2 * d * tan(fov / 2))
 *
 * Inverting for a target pixel weight:
 *
 *     w = pixels * (2 * tan(fov / 2) / H) * d
 *         \_______________________________/
 *                    pixelScale
 *
 * The shader therefore only has to multiply `uWidthPx * uPixelScale * (-mv.z)`,
 * and the line holds its weight at any distance, any fov and any viewport.
 * (ART_BIBLE quotes the shorthand `0.0016 * -mv.z`; that is this formula frozen
 * at fov 50 / 1080p. Computing it keeps it honest at 52 / 720 as well.)
 */
export function pixelScaleFor(fovDegrees: number, viewportHeightCss: number): number {
  const height = Math.max(1, viewportHeightCss);
  return (2 * Math.tan(THREE.MathUtils.degToRad(fovDegrees) * 0.5)) / height;
}

const VERTEX_HEADER = /* glsl */ `
attribute vec3 ${OUTLINE_NORMAL_ATTRIBUTE};
attribute float ${OUTLINE_SCALE_ATTRIBUTE};
uniform float uWidthPx;
uniform float uPixelScale;
uniform float uMinWorldWidth;
uniform float uMaxWorldWidth;
`;

const PROJECT_VERTEX = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
mvPosition = modelViewMatrix * mvPosition;

// aOutlineNormal is welded by position (see outlineNormals.ts), so coincident
// vertices at a hard crease all move the same way and the hull stays closed.
vec3 outlineNormalView = normalize( normalMatrix * ${OUTLINE_NORMAL_ATTRIBUTE} );

// aOutlineScale is 1 / cos(crease), baked per welded position. It converts
// "offset along the welded normal" into "offset along the face normal", so a box
// face and a box corner grow by the same amount and the line does not thin out
// at every corner. It must NOT be recomputed here from the split normal
// attribute: that value differs between the coincident copies of a crease vertex
// and re-opens the very seam the weld closed.
float viewDepth = max( -mvPosition.z, 0.05 );
float width = clamp( uWidthPx * uPixelScale * viewDepth, uMinWorldWidth, uMaxWorldWidth );
mvPosition.xyz += outlineNormalView * ( width * ${OUTLINE_SCALE_ATTRIBUTE} );

gl_Position = projectionMatrix * mvPosition;
`;

/**
 * One material serves every outlined mesh in the world: it is flat colour, so
 * nothing about it is per-object, and `customProgramCacheKey` keeps all of them
 * on a single compiled program.
 */
export function createOutlineMaterial(options: OutlineMaterialOptions = {}): OutlineMaterialHandle {
  const uniforms = {
    uWidthPx: { value: options.widthPx ?? DEFAULT_OUTLINE_WIDTH_PX },
    uPixelScale: { value: pixelScaleFor(52, 720) },
    uMinWorldWidth: { value: options.minWorldWidth ?? 0.008 },
    uMaxWorldWidth: { value: options.maxWorldWidth ?? 0.45 },
  };

  const material = new THREE.MeshBasicMaterial({
    color: options.color ?? OUTLINE_COLOR,
    side: THREE.BackSide,
    fog: true,
    // Opaque and depth-writing: the hull is real geometry that the prop then
    // draws over, not a blended overlay. Transparency here would cost a sort
    // and would double-darken wherever two hulls overlap.
    transparent: false,
    depthWrite: true,
    depthTest: true,
  });
  material.name = 'world-outline';

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      VERTEX_HEADER + shader.vertexShader.replace('#include <project_vertex>', PROJECT_VERTEX);
  };
  // Without this every mesh that uses the material would compile its own program.
  material.customProgramCacheKey = () => 'world-outline-v1';

  return {
    material,
    setPixelScale(value: number) {
      uniforms.uPixelScale.value = value;
    },
    setWidthPx(px: number) {
      uniforms.uWidthPx.value = px;
    },
    get widthPx() {
      return uniforms.uWidthPx.value;
    },
    dispose() {
      material.dispose();
    },
  };
}
