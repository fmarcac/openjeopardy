/**
 * The right rail: everyone in the room, their money, and the controls to fix it.
 *
 * The score corrections sit here rather than beside the judging buttons on
 * purpose - they are the "that ruling was wrong" path, and they must never be
 * adjacent to the ruling itself.
 */

import { h } from "../../client/dom.js";
import { buzzDelta, money, playerTint } from "../../client/format.js";
import type { PlayerView } from "../../shared/views.js";
import { actions, button, eyebrow, hint, type Cockpit } from "../ui.js";

function nudge(
  label: string,
  title: string,
  onClick: () => void,
  danger = false,
): HTMLElement {
  return h("button", {
    class: ["nudge", danger && "nudge--danger"],
    text: label,
    title,
    onclick: onClick,
  });
}

function renderTags(player: PlayerView): HTMLElement {
  const meta = h("div", { class: "player-row__meta" });

  meta.append(
    h("span", {
      class: ["tag", player.connected ? "tag--live" : "tag--off"],
      text:
        player.kind === "keyboard"
          ? `key ${player.key}`
          : player.connected
            ? "live"
            : "away",
    }),
  );
  if (player.isBot)
    meta.append(h("span", { class: "tag tag--bot", text: "sim" }));
  if (player.hasControl)
    meta.append(h("span", { class: "tag tag--control", text: "board" }));
  if (player.lockedOut)
    meta.append(h("span", { class: "tag", text: "locked out" }));
  if (player.buzzDeltaMs !== null && player.buzzDeltaMs > 0)
    meta.append(h("span", { text: buzzDelta(player.buzzDeltaMs) }));

  return meta;
}

function renderRow(player: PlayerView, act: Cockpit["act"]): HTMLElement {
  const row = h("div", {
    class: [
      "player-row",
      player.isAnswering && "player-row--answering",
      !player.connected && "player-row--away",
    ],
    style: playerTint(player.colorIndex),
  });

  row.append(
    h("div", { class: "player-row__name", text: player.name }),
    h("div", {
      class: [
        "player-row__score",
        player.score < 0 && "player-row__score--negative",
      ],
      text: money(player.score),
    }),
  );

  const meta = renderTags(player);
  const nudges = h("div", { class: "nudges" });

  for (const delta of [-100, 100] as const) {
    nudges.append(
      nudge(
        delta > 0 ? "+" : "−",
        `${delta > 0 ? "Add" : "Subtract"} 100`,
        () => act({ type: "adjustScore", playerId: player.id, delta }),
      ),
    );
  }
  nudges.append(
    nudge("±", "Adjust by a custom amount", () => {
      const entered = prompt(`Adjust ${player.name}'s score by how much?`, "0");
      const delta = Number(entered);
      if (entered !== null && Number.isFinite(delta) && delta !== 0)
        act({ type: "adjustScore", playerId: player.id, delta });
    }),
    nudge(
      "×",
      "Remove this player",
      () => {
        if (confirm(`Remove ${player.name} from the game?`))
          act({ type: "removePlayer", playerId: player.id });
      },
      true,
    ),
  );

  meta.append(nudges);
  row.append(meta);
  return row;
}

export function renderPlayers({ view, act }: Cockpit): HTMLElement {
  const pane = h("div", { class: "pane" }, eyebrow("Players"));

  if (view.players.length === 0) {
    pane.append(
      hint("Nobody has joined yet. The board is showing the QR code."),
    );
    return pane;
  }

  pane.append(
    h(
      "div",
      { class: "players" },
      ...view.players.map((player) => renderRow(player, act)),
    ),
  );

  if (view.phase !== "lobby") {
    pane.append(
      actions(
        button({
          text: "Reset game",
          onClick: () => {
            if (
              confirm(
                "Reset scores and return to the lobby? The loaded game stays.",
              )
            )
              act({ type: "resetGame" });
          },
        }),
      ),
    );
  }

  return pane;
}
