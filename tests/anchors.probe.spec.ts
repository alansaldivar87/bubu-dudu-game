import { expect, test } from '@playwright/test';

/**
 * Scratch probe for AnchorIndex — NOT a repo test.
 *
 * The failure this exists to catch is the invisible one: a registry that is
 * wired, allocated and reporting a healthy anchor count while `query('social')`
 * returns 0 forever because `'social'` is not an `AnchorPoint['kind']`. A count
 * alone proves nothing, so this asserts the QUERY the director actually makes.
 */
test('anchor index', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto('http://127.0.0.1:5191/');
  await page.waitForFunction(
    () => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true,
    undefined,
    { timeout: 60_000 },
  );

  const cold = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!.world!.anchors);
  console.log('at world.ready:', JSON.stringify(cold));
  expect(cold).not.toBeNull();
  expect(cold!.anchors).toBeGreaterThan(0);

  // 16:00, because NO schedule has a `social` destination at noon — `earlyTrade`
  // goes social at 15, `daytime` at 16, `school` at 14. Until the clock landed,
  // the town was permanently at noon, so `anchorNode` was not merely unwired: it
  // was unreachable. This is stage 1a paying for stage 1b.
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setHour(16));
  await page.waitForTimeout(30_000);
  const warm = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!.world!.anchors);
  console.log('after 30 s of town life:', JSON.stringify(warm));
  expect(warm!.queries).toBeGreaterThan(cold!.queries);
  expect(warm!.hits).toBeGreaterThan(0);

  console.log('console errors:', errors.length === 0 ? 'none' : errors.join(' | '));
  expect(errors).toEqual([]);
});
