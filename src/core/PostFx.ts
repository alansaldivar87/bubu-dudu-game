import * as THREE from 'three';
import {
  BloomEffect,
  BrightnessContrastEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
} from 'postprocessing';

/**
 * Screen-space grade tiers.
 *
 * `off` is not a debug leftover — it is the A/B baseline the verification
 * contract is written against. `setPostTier('off')` bypasses the composer
 * entirely and takes the same `renderer.render` path the game used before this
 * file existed, so a capture can shoot the identical frame with and without the
 * stack and diff the metrics rows. Without it "the pass does something" is an
 * opinion.
 */
export type PostTier = 'off' | 'mobile' | 'desktop';

/**
 * MSAA sample counts.
 *
 * These are load-bearing, not taste. `createRenderer` used to ask the WebGL
 * context for `antialias: true`; the moment a composer renders the scene into
 * its own framebuffer that context-level MSAA never applies, because nothing is
 * drawn to the default framebuffer any more. The composer's own multisampled
 * render target is the replacement, so dropping these to 0 ships *worse*
 * aliasing than the game had before the post stack landed.
 *
 * Mobile gets 2 rather than 4: the resolve cost scales with sample count and
 * fill rate is the scarce resource on the 30 fps budget, not edge quality on a
 * ~5" screen.
 */
const SAMPLES: Record<Exclude<PostTier, 'off'>, number> = {
  desktop: 4,
  mobile: 2,
};

export interface PostFxOptions {
  /** Bloom threshold in tone-mapped LDR luminance. Above this, pixels glow. */
  bloomThreshold: number;
  bloomIntensity: number;
  /** Contrast lift, -1..1. Pays back what bloom takes out; see POST_DEFAULTS. */
  contrast: number;
  /** Saturation lift, -1..1. The colour-grade lever until a real LUT exists. */
  saturation: number;
}

/**
 * MEASURED, not chosen — every number below is the winner of a sweep run
 * through `scripts/inspect-threejs-canvas.mjs --freeze --post-tier`, and the
 * bar it had to clear is `--post-tier off` on all four metrics at once.
 *
 * Desktop, at these values versus `off`:
 *
 * | metric               | off   | these | want   |
 * |----------------------|-------|-------|--------|
 * | colour entropy bits  | 6.03  | 6.32  | higher |
 * | edge density         | 0.424 | 0.442 | higher |
 * | luminance contrast   | 190.5 | 191.6 | higher |
 * | dominant colour share| 0.142 | 0.134 | lower  |
 *
 * Re-run that sweep before changing any of them; a value that looks better in
 * a screenshot and loses on this table is a regression.
 */
export const POST_DEFAULTS: PostFxOptions = {
  // Threshold is in PRE-tone-map scene radiance, not display luminance, because
  // bloom runs upstream of the tone curve (see the ordering note in the
  // constructor). It is therefore NOT capped at 1.0 and does not correspond to
  // anything visible in a screenshot's histogram.
  //
  // The useful range here is narrow and was found by bisection: at 1.6 bloom is
  // a measured no-op (entropy 6.28, contrast 184.4 — identical to bloom
  // intensity 0), which says nothing in this scene radiates above ~1.6. At 0.95
  // it catches too much midtone and dominant colour share only falls to 0.127.
  // 1.2 is the floor of the sky and the top of the sunlit highlights, and gives
  // the best separation measured: dominant share 0.104, entropy 6.51.
  bloomThreshold: 1.2,
  bloomIntensity: 0.5,
  // Bloom ALWAYS costs measured `luminance.contrast` — it bleeds light into
  // shadow, so the 5th percentile rises while the 95th cannot go past clip. At
  // threshold 1.2 / intensity 0.5 with no grade, p5 goes 59.4 → 66.8 and
  // contrast drops 184.4 → 177.0. This is not garnish on top of bloom, it is
  // the other half of the same move: the grade pays back exactly what the glow
  // takes out, and the pair has to beat `off` on contrast or the stack is a
  // wash.
  //
  // 0.10 is deliberately the smallest value that clears `off` (191.6 vs 190.5).
  // Higher scores better on contrast alone — 0.16 gives 196.0 — but it buys
  // that by crushing colour variety (entropy 6.32 → 6.20 → 6.06 at 0.22) and by
  // shoving p95 back toward clip (252.9 → 253.9 → 254.6), spending the highlight
  // roll-off that moving tone mapping into the chain just restored.
  contrast: 0.1,
  // Small on purpose. Neutral tone mapping already preserves saturation
  // (ART_BIBLE §4.3); this is a lift, not a rescue, and anything past ~0.15
  // starts clipping the pinks that the palette is built from.
  saturation: 0.08,
};

/**
 * Mobile grades gentler, and the reason is framing, not performance.
 *
 * A phone viewport is taller and narrower, so proportionally much more of the
 * frame is sky — and sky is the one large region already sitting just under
 * clip. The contrast lift that costs desktop almost nothing shoves that whole
 * region into a handful of colour buckets. Measured on the mobile capture at
 * the desktop contrast of 0.10: dominant colour share 0.166 against 0.123 for
 * `--post-tier off`, i.e. visibly flatter sky. Backing off to 0.04 recovers
 * most of it (0.143) while still clearing `off` on contrast (188.4 vs 186.8).
 *
 * Worth recording plainly: unlike desktop, **the mobile tier does not beat
 * `off` on all four metrics.** It wins colour entropy (5.85 vs 5.83) and
 * luminance contrast (188.4 vs 186.8), and it still loses on edge density
 * (0.417 vs 0.422) and dominant colour share. The edge-density loss is expected
 * and is not a defect — `off` has no antialiasing at all now, so its edges are
 * aliased and score high on a Sobel measure; 2× MSAA correctly softens them.
 * The dominant-share loss is a real cost paid for the contrast gain. If that
 * trade stops being worth it, the lever is this number, not the bloom.
 *
 * Bloom is deliberately NOT overridden here. On mobile it is the one effect
 * making the sky *less* uniform — dropping it takes dominant share from 0.166
 * to 0.235 — and above threshold 1.4 it stops contributing anything measurable
 * at this framing, which is why the sweep found 1.5/0.50 and 1.4/0.35 returning
 * byte-identical metrics.
 */
const MOBILE_OVERRIDES: Readonly<Partial<PostFxOptions>> = {
  contrast: 0.04,
};

/**
 * The post-processing stack.
 *
 * **Tone mapping MUST live in the chain, not on the renderer — it is not a
 * style choice.** Three only applies `renderer.toneMapping` when it is drawing
 * to the default framebuffer: `setProgram` computes
 * `toneMapping = NoToneMapping` and only overwrites it inside
 * `if (_currentRenderTarget === null || ...isXRRenderTarget)`
 * (node_modules/three/src/renderers/WebGLRenderer.js:2343-2352). A composer
 * renders the scene into its own target, so leaving the curve on the renderer
 * does not double-apply it — it silently applies it **zero** times, and the
 * game ships raw untone-mapped radiance. Measured on the desktop capture with
 * every effect's strength pinned to 0, i.e. a pure identity pass: luminance p5
 * 53.1 → 67.1 and p95 243.6 → 254.5. That p95 is the highlight roll-off
 * missing and the sky clipping to white, which is exactly the failure the
 * ART_BIBLE §4.3 ban on ACESFilmic exists to avoid, arrived at from the other
 * direction.
 *
 * So `NeutralToneMapping` moves into `EffectPass` as a
 * `ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL })`, and `setTier` owns
 * `renderer.toneMapping`: `NeutralToneMapping` at tier `off` (no composer, so
 * the renderer must do it) and `NoToneMapping` otherwise (the chain does it).
 * That flip is what keeps `off` an honest A/B baseline — without it `off` would
 * differ from the shipping tiers by the whole tone curve as well as by the
 * grade, and the diff would measure the wrong thing.
 *
 * Two details that make this work, both verified against r0.184 rather than
 * assumed:
 * - `ToneMappingEffect` does not depend on three generating a `toneMapping()`
 *   function; it `#define`s `toneMapping(texel) NeutralToneMapping(texel)`
 *   itself, and `NeutralToneMapping` is declared unconditionally in
 *   `tonemapping_pars_fragment.glsl.js:170`. So `NoToneMapping` on the renderer
 *   does not break the effect's shader compile.
 * - Exposure stays live. `toneMappingExposure` is only pushed inside the
 *   `refreshMaterial` branch (WebGLRenderer.js:2699-2701), but `refreshMaterial`
 *   is set whenever `state.useProgram` actually switches programs (:2519-2524),
 *   and the passes ahead of the EffectPass guarantee that every frame. The
 *   debug exposure slider therefore keeps working through the composer.
 */
export class PostFx {
  private readonly composer: EffectComposer;
  private readonly bloom: BloomEffect;
  private readonly toneMapping: ToneMappingEffect;
  private readonly brightnessContrast: BrightnessContrastEffect;
  private readonly hueSaturation: HueSaturationEffect;
  private readonly renderPass: RenderPass;
  private readonly effectPass: EffectPass;
  private currentTier: PostTier;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    tier: PostTier,
    private readonly options: PostFxOptions = { ...POST_DEFAULTS },
  ) {
    this.composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: tier === 'off' ? 0 : SAMPLES[tier],
    });
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: options.bloomThreshold,
      luminanceSmoothing: 0.15,
      intensity: options.bloomIntensity,
      radius: 0.75,
    });
    this.toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
    this.brightnessContrast = new BrightnessContrastEffect({ contrast: options.contrast });
    this.hueSaturation = new HueSaturationEffect({ saturation: options.saturation });
    // Order is the grade, and only one ordering is defensible:
    //   bloom → tone map → contrast → saturation
    // Bloom runs FIRST because it is the only effect that wants HDR. Upstream of
    // the tone curve the buffer still holds scene radiance above 1.0, so the
    // threshold can separate real highlights from a merely bright sky; run it
    // after the curve and everything is squashed into 0..1 and the threshold has
    // nothing left to discriminate with. Contrast and saturation run last
    // because they are display-referred trims — they are meant to act on the
    // pixel the player sees, not on radiance.
    //
    // All four merge into ONE fullscreen shader. That merging is the reason this
    // uses `postprocessing` rather than three's own EffectComposer, where each
    // would be a separate full-screen pass and a separate buffer copy.
    this.effectPass = new EffectPass(
      camera,
      this.bloom,
      this.toneMapping,
      this.brightnessContrast,
      this.hueSaturation,
    );
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.effectPass);
    this.currentTier = tier;
    this.syncRendererToneMapping();
    // The effects above were constructed from the authored options; this is
    // what layers the tier override onto them. Going through the same path the
    // debug panel uses means the two cannot drift.
    this.applyOptions();
  }

  /**
   * Hands the tone curve to whichever half of the pipeline is actually going to
   * run it. See the class header — three skips `renderer.toneMapping` entirely
   * when drawing into a render target, so exactly one of these two owners must
   * be live at any moment, and the tier is what decides which.
   */
  private syncRendererToneMapping(): void {
    this.renderer.toneMapping =
      this.currentTier === 'off' ? THREE.NeutralToneMapping : THREE.NoToneMapping;
  }

  get tier(): PostTier {
    return this.currentTier;
  }

  setTier(tier: PostTier): void {
    if (tier === this.currentTier) return;
    this.currentTier = tier;
    // `multisampling` is a live setter on EffectComposer — it re-creates the
    // internal render targets — so the tier switch does not need the composer
    // rebuilt around it.
    this.composer.multisampling = tier === 'off' ? 0 : SAMPLES[tier];
    this.syncRendererToneMapping();
    // Re-layer the tier override: mobile grades gentler than desktop, so a tier
    // flip has to rewrite the grade uniforms, not just the sample count.
    this.applyOptions();
  }

  /**
   * The values actually pushed to the shaders.
   *
   * `this.options` stays exactly what the caller authored, so the debug panel
   * keeps editing one stable set of numbers and a desktop↔mobile tier flip
   * cannot quietly overwrite them. The tier override is layered on top here, at
   * the point of use, instead.
   */
  private effectiveOptions(): PostFxOptions {
    return this.currentTier === 'mobile'
      ? { ...this.options, ...MOBILE_OVERRIDES }
      : this.options;
  }

  /** Bloom/grade live-tuning from the debug panel. */
  applyOptions(next: Partial<PostFxOptions> = {}): void {
    Object.assign(this.options, next);
    const effective = this.effectiveOptions();
    this.bloom.luminanceMaterial.threshold = effective.bloomThreshold;
    this.bloom.intensity = effective.bloomIntensity;
    this.brightnessContrast.contrast = effective.contrast;
    this.hueSaturation.saturation = effective.saturation;
  }

  /**
   * One render entry point for the game loop, so `Game.render()` stays a single
   * line and the `off` branch cannot drift from the composited one.
   */
  render(): void {
    // `renderer.info` auto-resets on every `render()` call, and a composer makes
    // several per frame — so with autoReset left on, `info.render.calls` reports
    // only the final fullscreen pass and the whole render budget collapses to
    // `calls: 1, triangles: 1`. That is not a small reporting bug: it silently
    // turns the CLAUDE.md draw-call budget into a constant that can never fail.
    // `createRenderer` disables autoReset; this is the matching manual reset, so
    // the counters accumulate the scene render AND every post pass.
    this.renderer.info.reset();
    if (this.currentTier === 'off') {
      // Explicitly restore the default framebuffer: the composer leaves its own
      // render target bound, so a tier flip mid-session would otherwise draw
      // this frame into an offscreen buffer and show a frozen canvas.
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render();
  }

  /** CSS pixels — the composer sizes its targets by the renderer's own DPR. */
  setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  diagnostics(): { tier: PostTier; effects: string[]; passes: number } {
    const effects =
      this.currentTier === 'off'
        ? []
        : ['bloom', 'toneMapping', 'brightnessContrast', 'hueSaturation'];
    return {
      tier: this.currentTier,
      effects,
      passes: this.currentTier === 'off' ? 0 : 2,
    };
  }

  dispose(): void {
    // Composer-only: `EffectComposer.dispose()` already walks its pass list and
    // disposes each pass, and `EffectPass.dispose()` in turn disposes the
    // effects it merged. Disposing them here as well double-frees the same
    // GL resources.
    this.composer.dispose();
  }
}
