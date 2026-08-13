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
    reuseExistingServer: false,
    timeout: 20_000,
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        // No channel → bundled headless shell (SwiftShader, CPU raster).
        // Pixel/interaction checks are valid; FPS readings are NOT evidence.
        // The full Chromium build (channel: 'chromium') would render on the
        // real GPU, but this machine's Windows Smart App Control blocks its
        // unsigned chrome.exe from launching. If SAC is ever relaxed, restore
        // channel: 'chromium' for real-GPU perf evidence.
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
