/**
 * Petals — the game's only currency.
 *
 * [WARDROBE.md](../../../docs/WARDROBE.md) §4.3 fixes this surface at four
 * members and lists what must NOT be built here: transaction history, a second
 * currency, exchange rates, gifting or trading, purchase-confirmation logic
 * (that is UI), interest, decay, expiry, caps, daily reset timers, network
 * anything. Adding any of those is a design change, not an implementation
 * detail — this is a shop for a six-year-old.
 */

export type EarnReason =
  | 'sticker'
  | 'task'
  | 'firstVisit'
  | 'dailyGift'
  | 'collectible'
  | 'sellback';

/** Display clamp, so the HUD numeral is never more than four digits. */
export const PETAL_DISPLAY_MAX = 9999;

export class PetalWallet {
  private balance: number;

  constructor(initial = 0) {
    this.balance = Math.max(0, Math.floor(initial));
  }

  get petals(): number {
    return this.balance;
  }

  /** What the HUD renders. Not a cap on play — the whole catalogue is 468. */
  get displayPetals(): number {
    return Math.min(this.balance, PETAL_DISPLAY_MAX);
  }

  /**
   * Add Petals; returns the new balance. `reason` picks the celebration and
   * nothing else — it is deliberately not stored.
   */
  earn(amount: number, _reason: EarnReason): number {
    if (!Number.isFinite(amount) || amount <= 0) return this.balance;
    this.balance += Math.floor(amount);
    return this.balance;
  }

  /**
   * Set the balance outright. ONLY for loading a save and for the test hooks —
   * gameplay must go through `earn`/`spend` so no path can mint Petals.
   */
  restore(balance: number): void {
    this.balance = Number.isFinite(balance) ? Math.max(0, Math.floor(balance)) : 0;
  }

  canAfford(cost: number): boolean {
    return this.balance >= Math.max(0, Math.floor(cost));
  }

  /**
   * Atomic: deducts and returns true, or changes nothing and returns false.
   * Being one call is the point — no UI path can check-then-spend and race.
   */
  spend(cost: number): boolean {
    const price = Math.max(0, Math.floor(cost));
    if (this.balance < price) return false;
    this.balance -= price;
    return true;
  }
}
