/**
 * The centre column: whatever is live right now, and how to act on it.
 *
 * One switch over the phase, and every phase has somewhere to go. The host
 * never changes mode or scrolls to find a control - under time pressure,
 * hunting for a button is the failure.
 */

import { h } from "../../client/dom.js";
import { renderClue, renderDailyDouble } from "./clue.js";
import { renderFinal, renderPodium, renderRoundEnd } from "./final.js";
import { renderPickPrompt } from "./picker.js";
import { renderSetup } from "./setup.js";
import { actions, button, eyebrow, type Cockpit } from "../ui.js";

function renderOpening({ act }: Cockpit): HTMLElement {
  return h(
    "div",
    { class: "setup" },
    eyebrow("Opening"),
    h("div", {
      class: "clue-read",
      text: "The board is running its opening. Continue when the room is ready.",
    }),
    actions(
      button({
        text: "Continue",
        primary: true,
        onClick: () => act({ type: "advanceIntro" }),
      }),
    ),
  );
}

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
    case "categoryReveal":
      pane.append(renderOpening(cockpit));
      break;
    case "board":
      pane.append(renderPickPrompt(cockpit));
      break;
    case "dailyDoubleWager":
      pane.append(renderDailyDouble(cockpit));
      break;
    case "clue":
    case "clueResolved":
      pane.append(renderClue(cockpit));
      break;
    case "roundEnd":
      pane.append(renderRoundEnd(cockpit));
      break;
    case "finalWager":
    case "finalClue":
    case "finalReveal":
      pane.append(renderFinal(cockpit));
      break;
    case "podium":
      pane.append(renderPodium(cockpit));
      break;
  }

  return pane;
}
