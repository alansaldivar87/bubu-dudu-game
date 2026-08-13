import { attachWorldOutlines } from './attach';

/**
 * Boot shim for `preview.html`.
 *
 * `preview.html` is the same game as `index.html` with the outline pass wired
 * in, so the canvas inspector can measure the pass on the running dev server
 * before the integrator lands the real three lines. Nothing else imports this.
 *
 * Query overrides (all optional), so a capture can be re-run at a different
 * line weight without an edit:
 *
 *     /src/world/outline/preview.html?width=3&range=60&max=16&tris=200000
 *
 * `bake` raises the per-frame weld deadline (default 3 ms). Headless capture
 * runs requestAnimationFrame at roughly 1 fps, so the default amortization —
 * which finishes in ~12 frames, i.e. 0.2 s at 60 fps — would still be dribbling
 * chunks in when the screenshot is taken. `?bake=40` front-loads it so the
 * capture photographs the steady state rather than the warm-up.
 *
 * `off` disables the pass entirely, which is how the before/after pair is
 * captured from one page on one tree.
 */
const params = new URLSearchParams(window.location.search);

function num(key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

void attachWorldOutlines({
  widthPx: num('width'),
  range: num('range'),
  maxMeshes: num('max'),
  triangleBudget: num('tris'),
  bakeMillisPerFrame: num('bake'),
  enabled: params.get('off') === null ? undefined : false,
});
