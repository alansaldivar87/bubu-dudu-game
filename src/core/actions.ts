import type { VoiceFlavor } from '../systems/VoiceBank';

/** Every verb the player can trigger from a button or a key. */
export type ActionId = 'run' | 'jump' | 'punch' | 'wave' | 'talk';

/**
 * Where a button sits in the gamepad layout. The face buttons form a diamond
 * around the camera stick the way a controller's do; `trigger` is the shoulder
 * row above it, for the one verb you HOLD rather than tap.
 */
export type ActionSlot = 'north' | 'west' | 'east' | 'south' | 'trigger';

export type ActionSpec = {
  id: ActionId;
  /** Printed inside the button. Keep it to one short word — the player is 5–9. */
  label: string;
  /** Big glyph, the part a pre-reader actually navigates by. */
  icon: string;
  /** Printed on the keycap. Short enough to fit: SPC, SHF, J, V, T. */
  keyLabel: string;
  /** Spoken by the screen reader and used as the title tooltip. */
  description: string;
  /** `KeyboardEvent.code` values that fire it. */
  codes: readonly string[];
  slot: ActionSlot;
  /** True for verbs that are held (run) rather than tapped. */
  hold: boolean;
  /**
   * Touch behaviour: `true` means the on-screen button TOGGLES (tap on, tap
   * off) instead of needing a sustained press. Keyboard is unaffected — Shift
   * stays momentary. A five-year-old cannot hold one thumb still on a trigger
   * while steering with the other, so a hold-only run is a control she
   * effectively does not have.
   */
  latch?: boolean;
  /** How Bubu babbles when this fires (§11: babble, never words). */
  voice: VoiceFlavor;
};

/**
 * THE binding table. Keyboard mapping, on-screen button, keycap legend and
 * layout slot all come from this one row per action, so the key printed in the
 * circle is by construction the key that is bound — the previous split between
 * `index.html` markup and the controller's hard-coded `KeyJ` could drift, and
 * a legend that lies to a six-year-old is worse than no legend.
 *
 * Camera keys (Q/E/R/F) and movement (WASD/arrows) are read as axes, not
 * actions, and stay in `InputController.readLook`/`readMovement`.
 */
export const ACTIONS: readonly ActionSpec[] = [
  {
    id: 'run',
    label: 'Run',
    icon: '💨',
    keyLabel: 'SHIFT',
    // The screen reader speaks this and the tooltip shows it, so it has to
    // describe how running ACTUALLY works now — primarily the stick, with the
    // pill as the latch fallback. "Hold to run" would leave the one player most
    // dependent on this string reaching for a control that no longer behaves
    // that way on touch.
    description: 'Tap to run. Or push the move stick all the way',
    codes: ['ShiftLeft', 'ShiftRight'],
    slot: 'trigger',
    hold: true,
    latch: true,
    voice: 'happy',
  },
  {
    id: 'jump',
    label: 'Jump',
    icon: '⬆️',
    keyLabel: 'SPACE',
    description: 'Jump — press again in the air to backflip',
    codes: ['Space'],
    slot: 'south',
    hold: false,
    voice: 'effort',
  },
  {
    id: 'punch',
    label: 'Hit',
    icon: '👊',
    keyLabel: 'J',
    description: 'Swing at trees and breakables',
    codes: ['KeyJ'],
    slot: 'west',
    hold: false,
    voice: 'effort',
  },
  {
    id: 'wave',
    label: 'Wave',
    icon: '👋',
    keyLabel: 'V',
    description: 'Wave hello',
    codes: ['KeyV'],
    slot: 'north',
    hold: false,
    voice: 'happy',
  },
  {
    id: 'talk',
    label: 'Talk',
    icon: '💬',
    keyLabel: 'T',
    description: 'Babble at whoever is listening',
    codes: ['KeyT'],
    slot: 'east',
    hold: false,
    voice: 'chirp',
  },
];

export const ACTION_BY_ID: ReadonlyMap<ActionId, ActionSpec> = new Map(
  ACTIONS.map((action) => [action.id, action]),
);

/** `KeyboardEvent.code` → action. Built from the table, never hand-maintained. */
export const ACTION_BY_CODE: ReadonlyMap<string, ActionId> = new Map(
  ACTIONS.flatMap((action) => action.codes.map((code) => [code, action.id] as const)),
);
