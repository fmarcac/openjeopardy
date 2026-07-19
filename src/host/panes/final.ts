/** The end of the game: the round card, Final Jeopardy!, and the scores. */

import { h } from "../../client/dom.js";
import { money } from "../../client/format.js";
import type { ClientView } from "../../shared/views.js";
import {
  actions,
  answerBox,
  button,
  eyebrow,
  hint,
  judgeButtons,
  stageHead,
  type Cockpit,
} from "../ui.js";

export function renderRoundEnd({ view, act }: Cockpit): HTMLElement {
  const more = view.roundIndex + 1 < view.roundCount;
  return h(
    "div",
    { class: "setup" },
    eyebrow("Round complete"),
    h("div", {
      class: "clue-read",
      text: more
        ? "That board is cleared. Double Jeopardy! is next."
        : "Both boards are cleared. Final Jeopardy! is next.",
    }),
    actions(
      more &&
        button({
          text: "Start the next round",
          primary: true,
          onClick: () => act({ type: "nextRound" }),
        }),
      button({
        text: "Go to Final Jeopardy!",
        primary: !more,
        onClick: () => act({ type: "startFinal" }),
      }),
    ),
  );
}

/** A line per finalist: what we are still waiting on. */
function waitingOn(
  view: ClientView,
  describe: (player: ClientView["players"][number]) => string,
): HTMLElement {
  return h(
    "div",
    { class: "wager-list" },
    ...view.players
      .filter((player) => player.isFinalist)
      .map((player) => hint(describe(player))),
  );
}

export function renderFinal(cockpit: Cockpit): HTMLElement {
  const { view, act } = cockpit;
  const final = view.final;
  if (!final) return h("div");

  const finalists = view.players.filter((player) => player.isFinalist);
  const container = h(
    "div",
    { class: "setup setup--fill" },
    stageHead(final.category, "Final"),
  );

  if (view.phase === "finalWager") {
    container.append(
      eyebrow("Wagers"),
      waitingOn(
        view,
        (player) =>
          `${player.name} - ${player.hasWagered ? money(player.wager ?? 0) : "still wagering"} (max ${money(player.score)})`,
      ),
      actions(
        button({
          text: "Reveal the clue",
          primary: true,
          disabled: finalists.some((player) => !player.hasWagered),
          onClick: () => act({ type: "revealFinalClue" }),
        }),
      ),
    );
    return container;
  }

  container.append(
    h("div", { class: "clue-read", text: final.text ?? "" }),
    answerBox("Correct response", final.answer ?? ""),
  );

  if (view.phase === "finalClue") {
    container.append(
      waitingOn(
        view,
        (player) =>
          `${player.name} - ${player.hasResponded ? "locked in" : "still writing"}`,
      ),
      actions(
        button({
          text: "Start revealing",
          primary: true,
          onClick: () => act({ type: "beginFinalReveal" }),
        }),
      ),
    );
    return container;
  }

  const spotlight = view.players.find(
    (player) => player.id === final.spotlightPlayerId,
  );
  if (spotlight) {
    container.append(
      eyebrow(
        `Revealing ${final.revealCount + 1} of ${final.revealOrder.length}`,
      ),
      answerBox(
        `${spotlight.name} wrote`,
        spotlight.finalResponse || "(nothing)",
        `Wagered ${money(spotlight.wager ?? 0)}`,
      ),
      judgeButtons((correct) => act({ type: "judgeFinal", correct })),
    );
  }

  return container;
}

export function renderPodium({ view, act }: Cockpit): HTMLElement {
  const ranked = [...view.players].sort((a, b) => b.score - a.score);
  return h(
    "div",
    { class: "setup" },
    eyebrow("Final scores"),
    ...ranked.map((player) =>
      h("div", {
        class: "clue-read",
        text: `${player.name} - ${money(player.score)}`,
      }),
    ),
    actions(
      button({
        text: "Play again",
        primary: true,
        onClick: () => act({ type: "resetGame" }),
      }),
    ),
  );
}
