import { expect, test } from '@playwright/test';

/**
 * Nobody stands in the road.
 *
 * This is a SIMULATION assertion, not a visual one, which is why it does not
 * live in visual.spec.ts: the bug it guards is invisible in a screenshot (the
 * offender is usually off-camera) and it is a property of the whole population,
 * not of the handful of agents that survived the LOD cull this frame.
 *
 * The three surfaces below are the ones a pedestrian may legitimately occupy at
 * rest. Everything else in `surfaceAt`'s vocabulary -- travel, parking,
 * shoulder, median, gutter, curb -- is carriageway.
 */
const RESTABLE = new Set(['sidewalk', 'verge', 'offroad']);

/**
 * ...on a road that HAS a footway. A service alley (ROAD_AND_ZONING §D.3) is a
 * **shared surface**: 6.40 of carriageway with no kerb, no markings and a 3.5
 * m/s limit, where the pedestrian has priority and a delivery van creeps. Its
 * whole width reads as `travel`, so the band test above convicts every
 * townsperson who is doing exactly what the alley was built for.
 *
 * This is not the band test being relaxed — it is the band test being told
 * which roads it applies to. Standing in a street, arterial or highway travel
 * lane is still a failure, which is the bug this spec exists to catch.
 */
const SHARED_SURFACE = new Set(['lane']);

/**
 * Below this an NPC is not walking, it is standing. Deliberately above zero:
 * `decelerate` eases to a halt over ~5 cm rather than snapping, so an agent
 * legitimately mid-stop passes through small speeds for a frame or two.
 */
const STANDING_SPEED = 0.15;

test('no townsperson ever stands still on a carriageway', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  await expect(page.locator('#game-canvas')).toBeVisible();
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);
  await page.waitForFunction(
    () => (window.__THREE_GAME_TEST_HOOKS__?.npcCensus()?.length ?? 0) > 0,
  );

  // Sampled over time rather than once: the failure is a state an agent ENTERS
  // (a destination that landed in a traffic lane, a red light caught mid-street),
  // so a single frame right after load would miss almost all of it. On the
  // pre-fix build this window caught up to 15 offenders in one sample.
  const offenders = await page.evaluate(
    async ([restable, shared, standingSpeed]) => {
      const hooks = window.__THREE_GAME_TEST_HOOKS__;
      const safe = new Set(restable as string[]);
      const sharedSurface = new Set(shared as string[]);
      const found: unknown[] = [];
      for (let sample = 0; sample < 60; sample += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        for (const npc of hooks!.npcCensus()) {
          if (safe.has(npc.surface)) continue;
          if (sharedSurface.has(npc.road)) continue;
          if (npc.speed >= (standingSpeed as number)) continue;
          if (found.length < 10) found.push(npc);
        }
      }
      return found;
    },
    [[...RESTABLE], [...SHARED_SURFACE], STANDING_SPEED] as const,
  );

  expect(offenders, `townsfolk standing on a carriageway: ${JSON.stringify(offenders)}`).toEqual(
    [],
  );
  expect(consoleErrors).toEqual([]);
});
