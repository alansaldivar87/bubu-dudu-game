import { expect, test } from '@playwright/test';

/**
 * The tallest lip a walking capsule can climb: `PLAYER_MOTOR.stepHeight` in
 * [src/physics/CharacterController.ts]. Duplicated rather than imported because
 * this spec runs against the built page, not the module graph — if the motor
 * ever gets a taller step, this number moves with it and the test gets easier,
 * which is the correct direction for a floor.
 */
const STEP_HEIGHT = 0.35;

/**
 * Every shop in town opens.
 *
 * This is the spec for a bug that is invisible from everywhere except inside the
 * player's feet. A venue whose floor sits more than one step above the ground at
 * its own door is **sealed**: you walk at it, you stop, and nothing on screen
 * says why — no locked-door sound, no message, not even a visible obstacle,
 * because the thing in your way is a 40 cm cliff hidden under a doorway. It
 * looks exactly like a shop you are allowed to enter. Cloudcup Cafe was in that
 * state for as long as the district has had hills on it, and the fault only
 * surfaced when a grading pass started publishing the number.
 *
 * Three assertions, because the fix has three ways to rot:
 *
 * - `doorStep` is the worst SINGLE riser on the way in, floor to pavement, over
 *   every venue. Not the total climb — a metre split into four treads is a walk
 *   in, a single 0.4 lip is a locked door.
 * - `stoopTreads` counts the treads registered with the broadphase as walkable
 *   floor. One per venue is the threshold, which everybody gets; fewer than one
 *   each means a door somewhere opens onto the bare strip of buried terrain
 *   between the room's slab and the world, which is a hole you fall into.
 * - `floorBuried` is the hill coming up through the floorboards. Zero, always;
 *   the lift that keeps it zero is what makes the stair necessary, so the two
 *   have to be read together or a fix for one quietly becomes the other's bug.
 */
test('every venue door is one step off the pavement, and every floor is above the hill', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  await expect(page.locator('#game-canvas')).toBeVisible();
  // The measurements are taken once, over every venue, while the city is built —
  // so this waits for the city, not for the player to walk anywhere near a door.
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.world?.ready === true);

  const entry = await page.evaluate(() => {
    const { interiors, city } = window.__THREE_GAME_DIAGNOSTICS__!.world!;
    // `ready` is true, so both of these exist. Thrown rather than silently
    // defaulted: a spec that measures a missing diagnostic as 0 passes forever.
    if (!interiors || !city) throw new Error('world is ready but published no city/interiors');
    return {
      doorStep: interiors.doorStep,
      doorStepAt: interiors.doorStepAt,
      floorBuried: interiors.floorBuried,
      floorBuriedAt: interiors.floorBuriedAt,
      stoopTreads: city.stoopTreads,
      venuesPlaced: city.venuesPlaced,
    };
  });

  expect(
    entry.doorStep,
    `${entry.doorStepAt} has a ${entry.doorStep.toFixed(3)} m lip at its door; the motor climbs ${STEP_HEIGHT}`,
  ).toBeLessThanOrEqual(STEP_HEIGHT);
  expect(
    entry.stoopTreads,
    `${entry.stoopTreads} treads for ${entry.venuesPlaced} venues: a door is missing its threshold`,
  ).toBeGreaterThanOrEqual(entry.venuesPlaced);
  expect(
    entry.floorBuried,
    `terrain stands ${entry.floorBuried.toFixed(3)} m through the floor at ${entry.floorBuriedAt}`,
  ).toBe(0);
  expect(consoleErrors).toEqual([]);
});
