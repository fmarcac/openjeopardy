/**
 * The lecterns along the bottom of the board.
 *
 * Three things happen here that the room is actually watching:
 *
 *   - **Scores count** rather than jump. The moment a score changes is the
 *     moment everyone is looking at it, so it gets a beat.
 *   - **A place badge** in the corner of every lectern, so anyone glancing up
 *     knows where they stand without doing arithmetic across six podiums.
 *   - **The buzz time** pops up over whoever rang in. `184ms` says something a
 *     `+0.02s` margin does not: how quick that actually was.
 */

import { arrivals, animateNumber, h } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { ClientView, PlayerView } from "../../shared/views.js";

/** Previous scores, so the podiums can count rather than jump. */
const lastScores = new Map<string, number>();

/** The ordinal a place is shown as. */
function place(rank: number): string {
  if (rank === 1) return "1st";
  if (rank === 2) return "2nd";
  if (rank === 3) return "3rd";
  return `${rank}th`;
}

/**
 * The buzz-in time, over the lectern of everyone who rang in.
 *
 * It appears the moment their press lands, so the chips pop in one after
 * another during the grace window and the room watches the race resolve rather
 * than being handed a winner. The fastest is marked, because "184ms" only means
 * something next to the 219ms beside it.
 */
function renderBuzzTime(
  player: PlayerView,
  fresh: boolean,
): HTMLElement | null {
  if (player.buzzOffsetMs === null) return null;
  return h("div", {
    class: [
      "podium__buzz",
      player.buzzDeltaMs === 0 && "podium__buzz--fastest",
      // Pops when *this* press lands. The row is rebuilt on every buzz, so
      // without this every chip already up pops again alongside the new one.
      fresh && "podium__buzz--enter",
    ],
    text: `${Math.round(player.buzzOffsetMs)}ms`,
  });
}

function renderPodium(
  player: PlayerView,
  ranked: boolean,
  fresh: boolean,
): HTMLElement {
  const score = h("div", {
    class: ["podium__score", player.score < 0 && "podium__score--negative"],
    text: money(player.score),
  });

  const previous = lastScores.get(player.id);
  const changed = previous !== undefined && previous !== player.score;
  if (changed) animateNumber(score, previous, player.score, money);
  lastScores.set(player.id, player.score);

  const podium = h(
    "div",
    {
      class: [
        "podium",
        player.isAnswering && "podium--answering",
        player.hasControl && "podium--control",
        player.lockedOut && "podium--locked",
        !player.connected && "podium--disconnected",
        // Flash only the direction of a change, never the amount - the counting
        // number already says how much.
        changed &&
          (player.score > (previous ?? 0) ? "podium--up" : "podium--down"),
      ],
      style: playerTint(player.colorIndex),
    },
    /*
     * A place badge, centred rather than tucked into a corner.
     *
     * The lectern is cut to a trapezoid with `clip-path`, so its top edge spans
     * only 6%-94% of the width - a badge pinned to the top right sat in the
     * clipped-away corner and rendered as "2nc". Centred, it cannot be cut
     * whatever the shape does at the edges.
     *
     * Meaningless before anybody has scored, so it waits.
     */
    ranked
      ? h("div", {
          class: [
            "podium__rank",
            player.rank <= 3 && `podium__rank--${player.rank}`,
          ],
          text: place(player.rank),
        })
      : null,
    h("div", { class: "podium__name", text: player.name }),
    score,
  );

  // The buzz time sits outside the lectern, not in it: the podium is cut to a
  // trapezoid with `clip-path`, which would slice the tail off anything
  // overflowing its top edge.
  return h(
    "div",
    { class: "podium-slot", style: playerTint(player.colorIndex) },
    renderBuzzTime(player, fresh),
    podium,
  );
}

export function renderPodiums(view: ClientView): HTMLElement {
  // Nobody is "1st" before a single clue has been played.
  const ranked =
    view.players.length > 1 &&
    view.phase !== "lobby" &&
    view.players.some((player) => player.score !== 0);

  // Whose chip has just landed. Rebuilt on every buzz, so animating all of
  // them meant the whole row popped again each time somebody rang in.
  const popped = arrivals(
    "podium-buzz",
    view.players
      .filter((player) => player.buzzOffsetMs !== null)
      .map((player) => player.id),
  );

  return h(
    "div",
    { class: "podiums" },
    ...view.players.map((player) =>
      renderPodium(player, ranked, popped.has(player.id)),
    ),
  );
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
