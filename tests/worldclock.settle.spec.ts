import { test } from '@playwright/test';

/**
 * Does the hour actually CHANGE THE TOWN, or does it just plumb a number?
 *
 * `Npc.scheduledActivity(hour)` has been called with 12 for the whole life of the
 * project. At 03:00 every authored schedule says `sit` at `home`; at 12:00 they
 * say `work`/`roam`. But an agent only re-reads its schedule when it arrives or
 * its activity timer expires, so the town takes a while to converge — a 4-second
 * sample catches everyone mid-transit and shows nothing. This settles properly.
 */
test('the town settles differently at 03:00 than at 12:00', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('http://127.0.0.1:5191/');
  await page.waitForFunction(
    () => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true,
    undefined,
    { timeout: 60_000 },
  );

  const sample = async (hour: number) => {
    await page.evaluate((h) => window.__THREE_GAME_TEST_HOOKS__!.setHour(h), hour);
    await page.waitForTimeout(50_000);
    return page.evaluate(() => {
      const census = window.__THREE_GAME_TEST_HOOKS__!.npcCensus();
      const tally: Record<string, number> = {};
      let stationary = 0;
      for (const n of census) {
        tally[n.activity] = (tally[n.activity] ?? 0) + 1;
        if (n.speed < 0.05) stationary += 1;
      }
      return {
        hour: window.__THREE_GAME_DIAGNOSTICS__!.clock.hour.toFixed(2),
        phase: window.__THREE_GAME_DIAGNOSTICS__!.clock.phase,
        population: census.length,
        stationary,
        tally,
      };
    });
  };

  console.log('night  ->', JSON.stringify(await sample(3)));
  console.log('midday ->', JSON.stringify(await sample(12)));
  console.log('night  ->', JSON.stringify(await sample(2)));
});
