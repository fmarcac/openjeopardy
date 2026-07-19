/** Final Jeopardy! on the big screen: the wager, the clue, and the reveal. */

import { h } from "../../client/dom.js";
import { playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import { FINAL_THINK_MS } from "../../shared/protocol.js";
import type { ClientView } from "../../shared/views.js";

/** `Priya - wagering` / `Priya - in`, the room's "who are we waiting on" strip. */
function chips(
  view: ClientView,
  locked: (player: ClientView["players"][number]) => boolean,
  copy: (player: ClientView["players"][number]) => string,
): HTMLElement {
  return h(
    "div",
    { class: "final__wagers" },
    ...view.players
      .filter((player) => player.isFinalist)
      .map((player) =>
        h("div", {
          class: [
            "final__wager-chip",
            locked(player) && "final__wager-chip--locked",
          ],
          text: copy(player),
        }),
      ),
  );
}

/**
 * The thirty seconds.
 *
 * The think music has always been the clock on the show, but a room that can
 * hear it still cannot tell whether there are twenty seconds left or three -
 * so it gets a number and a draining ring as well.
 *
 * Advisory, like the answer clock: it turns red and the sting plays, but
 * nothing is scored on it. The ruling stays the host's.
 */
function renderFinalClock(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const value = h("div", { class: "countdown__value", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const clock = h(
    "div",
    { class: "countdown countdown--wide" },
    h("div", { class: "countdown__label", text: "Vrijeme za odgovor" }),
    value,
    h("div", { class: "countdown__bar" }, fill),
  );

  context.countdown(view.finalDueAt, FINAL_THINK_MS, (left, progress) => {
    value.textContent = left > 0 ? `${left.toFixed(1)}s` : "Vrijeme je!";
    value.classList.toggle("countdown__value--urgent", left > 0 && left < 6);
    fill.style.setProperty("--fill", String(progress));
  });

  return clock;
}

export function renderFinal(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const final = view.final;
  if (!final) return h("div");

  const middle = h("div", { class: "clue__body" });

  if (view.phase === "finalWager") {
    middle.append(
      h("div", { class: "final__category", text: final.category }),
      chips(
        view,
        (player) => Boolean(player.hasWagered),
        (player) =>
          `${player.name} - ${player.hasWagered ? "in" : "wagering"}`,
      ),
    );
  } else if (view.phase === "finalClue") {
    if (final.image)
      middle.append(
        h("img", { class: "clue__media", src: final.image, alt: "" }),
      );
    middle.append(
      h("div", { class: "clue__text", text: final.text ?? "" }),
      renderFinalClock(view, context),
      chips(
        view,
        (player) => Boolean(player.hasResponded),
        (player) =>
          `${player.name} - ${player.hasResponded ? "locked in" : "writing"}`,
      ),
    );
  } else {
    middle.append(renderFinalReveal(view));
  }

  return h(
    "div",
    { class: "final" },
    h("div", { class: "final__eyebrow", text: "Final Jeopardy!" }),
    middle,
    h("div", {}),
  );
}

/** The handwriting reveal - the moment the whole game builds to. */
function renderFinalReveal(view: ClientView): HTMLElement {
  const final = view.final!;
  const spotlight = view.players.find(
    (player) => player.id === final.spotlightPlayerId,
  );

  if (!spotlight) {
    return h(
      "div",
      { class: "winner" },
      h("div", { class: "winner__label", text: "The correct response" }),
      h("div", { class: "clue__answer", text: final.answer ?? "" }),
    );
  }

  const revealed = view.players.filter(
    (player) =>
      final.revealOrder.indexOf(player.id) < final.revealCount &&
      player.isFinalist,
  );

  return h(
    "div",
    { class: "final__reveal" },
    h("div", { class: "clue__answer", text: final.answer ?? "" }),
    h(
      "div",
      { class: "reveal-card", style: playerTint(spotlight.colorIndex) },
      h("div", { class: "reveal-card__name", text: spotlight.name }),
      h("div", {
        class: "reveal-card__response",
        text: spotlight.finalResponse || "-",
      }),
    ),
    revealed.length > 0
      ? h("div", {
          class: "lobby__hint",
          text: `${revealed.length} of ${final.revealOrder.length} revealed`,
        })
      : null,
  );
}
