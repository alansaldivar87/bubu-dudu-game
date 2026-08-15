import { expect, test } from '@playwright/test';

/**
 * The player-facing UI, asserted the way the player meets it: sizes and gaps of
 * real controls, then the three states the revamp added (running, settings
 * open, out of hearts).
 *
 * Why measurements and not a screenshot diff: the thing that actually breaks a
 * five-year-old's game is a 30 px button or two controls stacked on top of each
 * other at one viewport, and a pixel baseline flags every harmless colour tweak
 * while sailing past an overlap that only shows up on a narrow phone.
 */

const MIN_TOUCH = 44; // WCAG 2.5.5 floor. The primary verbs are deliberately far above it.

type Box = { x: number; y: number; w: number; h: number };

async function boxOf(page: import('@playwright/test').Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).boundingBox();
  expect(box, `${selector} must be laid out`).not.toBeNull();
  return { x: box!.x, y: box!.y, w: box!.width, h: box!.height };
}

/**
 * Separation between two controls, measured between their inscribed circles.
 *
 * Bounding-box intersection is the wrong test for this layout: the face buttons
 * sit in a diamond, so a big round button's SQUARE box clips the corner of its
 * neighbour's while the two circles are still ~18 px apart and no thumb could
 * ever hit both. Negative means the pressable shapes really do intersect.
 */
function gap(a: Box, b: Box): number {
  const ra = Math.min(a.w, a.h) / 2;
  const rb = Math.min(b.w, b.h) / 2;
  const dx = a.x + a.w / 2 - (b.x + b.w / 2);
  const dy = a.y + a.h / 2 - (b.y + b.h / 2);
  return Math.hypot(dx, dy) - ra - rb;
}

async function bootstrap(page: import('@playwright/test').Page): Promise<string[]> {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#game-canvas')).toBeVisible();
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);
  // Every UI probe below measures the played game, not the opening cinematic:
  // end it the way a tap does before anything is asserted.
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__?.skipIntro());
  return consoleErrors;
}

test('controls are big enough to hit and never sit on top of each other', async ({ page }) => {
  const consoleErrors = await bootstrap(page);

  // Every control that is meant to be tapped. The Map button is deliberately
  // absent — it stays hidden until a map screen exists.
  const controls = [
    '#touch-stick',
    '#look-stick',
    '#action-run',
    '#action-jump',
    '#action-punch',
    '#action-wave',
    '#action-talk',
    '#btn-settings',
  ];

  const boxes: Record<string, Box> = {};
  for (const selector of controls) {
    const box = await boxOf(page, selector);
    boxes[selector] = box;
    expect(
      Math.min(box.w, box.h),
      `${selector} is ${Math.round(box.w)}x${Math.round(box.h)}, under the ${MIN_TOUCH}px floor`,
    ).toBeGreaterThanOrEqual(MIN_TOUCH);
  }

  for (let i = 0; i < controls.length; i += 1) {
    for (let j = i + 1; j < controls.length; j += 1) {
      const a = controls[i];
      const b = controls[j];
      expect(
        gap(boxes[a], boxes[b]),
        `${a} ${JSON.stringify(boxes[a])} and ${b} ${JSON.stringify(boxes[b])} intersect`,
      ).toBeGreaterThan(0);
    }
  }

  // And what is under the thumb is what the label promises. Geometry alone
  // cannot see a transparent panel lying across the buttons; this can.
  for (const [selector, box] of Object.entries(boxes)) {
    const hit = await page.evaluate(
      ([sel, x, y]) => {
        const target = document.querySelector(sel as string);
        const top = document.elementFromPoint(x as number, y as number);
        return Boolean(target && top && (target === top || target.contains(top)));
      },
      [selector, box.x + box.w / 2, box.y + box.h / 2] as const,
    );
    expect(hit, `a tap at the centre of ${selector} does not reach it`).toBe(true);
  }

  // Nothing may hang off the screen: a control half past the edge is a control
  // she cannot press, and on a phone it is also a scroll.
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  for (const [selector, box] of Object.entries(boxes)) {
    expect(box.x, `${selector} off the left edge`).toBeGreaterThanOrEqual(0);
    expect(box.y, `${selector} off the top edge`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.w, `${selector} off the right edge`).toBeLessThanOrEqual(viewport!.width);
    expect(box.y + box.h, `${selector} off the bottom edge`).toBeLessThanOrEqual(viewport!.height);
  }

  expect(consoleErrors).toEqual([]);
});

test('the vitals read out hearts, hugs and Bearo', async ({ page }) => {
  const consoleErrors = await bootstrap(page);

  await expect(page.locator('#hud-hearts .heart')).toHaveCount(5);
  await expect(page.locator('#hud-rescues .hug')).toHaveCount(3);
  await expect(page.locator('#coin-label')).toHaveText('Bearo');

  // Two hearts gone, one hug spent — the pips have to follow the state, not a
  // fixed markup blob.
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setHearts(3, 2));
  await expect(page.locator('#hud-hearts .heart.is-empty')).toHaveCount(2);
  await expect(page.locator('#hud-rescues .hug.is-spent')).toHaveCount(1);

  // Out of range throws rather than clamping (CLAUDE.md: no quiet hooks).
  const threw = await page.evaluate(() => {
    try {
      window.__THREE_GAME_TEST_HOOKS__!.setHearts(9);
      return false;
    } catch {
      return true;
    }
  });
  expect(threw, 'setHearts(9) must throw, not clamp').toBe(true);

  expect(consoleErrors).toEqual([]);
});

test('running dims the HUD, and running out of hearts hands the screen to the hug', async ({
  page,
}) => {
  const consoleErrors = await bootstrap(page);

  const dimmed = () =>
    page.evaluate(() => document.documentElement.classList.contains('hud-dimmed'));
  expect(await dimmed()).toBe(false);

  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setRunLatched(true));
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isRunning())).toBe(true);
  expect(await dimmed(), 'the HUD must recede while she is running').toBe(true);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setRunLatched(false));

  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('no-hearts'));
  await expect(page.locator('html')).toHaveClass(/is-down/);
  await expect(page.locator('#objective-text')).toHaveText('Wait for a hug!');
  // Controls fade out of the way of the moment, but the screen stays readable —
  // this is a hug, not a game over screen. The fade is a CSS transition
  // (--dim-in: 420ms), so poll instead of racing its first frame: WebKit
  // mobile still reports opacity 1 for a beat after is-down lands.
  const controlsOpacity = () =>
    page.evaluate(() =>
      Number(getComputedStyle(document.querySelector('#touch-controls')!).opacity),
    );
  await expect.poll(controlsOpacity).toBeLessThan(1);
  expect(await controlsOpacity()).toBeGreaterThan(0.2);

  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('active-play'));
  await expect(page.locator('html')).not.toHaveClass(/is-down/);

  expect(consoleErrors).toEqual([]);
});

test('the paw button opens settings, and settings pauses the world', async ({ page }) => {
  const consoleErrors = await bootstrap(page);

  await page.locator('#btn-settings').click();
  await expect(page.locator('#settings-root .set-scrim')).toHaveClass(/is-open/);
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isSettingsOpen())).toBe(true);

  // The world stops. Frames keep being drawn (the panel sits over a live
  // picture) but game time does not advance, so nothing can happen to her
  // while she is in the menu.
  const readElapsed = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!.elapsed);
  const readFrame = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!.frame);
  const elapsedBefore = await readElapsed();
  const frameBefore = await readFrame();
  await page.waitForTimeout(600);
  expect(await readElapsed(), 'game time must not advance while settings is open').toBe(
    elapsedBefore,
  );
  expect(await readFrame(), 'the scene must keep rendering behind the panel').toBeGreaterThan(
    frameBefore,
  );

  // Escape and the Play button both get her back out.
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isSettingsOpen())).toBe(false);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setSettingsOpen(true));
  await page.locator('.set-play').click();
  await expect(page.locator('#settings-root .set-scrim')).not.toHaveClass(/is-open/);

  const elapsedAfter = await readElapsed();
  await page.waitForTimeout(400);
  expect(await readElapsed(), 'the world must resume once the panel closes').toBeGreaterThan(
    elapsedAfter,
  );

  expect(consoleErrors).toEqual([]);
});

/**
 * Both tool buttons now have a screen behind them (systems/MapOverlay.ts and
 * systems/WardrobeUi.ts), so the old "stays hidden until it exists" assertion
 * has been inverted rather than deleted: the thing worth policing is that a
 * visible button really opens something, not that it is absent.
 */
test('every tool button opens the screen it promises', async ({ page }) => {
  const consoleErrors = await bootstrap(page);

  await expect(page.locator('#btn-map')).toBeVisible();
  await page.locator('#btn-map').click();
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isMapOpen())).toBe(true);
  await page.keyboard.press('Escape');

  await expect(page.locator('#btn-wardrobe')).toBeVisible();
  await page.locator('#btn-wardrobe').click();
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isWardrobeOpen())).toBe(true);
  // The three full-screen overlays are mutually exclusive — they must never stack.
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isMapOpen())).toBe(false);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.isWardrobeOpen())).toBe(false);

  expect(consoleErrors).toEqual([]);
});
