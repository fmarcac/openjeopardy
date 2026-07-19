/**
 * Which thing the host last touched, and the hints that follow from it.
 *
 * The cockpit prints its shortcuts inline, next to the controls they drive. But
 * a host on a controller is standing at a television and a host on a keyboard
 * is sitting at the laptop, and neither wants to read the other one's bindings
 * to find their own - so the hints follow whichever device was used last.
 *
 * Last-used rather than "is a gamepad connected", because a pad plugged in and
 * left on the sofa is not the thing in somebody's hands. It costs one press to
 * be wrong, and the next press is always right.
 */

export type InputDevice = "keyboard" | "gamepad";

let lastUsed: InputDevice = "keyboard";
let onChange: (() => void) | null = null;

/** Called by whichever handler saw the input; redraws only on an actual switch. */
export function noteInput(device: InputDevice): void {
  if (lastUsed === device) return;
  lastUsed = device;
  onChange?.();
}

export function lastInput(): InputDevice {
  return lastUsed;
}

/** The cockpit asks to be redrawn when the hints would change. */
export function onInputChange(listener: () => void): void {
  onChange = listener;
}

/**
 * One binding, in whichever language the host is currently speaking.
 *
 * Written as pairs so the two can never drift apart: a shortcut added to one
 * device and forgotten on the other shows up here as a missing half rather than
 * as a hint that quietly lies.
 */
export interface Binding {
  readonly keyboard: string;
  readonly gamepad: string;
  readonly label: string;
}

export const BINDINGS = {
  next: { keyboard: "space", gamepad: "A", label: "next" },
  openBuzzers: {
    keyboard: "space",
    gamepad: "A",
    label: "open buzzers / skip the count",
  },
  correct: { keyboard: "y", gamepad: "LB", label: "correct" },
  wrong: { keyboard: "n", gamepad: "RB", label: "wrong" },
  reveal: { keyboard: "r", gamepad: "Y", label: "reveal" },
  nobody: { keyboard: "r", gamepad: "B", label: "nobody got it" },
  skip: { keyboard: "s", gamepad: "B", label: "skip to the board" },
  nextCategory: { keyboard: "space", gamepad: "A", label: "next category" },
  pick: { keyboard: "click", gamepad: "D-pad + A", label: "choose a square" },
} as const satisfies Record<string, Binding>;

/** `<kbd>A</kbd> correct`, in the current device's language. */
export function hint(...bindings: readonly Binding[]): string {
  const device = lastInput();
  return bindings
    .map(
      (binding) =>
        `<kbd>${binding[device]}</kbd> ${binding.label}`,
    )
    .join(" · ");
}
