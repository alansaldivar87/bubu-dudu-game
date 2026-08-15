import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';

type CanvasSample = {
  ok: boolean;
  reason: string;
  variance?: number;
  colorBuckets?: number;
};

async function sampleCanvas(page: import('@playwright/test').Page): Promise<CanvasSample> {
  const canvas = page.locator('#game-canvas');
  const box = await canvas.boundingBox();
  if (!box || box.width < 32 || box.height < 32) {
    return { ok: false, reason: 'canvas-too-small' };
  }

  const buffer = await canvas.screenshot();
  const png = PNG.sync.read(buffer);
  let min = 255;
  let max = 0;
  let alphaPixels = 0;
  const buckets = new Set<string>();
  const stride = Math.max(1, Math.floor((png.width * png.height) / 4096));

  for (let pixel = 0; pixel < png.width * png.height; pixel += stride) {
    const offset = pixel * 4;
    const r = png.data[offset];
    const g = png.data[offset + 1];
    const b = png.data[offset + 2];
    const a = png.data[offset + 3];
    min = Math.min(min, r, g, b);
    max = Math.max(max, r, g, b);
    if (a > 0) alphaPixels += 1;
    buckets.add(`${r >> 4},${g >> 4},${b >> 4},${a >> 6}`);
  }

  const variance = max - min;
  return {
    ok: alphaPixels > 256 && (variance > 8 || buckets.size > 3),
    reason: 'sampled',
    variance,
    colorBuckets: buckets.size,
  };
}

function readPlayerZ(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.z ?? 0);
}

/**
 * Press "forward" (keyboard on desktop, the touch stick on mobile), run `while`
 * it is held, and always release — even if `while` throws, so a failing
 * assertion cannot leave the key stuck down for the rest of the run.
 */
async function holdMoveForward(
  page: import('@playwright/test').Page,
  mobile: boolean,
  during: () => Promise<void>,
): Promise<void> {
  if (!mobile) {
    await page.keyboard.down('KeyW');
    try {
      await during();
    } finally {
      await page.keyboard.up('KeyW');
    }
    return;
  }

  const stick = page.locator('#touch-stick');
  await expect(stick).toBeVisible();
  const box = await stick.boundingBox();
  expect(box, 'touch stick must have a bounding box').not.toBeNull();
  if (!box) return;

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    // Deflect to the top of the pad: full forward on the virtual stick.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.05, { steps: 6 });
    await during();
  } finally {
    await page.mouse.up();
  }
}

test('renders a nonblank interactive game canvas', async ({ page }, testInfo) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page.locator('#game-canvas')).toBeVisible();
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);
  // The opening cinematic (systems/IntroSequence.ts) holds a dark curtain over
  // the canvas for its first seconds, and an element screenshot composites the
  // DOM above it — so sampling now would photograph the curtain and read as a
  // blank canvas. End it exactly as a tap on the screen does.
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__?.skipIntro());
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.intro?.active === false);

  const sample = await sampleCanvas(page);
  expect(sample, JSON.stringify(sample)).toMatchObject({ ok: true });

  const before = await readPlayerZ(page);

  // Hold the input for the WHOLE wait instead of pressing for a fixed 450 ms and
  // asserting afterwards. Game time is frame-coupled — `Loop` clamps delta to
  // 0.05 s — so a fixed wall-clock press asserts on frame rate as much as on input
  // handling. Measured on the CPU rasterizer this suite used to run: 1 fps, so a
  // 450 ms press advanced ~0.05 s of game time and moved the player 0.02 units,
  // and no amount of later polling could recover it because the key was already
  // released and the character had decelerated to a stop.
  let moved = before;
  await holdMoveForward(page, testInfo.project.name.includes('mobile'), async () => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      moved = await readPlayerZ(page);
      if (moved < before - 0.3) return;
      await page.waitForTimeout(100);
    }
  });

  expect(moved, `player z ${moved} should be < ${before - 0.3} after holding forward`).toBeLessThan(
    before - 0.3,
  );

  const screenshot = await page.screenshot({ fullPage: true });
  await testInfo.attach(`${testInfo.project.name}-game`, {
    body: screenshot,
    contentType: 'image/png',
  });

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
