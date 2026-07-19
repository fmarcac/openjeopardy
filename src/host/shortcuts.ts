/**
 * The host's hands should not have to leave the keyboard mid-clue.
 *
 * Every shortcut resolves to the same intent the equivalent button sends, and
 * availability is decided by the same selectors, so a key and the button beside
 * it can never disagree.
 */

import type { HostAction } from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { canJudge, canOpenBuzzers } from "./selectors.js";

/**
 * Space is context-sensitive: whatever the obvious next beat is. It is the one
 * key a host uses without looking, so it must always mean "carry on".
 */
function onSpace(view: ClientView): HostAction | null {
  if (view.phase === "clue" && view.buzzArming) return { type: "openBuzzersNow" };
  if (canOpenBuzzers(view)) return { type: "openBuzzers" };
  if (view.phase === "clueResolved") return { type: "backToBoard" };
  if (view.phase === "intro" || view.phase === "categoryReveal")
    return { type: "advanceIntro" };
  return null;
}

function actionFor(key: string, view: ClientView): HostAction | null {
  switch (key) {
    case " ":
      return onSpace(view);
    case "y":
      return canJudge(view) ? { type: "judge", correct: true } : null;
    case "n":
      return canJudge(view) ? { type: "judge", correct: false } : null;
    case "r":
      return view.phase === "clue" ? { type: "revealAnswer" } : null;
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
    act(action);
  });
}
