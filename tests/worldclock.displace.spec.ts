import { test } from '@playwright/test';

/**
 * The activity tally is hour-invariant. Is that because the hour isn't landing,
 * or because the brain can't act on it? Measure the schedule's REAL output —
 * where people end up standing — against a same-hour control.
 *
 * control  = settle at 12, wait, settle at 12 again  -> baseline churn
 * treatment = settle at 12, wait, settle at 3        -> churn + schedule change
 * If treatment ~= control, the hour changes nothing.
 */
test('displacement: does the hour move anyone?', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('http://127.0.0.1:5191/');
  await page.waitForFunction(
    () => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true,
    undefined,
    { timeout: 60_000 },
  );

  const snap = () =>
    page.evaluate(() => ({
      hour: window.__THREE_GAME_DIAGNOSTICS__!.clock.hour,
      pos: window.__THREE_GAME_TEST_HOOKS__!.npcCensus().map((n) => [n.x, n.z] as const),
      frozenSolid: window
        .__THREE_GAME_TEST_HOOKS__!.npcCensus()
        .filter((n) => n.activity === 'idle' && n.speed < 0.01).length,
    }));

  const spread = (a: readonly (readonly [number, number])[], b: readonly (readonly [number, number])[]) => {
    let moved = 0;
    let total = 0;
    for (let i = 0; i < a.length; i += 1) {
      const d = Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
      total += d;
      if (d > 2) moved += 1;
    }
    return { meanMove: (total / a.length).toFixed(2), movedOver2u: moved };
  };

  const settle = async (hour: number, seconds: number) => {
    await page.evaluate((h) => window.__THREE_GAME_TEST_HOOKS__!.setHour(h), hour);
    await page.waitForTimeout(seconds * 1000);
    return snap();
  };

  const base = await settle(12, 50);
  const control = await settle(12, 50);
  const night = await settle(3, 50);

  console.log(`stuck-idle (speed<0.01): base ${base.frozenSolid} | control ${control.frozenSolid} | night ${night.frozenSolid} of ${base.pos.length}`);
  console.log('control  12 -> 12:', JSON.stringify(spread(base.pos, control.pos)));
  console.log('treatment 12 -> 3:', JSON.stringify(spread(control.pos, night.pos)));
});
