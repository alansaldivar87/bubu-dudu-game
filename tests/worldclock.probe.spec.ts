import { expect, test } from '@playwright/test';

/**
 * Scratch probe for the WorldClock landing — NOT a repo test. Proves the hour is
 * real (it advances, it lands where `setHour` puts it, reduced motion latches
 * rather than rewinds) and that it actually reaches `NpcDirector`, which has read
 * `ctx.hour ?? 12` since it was written and never once seen a different value.
 */
test('world clock', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  // Absolute: the config's baseURL is 5188, which in this session is another
  // checkout entirely. 5191 is this worktree's server.
  await page.goto('http://127.0.0.1:5191/');
  await page.waitForFunction(
    () => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true,
    undefined,
    { timeout: 60_000 },
  );

  const clock = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!.clock);

  console.log('cold boot:', JSON.stringify(await clock()));

  // 1. It advances, at 1 game hour per 60 real seconds.
  const before = (await clock()).hour;
  await page.waitForTimeout(6000);
  const after = (await clock()).hour;
  console.log(`drift over ~6 s: ${(after - before).toFixed(4)} h (expect ~0.10)`);
  expect(after).toBeGreaterThan(before);

  // 2. setHour lands exactly and keeps the day index.
  for (const hour of [8.5, 2, 23.75]) {
    await page.evaluate((h) => window.__THREE_GAME_TEST_HOOKS__!.setHour(h), hour);
    console.log(`setHour(${hour}) ->`, JSON.stringify(await clock()));
  }

  // 3. Out of range THROWS. A clamping setter would make a typo look plausible.
  const guard = await page.evaluate(() =>
    [-1, 24.5, NaN].map((v) => {
      try {
        window.__THREE_GAME_TEST_HOOKS__!.setHour(v);
        return `${String(v)} -> NO THROW (bug)`;
      } catch (e) {
        return `${String(v)} -> throws`;
      }
    }),
  );
  console.log('range guard:', guard.join(' | '));
  expect(guard.every((g) => g.includes('throws'))).toBe(true);

  // 4. Reduced motion LATCHES the hour. This is the whole reason the clock reads
  //    `Game.elapsed` and not `animElapsed`.
  await page.evaluate(() => {
    window.__THREE_GAME_TEST_HOOKS__!.setHour(19.25);
    window.__THREE_GAME_TEST_HOOKS__!.setReducedMotion(true);
  });
  const latched = await clock();
  await page.waitForTimeout(3000);
  const stillLatched = await clock();
  console.log('frozen at:', JSON.stringify(latched), '-> 3 s later:', JSON.stringify(stillLatched));
  expect(stillLatched.hour).toBeCloseTo(19.25, 5);
  expect(stillLatched.frozen).toBe(true);

  // 5. Thawing resumes from the latched hour, it does not snap back to noon.
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setReducedMotion(false));
  const thawed = await clock();
  console.log('after thaw:', JSON.stringify(thawed));
  expect(thawed.hour).toBeGreaterThanOrEqual(19.25);
  expect(thawed.hour).toBeLessThan(19.35);

  // 6. The hour reaches the crowd. Same seed, same town, three different hours:
  //    if the schedules in Npc.ts were still resolving to noon these would match.
  for (const hour of [3, 12, 19]) {
    await page.evaluate((h) => window.__THREE_GAME_TEST_HOOKS__!.setHour(h), hour);
    await page.waitForTimeout(4000);
    const tally = await page.evaluate(() => {
      const t: Record<string, number> = {};
      for (const n of window.__THREE_GAME_TEST_HOOKS__!.npcCensus()) {
        t[n.activity] = (t[n.activity] ?? 0) + 1;
      }
      return t;
    });
    console.log(`hour ${hour}: ${JSON.stringify(tally)}`);
  }

  console.log('console errors:', errors.length === 0 ? 'none' : errors.join(' | '));
  expect(errors).toEqual([]);
});
