/** The screens between the clues: joining, the opening title, a round card. */

import { arrivals, h, isNew } from "../../client/dom.js";
import { playerTint } from "../../client/format.js";
import type { ClientView } from "../../shared/views.js";

export function renderLobby(view: ClientView, qrDataUrl: string): HTMLElement {
  // Who has arrived since the last render, so only their name slams in.
  const joined = arrivals(
    "lobby-roster",
    view.players.map((player) => player.id),
  );

  return h(
    "div",
    { class: "lobby" },
    h("div", { class: "wordmark", text: "Jeopardy!" }),
    h(
      "div",
      { class: "lobby__join" },
      qrDataUrl
        ? h("img", {
            class: "lobby__qr",
            src: qrDataUrl,
            alt: `QR code to ${view.joinUrl}`,
          })
        : null,
      h(
        "div",
        { class: "lobby__join-text" },
        h("div", { class: "lobby__label", text: "Play along - scan, or open" }),
        h("div", { class: "lobby__url", text: view.joinUrl }),
        h("div", { class: "lobby__label", text: "Room" }),
        h("div", { class: "lobby__code", text: view.roomCode }),
      ),
    ),
    view.players.length > 0
      ? h(
          "div",
          { class: "lobby__roster" },
          ...view.players.map((player) =>
            h("div", {
              class: [
                "lobby__player",
                // Only the name that just joined. The roster is rebuilt every
                // time anybody arrives, so animating all of them meant the
                // whole list slammed in again on every join.
                joined.has(player.id) && "lobby__player--enter",
              ],
              style: playerTint(player.colorIndex),
              text: player.name,
            }),
          ),
        )
      : h("div", { class: "lobby__hint", text: "Waiting for players" }),
    h("div", {
      class: "lobby__hint",
      text: view.hasGame
        ? `Loaded: ${view.title}`
        : "The host still needs to load a game",
    }),
  );
}

export function renderIntro(view: ClientView): HTMLElement {
  return h(
    "div",
    { class: "lobby" },
    h("div", { class: "wordmark", text: "Jeopardy!" }),
    h("div", { class: "lobby__label", text: view.title ?? "" }),
  );
}

export function renderRoundCard(title: string, eyebrow: string): HTMLElement {
  return h(
    "div",
    {
      class: ["round-card", isNew("round-card", title) && "round-card--enter"],
    },
    h("div", { class: "lobby__label", text: eyebrow }),
    h("div", { class: "round-card__title", text: title }),
  );
}
