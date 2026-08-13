import * as THREE from 'three';

/**
 * Frame exposure under `NeutralToneMapping` (ART_BIBLE §4.3, WORLD_STANDARDS §1.7).
 *
 * `Game.ts` overwrites `renderer.toneMappingExposure` with `tuning.exposure` right
 * after `createRenderer`, and the debug panel rewrites it on every slider change,
 * so this constant is NOT self-enforcing. `DebugTuning.exposure` is seeded from
 * this export precisely so there is one number, not two that drift.
 */
export const EXPOSURE = 1.15;

export function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACESFilmic is BANNED by ART_BIBLE §4.3: it desaturates and yellow-shifts
  // exactly the saturated greens and pinks this palette is built from, and it is
  // the single largest contributor to the "grey and drab" read. Khronos PBR
  // Neutral (THREE.NeutralToneMapping === 7, verified present in three r0.184.0)
  // preserves hue and saturation through the highlight roll-off; the exposure
  // bump compensates its flatter shoulder.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.shadowMap.enabled = true;
  // WORLD_STANDARDS §1.7 and ART_BIBLE §5.3 both ask for PCFSoftShadowMap. That
  // constant is DEPRECATED in three r0.184: WebGLShadowMap.render() checks for it,
  // logs "PCFSoftShadowMap has been deprecated. Using PCFShadowMap instead." and
  // reassigns `this.type = PCFShadowMap` on the first shadow render
  // (node_modules/three/src/renderers/webgl/WebGLShadowMap.js:99-104). Setting it
  // therefore changed nothing on screen and added a console warning to every run,
  // which fails the CLAUDE.md "zero WebGL warnings" gate.
  //
  // So this states what actually renders. The docs' intent (softer contact edges)
  // is NOT satisfied and cannot be via this constant — VSMShadowMap is the only
  // soft option left in r0.184, and it makes every receiver a caster and needs
  // its own blurSamples/radius tuning, so it is a graphics-pass decision with a
  // measurable cost, not a one-line integrator swap. Flagged in the report.
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return renderer;
}

export function resizeRenderer(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  maxDpr = 2,
): boolean {
  const canvas = renderer.domElement;
  const width = Math.max(1, Math.floor(canvas.clientWidth));
  const height = Math.max(1, Math.floor(canvas.clientHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const bufferWidth = Math.floor(width * dpr);
  const bufferHeight = Math.floor(height * dpr);
  const needsResize = canvas.width !== bufferWidth || canvas.height !== bufferHeight;

  if (needsResize) {
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  return needsResize;
}
