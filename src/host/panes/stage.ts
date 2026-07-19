/**
 * The centre column: whatever is live right now, and how to act on it.
 *
 * One switch over the phase, and every phase has somewhere to go. The host
 * never changes mode or scrolls to find a control - under time pressure,
 * hunting for a button is the failure.
 */

import { h } from "../../client/dom.js";
import { renderClue } from "./clue.js";
import { renderWritten, renderPodium, renderRoundEnd } from "./final.js";
import { renderPickPrompt } from "./picker.js";
import { renderSetup } from "./setup.js";
import { renderOpening, renderShowcase } from "./showcase.js";
import type { Cockpit } from "../ui.js";

export function renderStage(
  cockpit: Cockpit,
  notice: string,
  onFile: (file: File) => void,
): HTMLElement {
  const pane = h("div", { class: "pane pane--stage" });

  if (notice) pane.append(h("div", { class: "notice", text: notice }));

  switch (cockpit.view.phase) {
    case "lobby":
      pane.append(renderSetup(cockpit, onFile));
      break;
    case "intro":
      pane.append(renderOpening(cockpit));
      break;
    case "categoryReveal":
      pane.append(renderShowcase(cockpit));
      break;
    case "board":
      pane.append(renderPickPrompt(cockpit));
      break;
    case "clue":
    case "clueResolved":
      pane.append(renderClue(cockpit));
      break;
    case "roundEnd":
      pane.append(renderRoundEnd(cockpit));
      break;
    /*
     * One pane for every written round: Final Jeopardy!, and a Daily Double,
     * which runs the same four beats.
     *
     * Spelled out rather than routed through `isWrittenPhase` on purpose - this
     * is an exhaustive `switch`, so a phase added to the union and forgotten
     * here is a type error rather than a blank screen. The predicate is the
     * right tool where a phase is being *tested*; a `switch` is the right tool
     * where every phase must be *accounted for*.
     */
    case "dailyDoubleBuzz":
    case "dailyDoubleWager":
    case "dailyDoubleClue":
    case "dailyDoubleReveal":
    case "finalWager":
    case "finalClue":
    case "finalReveal":
      pane.append(renderWritten(cockpit));
      break;
    case "podium":
      pane.append(renderPodium(cockpit));
      break;
  }

  return pane;
}
