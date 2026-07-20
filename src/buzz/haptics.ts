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
 * Whether this handset can do any of this at all.
 *
 *   "vibration"  the Vibration API is present - Android, essentially
 *   "tap"        no API, but the iOS switch trick is available: one fixed
 *                tick, no patterns, no distinguishing one cue from another
 *   "none"       nothing
 *
 * **No browser on iOS implements `navigator.vibrate`.** Not Safari, and not
 * Chrome or Firefox either, because on iOS they are all WebKit underneath. This
 * is not a bug that can be fixed in this file; it is a capability the platform
 * does not expose, and it has been that way for the API's whole life. Half a
 * room on iPhones will feel nothing however the patterns are written.
 *
 * That is why every haptic in this app is a *second* carrier for something the
 * screen already says. If a cue only exists in the hand, it does not exist for
 * half the room - see the flash on `yourBoard`, which is there precisely
 * because that moment previously had no visual of its own.
 */
export type HapticSupport = "vibration" | "tap" | "none";

let cached: HapticSupport | null = null;

export function hapticSupport(): HapticSupport {
  if (cached) return cached;
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function")
    return (cached = "vibration");
  return (cached = iosSwitch() ? "tap" : "none");
}

/**
 * The one haptic iOS will give a web page.
 *
 * Safari renders `<input type="checkbox" switch>` as a native iOS switch, and
 * toggling one produces the system's own light tick. Driving it from script is
 * a hack and it is worth being clear about what it buys: **one fixed tap**. No
 * patterns, so nothing here can tell a correct ruling from a wrong one, and the
 * whole vocabulary above collapses to "something happened".
 *
 * Kept anyway, because "something happened, look up" is most of the value on a
 * phone somebody is not looking at. Returns null where the control is not
 * supported, which is every non-Safari browser and Safari before 17.4.
 */
let switchControl: HTMLInputElement | null = null;
function iosSwitch(): HTMLInputElement | null {
  if (switchControl) return switchControl;
  if (typeof document === "undefined") return null;
  const input = document.createElement("input");
  input.type = "checkbox";
  // Unsupported attributes are simply not reflected, which is the feature test.
  input.setAttribute("switch", "");
  if (!input.hasAttribute("switch")) return null;
  // Present to the layout engine but not to the eye or to assistive tech.
  input.setAttribute("aria-hidden", "true");
  input.tabIndex = -1;
  input.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(input);
  return (switchControl = input);
}

/**
 * Fire one. Safe to call anywhere: unsupported, blocked, and
 * not-yet-gestured-at all end up here doing nothing.
 */
export function haptic(kind: Haptic): void {
  try {
    const support = hapticSupport();
    if (support === "vibration") {
      navigator.vibrate(PATTERNS[kind] as number | number[]);
      return;
    }
    if (support === "tap") iosSwitch()?.click();
  } catch {
    /* unsupported, or blocked without a gesture - the colour still carries it */
  }
}

/** Exposed for the test that checks no two patterns feel alike. */
export const HAPTIC_PATTERNS = PATTERNS;

/** Test seam: forget what this handset was found to support. */
export function resetHapticSupport(): void {
  cached = null;
  switchControl?.remove();
  switchControl = null;
}
