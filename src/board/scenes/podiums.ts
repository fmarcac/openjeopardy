/**
 * The lecterns along the bottom of the board.
 *
 * Scores count rather than jump: the moment a score changes is the moment
 * everyone in the room is looking at it, so it gets a beat.
 */

import { animateNumber, h } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { ClientView } from "../../shared/views.js";

/** Previous scores, so the podiums can count rather than jump. */
const lastScores = new Map<string, number>();

export function renderPodiums(view: ClientView): HTMLElement {
  const podiums = h("div", { class: "podiums" });

  for (const player of view.players) {
    const score = h("div", {
      class: [
        "podium__score",
        player.score < 0 && "podium__score--negative",
      ],
      text: money(player.score),
    });

    const previous = lastScores.get(player.id);
    if (previous !== undefined && previous !== player.score) {
      animateNumber(score, previous, player.score, money);
    }
    lastScores.set(player.id, player.score);

    podiums.append(
      h(
        "div",
        {
          class: [
            "podium",
            player.isAnswering && "podium--answering",
            player.hasControl && "podium--control",
            player.lockedOut && "podium--locked",
            !player.connected && "podium--disconnected",
          ],
          style: playerTint(player.colorIndex),
        },
        h("div", { class: "podium__name", text: player.name }),
        score,
      ),
    );
  }

  return podiums;
}

export function renderWinner(view: ClientView): HTMLElement {
  const ranked = [...view.players].sort((a, b) => b.score - a.score);
  const winner = ranked[0];
  const tied = ranked.filter((player) => player.score === winner?.score);

  return h(
    "div",
    { class: "winner" },
    h("div", {
      class: "winner__label",
      text: tied.length > 1 ? "It ends in a tie" : "Today's champion",
    }),
    h("div", {
      class: "winner__name",
      text: tied.map((player) => player.name).join(" & ") || "-",
    }),
    h("div", { class: "winner__score", text: money(winner?.score ?? 0) }),
  );
}
