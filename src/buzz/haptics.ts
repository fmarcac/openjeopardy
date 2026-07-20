/**
 * What the phone says without being looked at.
 *
 * A player is watching the television, not this. Colour reaches them at the edge
 * of vision; a buzz reaches them when their eyes are somewhere else entirely -
 * which at a party is most of the time. So every moment that is *about them
 * specifically* gets a pattern, and the patterns are deliberately unlike each
 * other, because the whole point is being able to tell what happened without
 * looking down.
 *
 * The vocabulary, roughly by what it feels like:
 *
 *   yourTurn    two long pulses      you are on the hook - say something
 *   yourBoard   three rising taps    the board is yours, choose a square
 *   buzzersOpen one short tap        the race is live, press now
 *   gotIn       two faint taps       your press was registered
 *   correct     two quick taps       yes (and it is *up*, not flat)
 *   wrong       one long buzz        no
 *   lockedOut   one long buzz        out of this clue - same weight as `wrong`
 *   warning     three urgent taps    a clock of yours is about to run out
 *
 * Two rules hold this together. **Nothing that happens to somebody else buzzes
 * this phone** - a room of six handsets all reacting to every ruling is noise,
 * and noise is indistinguishable from no signal. And **good news goes up, bad
 * news is one flat buzz**: the rising pattern for a board and the double tap for
 * a correct answer both climb, while `wrong` and `lockedOut` are single, heavy
 * and identical, because they mean the same thing to the person holding it.
 *
 * A press during the count-in deliberately gets *nothing*. The knock on the
 * button already says the phone heard it, and a handset buzzing on a table
 * every time somebody jabs it is a noise over the host reading the clue - which
 * is the one moment the room needs quiet, and the reason an early press makes no
 * sound either.
 *
 * Failures are swallowed. iOS ignores `navigator.vibrate` entirely, and every
 * browser blocks it until the page has had a gesture - so this is a bonus on top
 * of the colour, never the only carrier of anything.
 */

export type Haptic =
  | "yourTurn"
  | "yourBoard"
  | "buzzersOpen"
  | "gotIn"
  | "correct"
  | "wrong"
  | "lockedOut"
  | "warning";

/**
 * Milliseconds on, off, on… Kept in one table rather than at the call sites so
 * that "are any two of these confusable?" is a question you can answer by
 * reading twelve lines.
 */
const PATTERNS: Record<Haptic, number | readonly number[]> = {
  // Long-short-long-short-long: unmistakable, and the only one this shape.
  yourTurn: [60, 50, 60, 50, 180],
  // Three taps getting longer - it climbs, because it is an opportunity.
  yourBoard: [30, 60, 50, 60, 90],
  buzzersOpen: 70,
  // Lighter than the go signal it follows, and a different shape: this is an
  // acknowledgement rather than a call to act. A player needs to know their
  // press left the phone, because the alternative reading of a silent screen is
  // that the buzzer is broken.
  gotIn: [20, 40, 20],
  // Two quick taps. Light and fast, so it cannot be mistaken for `wrong`.
  correct: [45, 60, 45],
  // One heavy buzz. Nothing else in the set is a single long pulse.
  wrong: 220,
  lockedOut: 220,
  // Urgent and even: something is running out.
  warning: [40, 60, 40],
};

/**
 * Fire one. Safe to call anywhere: unsupported, blocked, and
 * not-yet-gestured-at all end up here doing nothing.
 */
export function haptic(kind: Haptic): void {
  try {
    navigator.vibrate?.(PATTERNS[kind] as number | number[]);
  } catch {
    /* unsupported, or blocked without a gesture - the colour still carries it */
  }
}

/** Exposed for the test that checks no two patterns feel alike. */
export const HAPTIC_PATTERNS = PATTERNS;
