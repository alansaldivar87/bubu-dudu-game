/**
 * The wardrobe: what she owns, what she is wearing, and what the rack offers.
 *
 * Normative spec: [WARDROBE.md](../../../docs/WARDROBE.md) §5 (unlock logic and
 * how it degrades before Jobs and the Sticker Book exist) and §6 (try-on, buy,
 * undo). Two rules from there drive most of this file:
 *
 * - **Try-on has no mode.** `toggle` equips a piece she does not own, live, on
 *   the real character. Closing the rack reverts only the *unowned* ones.
 * - **Undo is total.** Every bought piece sells back at the full listed price,
 *   which is the property that lets the confirm dialogue be deleted entirely.
 */
import { buildCostume, colourwayHex, CostumeNode } from '../../characters/CostumeBuilder';
import type { CharacterRig } from '../../characters/CharacterRig';
import { createSeededRandom } from '../../utils/random';
import {
  COSTUMES,
  COSTUMES_BY_ID,
  SOCKET_ORDER,
  type CostumePiece,
  type CostumeSocket,
} from './catalogue';
import { PetalWallet } from './PetalWallet';

const SAVE_KEY = 'bubu-dudu:wardrobe';

/** One row of the rack, everything the UI needs to draw a piece. */
export interface RackEntry {
  readonly piece: CostumePiece;
  readonly owned: boolean;
  readonly worn: boolean;
  readonly colourway: number;
  readonly affordable: boolean;
  /** Petals still needed; 0 when owned or affordable. */
  readonly shortfall: number;
  /** False for free and granted pieces — you cannot lose your starter kit or your uniform. */
  readonly sellable: boolean;
}

interface WardrobeSave {
  readonly v: 1;
  readonly petals: number;
  readonly owned: Readonly<Record<string, true>>;
  readonly colour: Readonly<Record<string, number>>;
  readonly worn: Readonly<Partial<Record<CostumeSocket, string>>>;
  /** ISO date of the last daily gift. A DATE, never a count — there is no streak. */
  readonly lastGiftDay?: string;
}

export interface WardrobeDiagnostics {
  petals: number;
  owned: number;
  worn: number;
  catalogue: number;
  forSale: number;
  meshes: number;
}

export class WardrobeSystem {
  readonly wallet: PetalWallet;

  private readonly rigs: CharacterRig[] = [];
  private readonly ownedIds = new Set<string>();
  private readonly colourIndex = new Map<string, number>();
  private readonly wornBySocket = new Map<CostumeSocket, string>();
  /** Live nodes per socket, so we can dispose exactly what we built. */
  private readonly nodes = new Map<CostumeSocket, CostumeNode[]>();
  private readonly grantSources = new Set<string>();
  private hasSticker: ((id: string) => boolean) | null = null;
  private readonly listeners = new Set<() => void>();
  private lastGiftDay: string | null = null;
  private shuffleCount = 0;
  private seed: number;

  constructor(options: { seed?: number; rig?: CharacterRig } = {}) {
    this.wallet = new PetalWallet(0);
    this.seed = options.seed ?? 1;
    if (options.rig) this.rigs.push(options.rig);
    // The four Sunny Day pieces are hers before she plays a single loop, so the
    // rack is never an empty room with price tags in it.
    for (const piece of COSTUMES) if (piece.unlock.kind === 'free') this.ownedIds.add(piece.id);
    this.load();
  }

  /** Dress this rig too. Costumes re-apply immediately so a late rig catches up. */
  addRig(rig: CharacterRig): void {
    if (this.rigs.includes(rig)) return;
    this.rigs.push(rig);
    this.reapply();
  }

  get petals(): number {
    return this.wallet.petals;
  }

  /** Re-seed "Surprise me" and reset its tap count — the `seed()` test hook. */
  setSeed(seed: number): void {
    this.seed = seed;
    this.shuffleCount = 0;
  }

  // --- Unlock gates (§5) ----------------------------------------------------

  /** Called by the Jobs layer when it lands. No catalogue edit needed. */
  registerGrantSource(id: string): void {
    if (this.grantSources.has(id)) return;
    this.grantSources.add(id);
    this.emit();
  }

  /** Called by the Sticker Book when it lands. Tightens the `sticker` gate. */
  registerStickerProvider(has: (id: string) => boolean): void {
    this.hasSticker = has;
    this.emit();
  }

  /**
   * Whether the rack offers a piece at all.
   *
   * A `granted` piece with no registered source is **hidden**: a greyed row
   * saying "finish a shift you cannot start" is dead UI and pure frustration.
   * A piece she already owns is always visible, however its gate later changes.
   */
  private offered(piece: CostumePiece): boolean {
    if (this.ownedIds.has(piece.id)) return true;
    if (piece.unlock.kind === 'granted') return this.grantSources.has(piece.unlock.by);
    return true;
  }

  /**
   * Whether a piece can be *acquired by paying*. With no Sticker Book
   * registered, a `sticker` piece falls back to an ordinary purchase at its
   * listed price rather than hiding three good pieces behind a system that
   * does not exist yet.
   */
  private purchasable(piece: CostumePiece): boolean {
    if (piece.unlock.kind === 'granted') return false;
    if (piece.unlock.kind === 'free') return false;
    if (piece.unlock.kind === 'sticker' && this.hasSticker) return false;
    return true;
  }

  private sellable(piece: CostumePiece): boolean {
    return this.ownedIds.has(piece.id) && this.purchasable(piece);
  }

  // --- Rack -----------------------------------------------------------------

  private entry(piece: CostumePiece): RackEntry {
    const owned = this.ownedIds.has(piece.id);
    const affordable = owned || this.wallet.canAfford(piece.price);
    return {
      piece,
      owned,
      worn: this.wornBySocket.get(piece.socket) === piece.id,
      colourway: this.colourIndex.get(piece.id) ?? 0,
      affordable,
      shortfall: affordable ? 0 : piece.price - this.wallet.petals,
      sellable: this.sellable(piece),
    };
  }

  rack(): readonly RackEntry[] {
    return COSTUMES.filter((piece) => this.offered(piece)).map((piece) => this.entry(piece));
  }

  entriesFor(socket: CostumeSocket): readonly RackEntry[] {
    return COSTUMES.filter((piece) => piece.socket === socket && this.offered(piece)).map((piece) =>
      this.entry(piece),
    );
  }

  swatchHex(pieceId: string, index: number): readonly [main: string, trim: string] {
    const piece = COSTUMES_BY_ID.get(pieceId);
    const colourway = piece?.colourways[index] ?? piece?.colourways[0];
    return colourway ? colourwayHex(colourway) : ['#ffffff', '#ffffff'];
  }

  // --- Wearing --------------------------------------------------------------

  /** Everything currently worn, socket -> piece id. */
  get outfit(): ReadonlyMap<CostumeSocket, string> {
    return this.wornBySocket;
  }

  /**
   * Equip a piece, or take it off if it is already on. Works on pieces she does
   * not own — that IS the preview (§6.1). Equipping a second piece on a socket
   * swaps silently: no modal, no "remove X first", ever.
   */
  toggle(pieceId: string): void {
    const piece = COSTUMES_BY_ID.get(pieceId);
    if (!piece || !this.offered(piece)) return;
    if (this.wornBySocket.get(piece.socket) === pieceId) {
      this.clearSocket(piece.socket);
      return;
    }
    this.apply(piece.socket, piece);
    // The two real geometry clashes (Fire Helmet, Bear Ear Hood vs the face).
    // Auto-removed to the tray with the same swap; re-tap to undo.
    for (const blocked of piece.blocks ?? []) this.apply(blocked, null);
    this.save();
    this.emit();
  }

  clearSocket(socket: CostumeSocket): void {
    if (!this.wornBySocket.has(socket)) return;
    this.apply(socket, null);
    this.save();
    this.emit();
  }

  setColourway(pieceId: string, index: number): void {
    const piece = COSTUMES_BY_ID.get(pieceId);
    if (!piece) return;
    const clamped = Math.max(0, Math.min(index, piece.colourways.length - 1));
    this.colourIndex.set(pieceId, clamped);
    // Recolour is a geometry rebuild of one small piece, not a material swap —
    // which is exactly what keeps the shared material shared (§2.3).
    if (this.wornBySocket.get(piece.socket) === pieceId) this.apply(piece.socket, piece);
    this.save();
    this.emit();
  }

  /** Push a piece (or nothing) onto every rig, disposing what it replaces. */
  private apply(socket: CostumeSocket, piece: CostumePiece | null): void {
    for (const node of this.nodes.get(socket) ?? []) node.dispose();
    this.nodes.delete(socket);

    if (!piece) {
      this.wornBySocket.delete(socket);
      for (const rig of this.rigs) rig.wear(socket, null);
      return;
    }

    const index = this.colourIndex.get(piece.id) ?? 0;
    const built: CostumeNode[] = [];
    for (const rig of this.rigs) {
      rig.wear(socket, (anchor) => {
        const node = buildCostume(piece, index, anchor.side);
        built.push(node);
        return node;
      });
    }
    this.nodes.set(socket, built);
    this.wornBySocket.set(socket, piece.id);
  }

  /** Rebuild everything worn — used when a rig joins late. */
  private reapply(): void {
    for (const [socket, pieceId] of [...this.wornBySocket]) {
      const piece = COSTUMES_BY_ID.get(pieceId);
      if (piece) this.apply(socket, piece);
    }
  }

  /**
   * Walking away from the rack: every unowned preview comes off, every owned
   * equip stays. Nothing is lost and nothing is bought by accident.
   */
  revertPreviews(): void {
    let changed = false;
    for (const [socket, pieceId] of [...this.wornBySocket]) {
      if (this.ownedIds.has(pieceId)) continue;
      this.apply(socket, null);
      changed = true;
    }
    if (changed) {
      this.save();
      this.emit();
    }
  }

  // --- Buying and putting back (§6.3, §6.5) ---------------------------------

  buy(pieceId: string): boolean {
    const piece = COSTUMES_BY_ID.get(pieceId);
    if (!piece || this.ownedIds.has(pieceId) || !this.purchasable(piece)) return false;
    if (!this.wallet.spend(piece.price)) return false;
    this.ownedIds.add(pieceId);
    this.save();
    this.emit();
    return true;
  }

  /** "Put it back" — full refund, always. Never called "sell" in the UI. */
  sell(pieceId: string): boolean {
    const piece = COSTUMES_BY_ID.get(pieceId);
    if (!piece || !this.sellable(piece)) return false;
    this.ownedIds.delete(pieceId);
    this.wallet.earn(piece.price, 'sellback');
    if (this.wornBySocket.get(piece.socket) === pieceId) this.apply(piece.socket, null);
    this.save();
    this.emit();
    return true;
  }

  earn(amount: number, reason: Parameters<PetalWallet['earn']>[1]): number {
    const balance = this.wallet.earn(amount, reason);
    this.save();
    this.emit();
    return balance;
  }

  /**
   * The daily visit gift: 5 Petals, once per calendar day. It stores a DATE,
   * not a count — there is no streak to display and none to break.
   * Returns what was granted (0 when today's gift is already claimed).
   */
  claimDailyGift(today: string): number {
    if (this.lastGiftDay === today) return 0;
    this.lastGiftDay = today;
    this.wallet.earn(5, 'dailyGift');
    this.save();
    this.emit();
    return 5;
  }

  /**
   * "Surprise me" — a random valid outfit from pieces she ALREADY OWNS, so it
   * can never tease her with something she cannot have. Seeded, so the same
   * seed and tap count give the same outfit and a test can assert on it.
   */
  surpriseMe(): void {
    this.shuffleCount += 1;
    const random = createSeededRandom(this.seed ^ this.shuffleCount);
    const blocked = new Set<CostumeSocket>();
    for (const socket of SOCKET_ORDER) {
      const options = COSTUMES.filter(
        (piece) => piece.socket === socket && this.ownedIds.has(piece.id),
      );
      // Roll for every socket regardless, so the sequence does not shift when
      // she owns one more hat — same seed, same taps, same outfit.
      const roll = random();
      if (blocked.has(socket) || options.length === 0) {
        this.apply(socket, null);
        continue;
      }
      // `options.length` is a real outcome meaning "wear nothing here". Without
      // it a new player gets ONE possible outfit — she owns exactly one piece in
      // each of four sockets, so every tap of a big lilac button produced an
      // identical result forever. Leaving a socket empty is a valid look and
      // costs nothing, and it takes first launch from 1 outcome to 2^4 = 16.
      const slot = Math.min(options.length, Math.floor(roll * (options.length + 1)));
      const pick = options[slot] ?? null;
      this.apply(socket, pick);
      if (!pick) continue;
      for (const b of pick.blocks ?? []) blocked.add(b);
    }
    for (const socket of blocked) this.apply(socket, null);
    this.save();
    this.emit();
  }

  // --- Change notification --------------------------------------------------

  onChange(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  // --- Save / load (§8.5) ---------------------------------------------------

  private save(): void {
    const owned: Record<string, true> = {};
    for (const id of this.ownedIds) owned[id] = true;
    const colour: Record<string, number> = {};
    for (const [id, index] of this.colourIndex) if (index !== 0) colour[id] = index;
    const worn: Partial<Record<CostumeSocket, string>> = {};
    // Owned pieces only. A try-on is reverted when she walks away from the rack
    // (§6.1), but `toggle()` saves immediately, so persisting an unowned preview
    // meant closing the tab kept it on her forever — while the rack went on
    // showing a price tag for the thing she was visibly wearing.
    for (const [socket, id] of this.wornBySocket) if (this.ownedIds.has(id)) worn[socket] = id;

    const blob: WardrobeSave = {
      v: 1,
      petals: this.wallet.petals,
      owned,
      colour,
      worn,
      ...(this.lastGiftDay ? { lastGiftDay: this.lastGiftDay } : {}),
    };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(blob));
    } catch {
      // Private-browsing or a full quota: play continues, progress just does
      // not persist. Same silent degradation as SettingsPanel.
    }
  }

  private load(): void {
    let blob: Partial<WardrobeSave> | null = null;
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      blob = raw ? (JSON.parse(raw) as Partial<WardrobeSave>) : null;
    } catch {
      blob = null;
    }
    if (!blob || blob.v !== 1) return;

    if (typeof blob.petals === 'number') this.wallet.restore(blob.petals);
    // Unknown ids are dropped silently: a catalogue edit must never wipe a save.
    for (const id of Object.keys(blob.owned ?? {})) {
      if (COSTUMES_BY_ID.has(id)) this.ownedIds.add(id);
    }
    for (const [id, index] of Object.entries(blob.colour ?? {})) {
      if (COSTUMES_BY_ID.has(id) && typeof index === 'number') this.colourIndex.set(id, index);
    }
    if (typeof blob.lastGiftDay === 'string') this.lastGiftDay = blob.lastGiftDay;
    for (const [socket, id] of Object.entries(blob.worn ?? {})) {
      const piece = id ? COSTUMES_BY_ID.get(id) : undefined;
      // An unknown id clears that socket only.
      if (piece && piece.socket === socket) this.apply(piece.socket, piece);
    }
  }

  /** Wipe to a first-launch wardrobe. Used by the `setState` test hooks. */
  reset(petals = 0): void {
    for (const socket of [...this.wornBySocket.keys()]) this.apply(socket, null);
    this.ownedIds.clear();
    this.colourIndex.clear();
    this.lastGiftDay = null;
    this.shuffleCount = 0;
    for (const piece of COSTUMES) if (piece.unlock.kind === 'free') this.ownedIds.add(piece.id);
    this.wallet.restore(petals);
    this.save();
    this.emit();
  }

  /** Force a deterministic outfit. Used by `wardrobe-dressed`. */
  setOutfit(pieceIds: readonly string[]): void {
    for (const socket of [...this.wornBySocket.keys()]) this.apply(socket, null);
    for (const id of pieceIds) {
      const piece = COSTUMES_BY_ID.get(id);
      if (piece) this.apply(piece.socket, piece);
    }
    this.save();
    this.emit();
  }

  diagnostics(): WardrobeDiagnostics {
    let meshes = 0;
    for (const nodes of this.nodes.values()) for (const node of nodes) meshes += node.meshCount;
    return {
      petals: this.wallet.petals,
      owned: this.ownedIds.size,
      worn: this.wornBySocket.size,
      catalogue: COSTUMES.length,
      forSale: COSTUMES.filter((piece) => this.offered(piece)).length,
      meshes,
    };
  }

  dispose(): void {
    for (const nodes of this.nodes.values()) for (const node of nodes) node.dispose();
    this.nodes.clear();
    this.listeners.clear();
    this.rigs.length = 0;
  }
}
