import { expect, test } from '@playwright/test';

import { WardrobeSystem } from '../src/systems/economy/WardrobeSystem';
import { COSTUMES_BY_ID } from '../src/systems/economy/catalogue';

/**
 * The wardrobe's rules, asserted in Node against the real classes rather than
 * through the canvas.
 *
 * Why not drive this through the page: every property here — a balance that
 * cannot go negative, a refund that is exactly the price, a save that survives
 * a catalogue edit — is a statement about the system's arithmetic, and reading
 * it back off a rendered rack would only tell us the UI managed to display it.
 * The 3D half is covered where it belongs, by the canvas inspector's draw-call
 * delta at `wardrobe-dressed` (docs/WARDROBE.md §8.6).
 *
 * `WardrobeSystem` builds real Three.js geometry on equip; none of it needs a
 * GL context, so a rig-less system exercises every code path except the one
 * that parents nodes to a socket.
 */

/**
 * `save`/`load` reach for `localStorage` directly and swallow the failure, so
 * without this every persistence test would pass by doing nothing at all.
 */
function stubStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
    },
  });
}

function clearStorage(): void {
  try {
    localStorage.clear();
  } catch {
    /* not stubbed in this test */
  }
}

const price = (id: string): number => {
  const piece = COSTUMES_BY_ID.get(id);
  expect(piece, `${id} must exist in the catalogue`).toBeDefined();
  return piece!.price;
};

test.describe('wardrobe', () => {
  test.beforeEach(() => {
    stubStorage();
    clearStorage();
  });

  test('spending can never push the balance below zero', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(10, 'task');

    // star-wand is 12; she has 10. The buy must fail whole — no partial state.
    expect(wardrobe.buy('star-wand')).toBe(false);
    expect(wardrobe.petals).toBe(10);
    expect(wardrobe.wallet.spend(11)).toBe(false);
    expect(wardrobe.petals).toBe(10);

    // Exact change is allowed, and lands on zero rather than under it.
    wardrobe.earn(2, 'task');
    expect(wardrobe.buy('star-wand')).toBe(true);
    expect(wardrobe.petals).toBe(0);
    expect(wardrobe.wallet.spend(1)).toBe(false);
    expect(wardrobe.petals).toBe(0);
  });

  test('putting a piece back refunds exactly what it cost', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(200, 'task');
    const before = wardrobe.petals;

    for (const id of ['star-wand', 'rainbow-horn', 'cloud-wings']) {
      expect(wardrobe.buy(id)).toBe(true);
      expect(wardrobe.petals).toBe(before - price(id));
      expect(wardrobe.sell(id)).toBe(true);
      expect(wardrobe.petals).toBe(before);
    }

    // The free starter kit is not sellable — she cannot lose it for Petals.
    expect(wardrobe.sell('sun-hat')).toBe(false);
    expect(wardrobe.petals).toBe(before);
  });

  test('a worn piece comes off when it is put back', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(60, 'task');
    wardrobe.buy('star-wand');
    wardrobe.toggle('star-wand');
    expect(wardrobe.outfit.get('hand')).toBe('star-wand');

    wardrobe.sell('star-wand');
    expect(wardrobe.outfit.has('hand')).toBe(false);
  });

  test('a full seven-socket wardrobe round-trips through save and load', () => {
    const outfit = [
      'sun-hat',
      'round-specs',
      'petal-scarf',
      'fiesta-sash',
      'cloud-wings',
      'star-wand',
      'jelly-boots',
    ];

    const first = new WardrobeSystem();
    first.earn(500, 'task');
    for (const id of outfit) {
      if (!first.rack().find((entry) => entry.piece.id === id)?.owned) first.buy(id);
      first.toggle(id);
    }
    first.setColourway('sun-hat', 2);
    first.setColourway('cloud-wings', 1);
    expect(first.outfit.size).toBe(7);

    // A second system reads the same storage the first one just wrote.
    const restored = new WardrobeSystem();
    expect(restored.petals).toBe(first.petals);
    expect([...restored.outfit.entries()].sort()).toEqual([...first.outfit.entries()].sort());
    expect(restored.rack().find((e) => e.piece.id === 'sun-hat')?.colourway).toBe(2);
    expect(restored.rack().find((e) => e.piece.id === 'cloud-wings')?.colourway).toBe(1);
  });

  test('a save survives a piece disappearing from the catalogue', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(100, 'task');
    wardrobe.buy('star-wand');
    wardrobe.toggle('star-wand');
    wardrobe.toggle('sun-hat');

    // Simulate a catalogue edit: rewrite the blob with ids that no longer exist.
    const blob = JSON.parse(localStorage.getItem('bubu-dudu:wardrobe')!);
    blob.owned['retired-piece'] = true;
    blob.colour['retired-piece'] = 3;
    blob.worn.hand = 'retired-piece';
    localStorage.setItem('bubu-dudu:wardrobe', JSON.stringify(blob));

    const restored = new WardrobeSystem();
    expect(restored.petals).toBe(wardrobe.petals);
    // The unknown id cleared its own socket and nothing else.
    expect(restored.outfit.has('hand')).toBe(false);
    expect(restored.outfit.get('head')).toBe('sun-hat');
  });

  test('a job uniform is hidden until its job exists, then appears', () => {
    const wardrobe = new WardrobeSystem();
    const onRack = () => wardrobe.rack().some((entry) => entry.piece.id === 'cooks-apron');

    expect(onRack()).toBe(false);
    // A hidden piece cannot be bought or worn by id either.
    expect(wardrobe.buy('cooks-apron')).toBe(false);
    wardrobe.toggle('cooks-apron');
    expect(wardrobe.outfit.has('front')).toBe(false);

    wardrobe.registerGrantSource('job:cocinera');
    expect(onRack()).toBe(true);
    // Granted, never bought: it is earned by working the shift, not by paying.
    expect(wardrobe.rack().find((e) => e.piece.id === 'cooks-apron')?.sellable).toBe(false);
    expect(wardrobe.buy('cooks-apron')).toBe(false);
  });

  test('a sticker piece is buyable until the Sticker Book exists, then gated', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(200, 'task');

    // No Sticker Book yet: it falls back to an ordinary purchase (§5).
    expect(wardrobe.rack().some((e) => e.piece.id === 'star-cape')).toBe(true);
    expect(wardrobe.buy('star-cape')).toBe(true);
    expect(wardrobe.sell('star-cape')).toBe(true);

    // Once a provider registers, paying is no longer the way in.
    wardrobe.registerStickerProvider(() => false);
    expect(wardrobe.buy('star-cape')).toBe(false);
    expect(wardrobe.rack().some((e) => e.piece.id === 'star-cape')).toBe(true);
  });

  test('surprise me is reproducible for a seed and tap count', () => {
    const outfits = (seed: number, taps: number): string[][] => {
      clearStorage();
      const wardrobe = new WardrobeSystem({ seed });
      wardrobe.earn(500, 'task');
      for (const id of ['rainbow-horn', 'round-specs', 'star-wand', 'sparkle-boots']) {
        wardrobe.buy(id);
      }
      const seen: string[][] = [];
      for (let i = 0; i < taps; i += 1) {
        wardrobe.surpriseMe();
        seen.push([...wardrobe.outfit.entries()].sort().flat());
      }
      return seen;
    };

    expect(outfits(7, 4)).toEqual(outfits(7, 4));
    // A different seed must actually shuffle differently, or "reproducible"
    // would be satisfied by a constant.
    expect(outfits(7, 4)).not.toEqual(outfits(99, 4));
    // Only owned pieces are ever picked — no teasing with what she cannot have.
    for (const outfit of outfits(7, 4)) {
      for (const id of outfit) {
        const piece = COSTUMES_BY_ID.get(id);
        if (piece) expect(piece.price === 0 || piece.unlock.kind === 'buy').toBe(true);
      }
    }
  });

  /**
   * The bug this exists to stop: `surpriseMe` only ever drew from owned pieces
   * and always filled every socket it could, so at first launch — one piece in
   * each of four sockets and nothing else owned — it had exactly ONE possible
   * outcome. A five-year-old taps the big lilac button ten times and nothing
   * ever happens. Leaving a socket empty is now a valid roll.
   */
  test('surprise me still varies for a brand-new player who owns four pieces', () => {
    clearStorage();
    const wardrobe = new WardrobeSystem({ seed: 3 });
    const seen = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      wardrobe.surpriseMe();
      seen.add([...wardrobe.outfit.entries()].sort().flat().join(','));
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  test('leaving the rack reverts previews but keeps what she owns', () => {
    const wardrobe = new WardrobeSystem();
    wardrobe.earn(12, 'task');
    wardrobe.buy('star-wand');

    wardrobe.toggle('star-wand'); // owned
    wardrobe.toggle('rainbow-horn'); // preview only — she cannot afford it
    expect(wardrobe.outfit.size).toBe(2);

    wardrobe.revertPreviews();
    expect(wardrobe.outfit.get('hand')).toBe('star-wand');
    expect(wardrobe.outfit.has('head')).toBe(false);
  });

  /**
   * `toggle()` saves immediately, so a try-on used to be written to disk and
   * re-applied on the next boot — she woke up wearing 60-Bearo wings she had
   * never bought, while the rack went on showing a price tag for them.
   */
  test('a piece she is only trying on is not saved', () => {
    clearStorage();
    const wardrobe = new WardrobeSystem();
    wardrobe.toggle('jelly-boots'); // free, owned from the start
    wardrobe.toggle('rainbow-horn'); // preview only — never bought
    expect(wardrobe.outfit.get('head')).toBe('rainbow-horn');

    const reloaded = new WardrobeSystem();
    expect(reloaded.outfit.has('head')).toBe(false);
    expect(reloaded.outfit.get('feet')).toBe('jelly-boots');
  });

  test('the daily gift is once per day, with no streak to break', () => {
    const wardrobe = new WardrobeSystem();
    expect(wardrobe.claimDailyGift('2026-08-14')).toBe(5);
    expect(wardrobe.claimDailyGift('2026-08-14')).toBe(0);
    expect(wardrobe.petals).toBe(5);

    // Skipping days costs nothing — the next visit pays the same 5.
    expect(wardrobe.claimDailyGift('2026-09-01')).toBe(5);
    expect(wardrobe.petals).toBe(10);
  });
});
