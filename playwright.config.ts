import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  // One worker: parallel headless WebGL contexts contend for the GPU, and the
  // frame-time collapse makes game time drift from wall time, flaking timed
  // gameplay phases and screenshot baselines.
  workers: 1,
  // The open world streams 165 GLBs into ~4.6k merged props before the first
  // assertion can run, and SwiftShader raster makes that cost 20-40 s. 30 s was
  // landing on both sides of the line run to run.
  timeout: 90_000,
  expect: {
    timeout: 5_000,
  },
  use: {
    baseURL: 'http://127.0.0.1:5188',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5188',
    // Reuse a dev server that is already on 5188 instead of racing it for the
    // port. With `false`, `npm test` is simply unrunnable whenever the Browser
    // pane (or another session) holds the port — which is most of the time —
    // and an unrunnable suite gets skipped rather than fixed. CI has no
    // pre-existing server, so it still gets a clean spawn.
    reuseExistingServer: !process.env.CI,
    timeout: 20_000,
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        // Full Chromium build → the real GPU, same as scripts/inspect-threejs-canvas.mjs.
        //
        // This previously ran on the bundled headless shell (SwiftShader, CPU raster)
        // because Windows Smart App Control was said to block chrome.exe. That is no
        // longer true — measured on this machine, channel:'chromium' launches and
        // reports `ANGLE (Intel, Intel(R) Arc(TM) 130V GPU (8GB), D3D11)`.
        //
        // The difference is not cosmetic. Measured back to back on the same tree:
        //   headless shell : 1.0 fps, world never reached ready inside 90 s,
        //                    one canvas screenshot = 23,889 ms  -> test TIMED OUT
        //   channel chromium: 60.7 fps, world ready at 4.3 s,
        //                    one canvas screenshot = 357 ms     -> test passes in ~8 s
        // A 1 fps rasterizer also makes wall-clock input assertions meaningless,
        // because Loop clamps delta to 0.05 s and game time then runs 20x slow.
        // Keep this aligned with the inspector: if they disagree about what
        // "desktop" means, the suite and the captures stop measuring the same game.
        channel: 'chromium',
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: 'mobile-safari',
      use: {
        ...devices['iPhone 13'],
      },
    },
  ],
});
