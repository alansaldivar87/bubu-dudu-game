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
    // FALSE on purpose since the post stack landed. Context-level MSAA only
    // applies to the default framebuffer, and `PostFx` renders the scene into
    // the composer's own render target instead, so `true` here would cost a
    // multisampled backbuffer that nothing ever draws to. The antialiasing the
    // game actually gets comes from `EffectComposer`'s `multisampling` (see
    // PostFx.SAMPLES); at `PostTier.off` there is no composer and no MSAA,
    // which is why `off` is an A/B baseline and not a shipping tier.
    antialias: false,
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
  //
  // This is the STARTUP value only, and it is not where the curve normally
  // lives. `PostFx` takes ownership of `renderer.toneMapping` immediately and
  // rewrites it on every tier change, because three ignores this field whenever
  // it renders into a render target — which is every frame the composer is on.
  // Setting it here still matters: it is what tier `off` (composer bypassed)
  // uses, and it keeps this file honest about which curve the game grades
  // against. PostFx's class header has the full reasoning and the line numbers.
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
  // The post stack calls `renderer.render` several times per frame (scene pass
  // plus each fullscreen pass), and `info` clears itself on every one of them,
  // so the auto-reset would leave `info.render.calls` describing the last
  // fullscreen triangle instead of the frame. `PostFx.render()` owns the manual
  // reset; see the note there.
  renderer.info.autoReset = false;
  return renderer;
}

/**
 * `sized` receives the same CSS width/height the renderer was just given.
 *
 * It exists so the post stack's render targets are resized from this one DPR
 * calculation instead of repeating it. Two copies of the clamp would mean the
 * canvas and the composer disagree about buffer size on any frame where
 * `tuning.maxDpr` changes, and a composer target one pixel off the backbuffer
 * shows up as a blurred or letterboxed capture, not as an error.
 */
export function resizeRenderer(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  maxDpr = 2,
  sized?: { setSize(width: number, height: number): void },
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
    sized?.setSize(width, height);
  }

  return needsResize;
}
