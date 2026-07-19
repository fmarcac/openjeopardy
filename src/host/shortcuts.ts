/**
 * The host's hands should not have to leave the keyboard mid-clue.
 *
 * Every shortcut resolves to the same intent the equivalent button sends, and
 * availability is decided by the same selectors, so a key and the button beside
 * it can never disagree.
 */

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
 * Space is whatever the obvious next beat is - the one key a host uses without
 * looking, so it must always mean "carry on". Resolved by `nextBeat`, the same
 * function the gamepad's A button and the primary button on screen go through,
 * so the three can never mean different things.
 */
function actionFor(key: string, view: ClientView): HostAction | null {
  switch (key) {
    case " ":
      return nextBeat(view);
    // A ruling is a different action in a written round than on a buzzed-in
    // clue, and sending the wrong one is a silent no-op.
    case "y":
      if (canJudge(view)) return { type: "judge", correct: true };
      if (canJudgeWritten(view)) return { type: "judgeWritten", correct: true };
      return null;
    case "n":
      if (canJudge(view)) return { type: "judge", correct: false };
      if (canJudgeWritten(view))
        return { type: "judgeWritten", correct: false };
      return null;
    case "r":
      return canRevealAnswer(view) ? { type: "revealAnswer" } : null;
    // Same key as the controller's B, and the same two meanings.
    case "s":
      return view.phase === "intro" || view.phase === "categoryReveal"
        ? { type: "skipReveal" }
        : null;
    default:
      return null;
  }
}

export function installShortcuts(
  currentView: () => ClientView | null,
  act: (action: HostAction) => void,
): void {
  window.addEventListener("keydown", (event) => {
    const view = currentView();
    if (!view) return;

    // Never steal a keystroke from a field the host is typing in.
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"))
      return;

    const action = actionFor(event.key.toLowerCase(), view);
    if (!action) return;
    event.preventDefault();
    // The hints follow whatever was used last, so say so before acting.
    noteInput("keyboard");
    act(action);
  });
}
