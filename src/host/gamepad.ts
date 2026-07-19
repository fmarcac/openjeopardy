/**
 * The cockpit, on a controller.
 *
 * A host standing at a television is not sitting at the laptop the cockpit runs
 * on, so every control the game needs has to be reachable from a gamepad in the
 * hand: choose the square, open the buzzers, rule on the answer, carry on.
 *
 *   D-pad / left stick  move the selection around the board
 *   A                   pick the selected square, or carry on
 *   LB                  correct
 *   RB                  wrong
 *   B                   nobody got it, or skip the rest of the showcase
 *   Y                   reveal the answer
 *
 * Two things make this work rather than merely exist:
 *
 * **Every button resolves through `selectors.ts`**, the same place the on-screen
 * buttons and the keyboard shortcuts resolve through. A control that fires an
 * action the phase does not accept does nothing *silently*, which from the far
 * side of a room is indistinguishable from a flat battery.
 *
 * **Presses are edges, not states.** The Gamepad API has no events - it reports
 * a snapshot of what is held down, so a poll that acted on `pressed` would fire
 * sixty rulings a second while a thumb rested on a bumper. Every button here has
 * to go up before it counts again.
 */

import { onTick } from "../client/clock.js";
import type { HostAction } from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { noteInput } from "./input.js";
import {
  canJudge,
  canJudgeWritten,
  canRevealAnswer,
  nextBeat,
} from "./selectors.js";

/**
 * Standard-mapping button indices.
 *
 * Every controller that reports `mapping: "standard"` - Xbox, DualShock,
 * DualSense, 8BitDo and most things pretending to be one - lays them out this
 * way. Anything that does not is left alone rather than guessed at: a wrong
 * guess here means a host ruling "wrong" when they pressed "correct".
 */
const BUTTON = {
  a: 0,
  b: 1,
  y: 3,
  lb: 4,
  rb: 5,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
} as const;

/** Left stick, for controllers held by somebody who never uses the D-pad. */
const AXIS_X = 0;
const AXIS_Y = 1;
/** Far enough that a resting stick, which is never quite centred, is ignored. */
const DEADZONE = 0.6;

export interface GamepadHandlers {
  view(): ClientView | null;
  act(action: HostAction): void;
  /**
   * Move the board selection by one square. Called only while a board is live,
   * so it never has to think about whether moving means anything.
   */
  moveSelection(dx: number, dy: number): void;
  /** Pick whatever the selection is on. Returns false if there was nothing. */
  pickSelection(): boolean;
}

/** Which buttons were down last frame, per controller. */
type Held = Set<number>;

function pressedNow(pad: Gamepad): Held {
  const held: Held = new Set();
  pad.buttons.forEach((button, index) => {
    if (button.pressed) held.add(index);
  });

  // A stick pushed past the deadzone counts as the D-pad button it points at,
  // so the rest of this file only has to know about buttons.
  const [x = 0, y = 0] = [pad.axes[AXIS_X] ?? 0, pad.axes[AXIS_Y] ?? 0];
  if (x <= -DEADZONE) held.add(BUTTON.left);
  if (x >= DEADZONE) held.add(BUTTON.right);
  if (y <= -DEADZONE) held.add(BUTTON.up);
  if (y >= DEADZONE) held.add(BUTTON.down);

  return held;
}

/**
 * What a button means right now, or `null` if it means nothing.
 *
 * Exported for its own tests: the mapping is the part worth pinning down, and
 * it is pure, so it can be checked without a controller or a browser.
 */
export function actionForButton(
  button: number,
  view: ClientView,
): HostAction | null {
  switch (button) {
    // The two rulings. Which action a ruling *is* depends on the round - a
    // buzzed-in clue is `judge`, a written response is `judgeWritten` - and
    // sending the wrong one is a silent no-op, so both are checked.
    case BUTTON.lb:
      if (canJudge(view)) return { type: "judge", correct: true };
      if (canJudgeWritten(view)) return { type: "judgeWritten", correct: true };
      return null;
    case BUTTON.rb:
      if (canJudge(view)) return { type: "judge", correct: false };
      if (canJudgeWritten(view))
        return { type: "judgeWritten", correct: false };
      return null;

    /*
     * B is "we are done with this bit", which means two things depending on
     * where the room is.
     *
     * On a clue: nobody had it. Ends it with the answer up and nobody scored -
     * the same transition as revealing it, but only offered when there is
     * nobody on the hook, because with a player answering it is a ruling.
     *
     * In the opening: skip the rest of the category showcase. A room that has
     * played before does not need six categories read to it, and A walking
     * them one at a time was the only way past it.
     */
    case BUTTON.b:
      if (view.phase === "intro" || view.phase === "categoryReveal")
        return { type: "skipReveal" };
      return canRevealAnswer(view) && !canJudge(view)
        ? { type: "revealAnswer" }
        : null;

    // Put the answer up, whatever else is happening on the clue.
    case BUTTON.y:
      return canRevealAnswer(view) ? { type: "revealAnswer" } : null;

    // Carry on. Handled by the caller when a board is live, because there it
    // means "pick the selected square" instead.
    case BUTTON.a:
      return nextBeat(view);

    default:
      return null;
  }
}

const DIRECTIONS: Record<number, [number, number]> = {
  [BUTTON.up]: [0, -1],
  [BUTTON.down]: [0, 1],
  [BUTTON.left]: [-1, 0],
  [BUTTON.right]: [1, 0],
};

/**
 * Poll for controllers and drive the cockpit from them.
 *
 * Polling rather than listening because that is the whole API: `gamepadconnected`
 * fires once, and after that the only way to know what is held is to ask. It
 * rides the same animation frame every other clock in the app uses, so this adds
 * a loop to nothing.
 */
export function installGamepad(handlers: GamepadHandlers): () => void {
  const held = new Map<number, Held>();

  return onTick(() => {
    const view = handlers.view();
    if (!view) return;

    // A fresh snapshot every frame: the array is a live view on some browsers
    // and a copy on others, and holding onto it is unreliable on both.
    const pads = navigator.getGamepads?.() ?? [];

    for (const pad of pads) {
      if (!pad) continue;
      // A controller reporting a layout we do not know is left alone. Guessing
      // risks ruling "wrong" when the host pressed "correct".
      if (pad.mapping !== "standard") continue;

      const now = pressedNow(pad);
      const before = held.get(pad.index) ?? new Set<number>();
      held.set(pad.index, now);

      for (const button of now) {
        if (before.has(button)) continue; // still held from last frame
        // Any press at all switches the hints over, including one that turns
        // out to do nothing here - the host has still picked up a controller.
        noteInput("gamepad");

        // Choosing a square. The board is the one screen where the D-pad and A
        // do something the keyboard has no equivalent for.
        const direction = DIRECTIONS[button];
        if (direction && view.phase === "board") {
          handlers.moveSelection(direction[0], direction[1]);
          continue;
        }
        if (button === BUTTON.a && view.phase === "board") {
          if (handlers.pickSelection()) continue;
        }

        const action = actionForButton(button, view);
        if (action) handlers.act(action);
      }
    }
  });
}
