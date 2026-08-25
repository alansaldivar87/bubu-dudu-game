import { expect, test } from '@playwright/test';

/**
 * How long the town is left running before the wildlife is judged.
 *
 * A rabbit ranges 12 m from home at 1.5 m/s and re-targets on a 2.5 s timer, so
 * the interesting failure — not "it spawned indoors" but "it walked in" — needs
 * several wander cycles to appear at all. Sampling at `world.ready` would test the
 * spawn gate and nothing else, and the spawn gate was never the hard half.
 */
const WANDER_SECONDS = 12;

/**
 * No wild animal is ever inside a building.
 *
 * Alan found butterflies and rabbits in the town hall. They had not glitched
 * through anything — the spawner asked the splat mask "is this grass?", the mask
 * said yes, and it was right: the ground under the town hall is still painted
 * grass, because the paint was laid before the building was. Every wildlife layer
 * in the game was choosing where to live from a map drawn before the town existed.
 * The identical mistake once grew meadow grass up through the floorboards.
 *
 * Two assertions, and the second is the one that will actually catch a regression:
 *
 * - `indoors` is the invariant: the worst number of butterflies or ground critters
 *   ever caught inside a footprint, high-water over the whole run. Zero, always.
 *   It is a high-water mark rather than a live count because anything found
 *   indoors is respawned in the same frame — a live count reads 0 one frame after
 *   a leak, and a spec reading it would only fail if it happened to sample the one
 *   bad frame.
 * - `spawnsBlocked + wanderBlocked` is the gate's work counter, and it must be
 *   non-zero. A gate that is deleted, or wired to an empty footprint registry,
 *   reports a perfectly clean `indoors: 0` — the animals are indoors, nothing is
 *   looking. Zero refusals in a town with two hundred buildings on it means the
 *   rule is not running, which is the exact failure this spec exists to survive.
 *
 * WORLD_STANDARDS §7.3.1; ART_BIBLE §10.3.
 */
test('no wild animal is ever inside a building', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  await expect(page.locator('#game-canvas')).toBeVisible();
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true);

  // Critters only exist near the player, and the player starts in town — which is
  // where the buildings are, so this is the vantage that matters. Let them wander.
  await page.waitForTimeout(WANDER_SECONDS * 1000);

  const wildlife = await page.evaluate(() => {
    const { critters, buildingFootprints } = window.__THREE_GAME_DIAGNOSTICS__!.world!;
    // Thrown rather than defaulted: a spec that measures a missing diagnostic as 0
    // passes forever, which is the failure mode this test is built to avoid.
    if (!critters) throw new Error('world is ready but published no critters');
    return {
      indoors: critters.indoors,
      spawnsBlocked: critters.spawnsBlocked,
      wanderBlocked: critters.wanderBlocked,
      alive: critters.alive,
      footprints: buildingFootprints,
    };
  });

  expect(
    wildlife.indoors,
    `${wildlife.indoors} wild animal(s) were caught inside a building`,
  ).toBe(0);
  expect(
    wildlife.spawnsBlocked + wildlife.wanderBlocked,
    `the indoor gate refused nothing across ${wildlife.footprints} building footprints ` +
      `and ${wildlife.alive} animals: it is not wired, and "indoors: 0" means nothing`,
  ).toBeGreaterThan(0);
  expect(consoleErrors).toEqual([]);
});
