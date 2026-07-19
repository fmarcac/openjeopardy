/** Final Jeopardy! on the big screen: the wager, the clue, and the reveal. */

import { h, isNew } from "../../client/dom.js";
import { playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import { writingWindowMs } from "../../shared/protocol.js";
import type { ClientView } from "../../shared/views.js";

/** `Priya - wagering` / `Priya - in`, the room's "who are we waiting on" strip. */
function chips(
  view: ClientView,
  locked: (player: ClientView["players"][number]) => boolean,
  copy: (player: ClientView["players"][number]) => string,
  inField: (player: ClientView["players"][number]) => boolean,
): HTMLElement {
  return h(
    "div",
    { class: "final__wagers" },
    ...view.players.filter(inField).map((player) =>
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

  // The bar drains against the window this round actually got: Final writes for
  // thirty seconds, a Daily Double for the twenty-five any clue gets.
  context.countdown(
    view.finalDueAt,
    writingWindowMs(view.phase),
    (left, progress) => {
      value.textContent = left > 0 ? `${left.toFixed(1)}s` : "Vrijeme je!";
      value.classList.toggle("countdown__value--urgent", left > 0 && left < 6);
      fill.style.setProperty("--fill", String(progress));
    },
  );

  return clock;
}

/**
 * A written round on the big screen - Final Jeopardy!, or a Daily Double.
 *
 * One scene for both, because they are one round: buy in, wager blind, write,
 * and be revealed one at a time. Only the eyebrow tells them apart.
 */
export function renderWritten(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const written = view.written;
  if (!written) return h("div");

  const isDaily = written.kind === "dailyDouble";
  const inField = (player: ClientView["players"][number]) =>
    written.revealOrder.includes(player.id);
  const middle = h("div", { class: "clue__body" });

  if (view.phase === "finalWager" || view.phase === "dailyDoubleWager") {
    middle.append(
      h("div", { class: "final__category", text: written.category }),
      chips(
        view,
        (player) => Boolean(player.hasWagered),
        (player) => `${player.name} - ${player.hasWagered ? "in" : "wagering"}`,
        inField,
      ),
    );
  } else if (view.phase === "finalClue" || view.phase === "dailyDoubleClue") {
    if (written.image)
      middle.append(
        h("img", { class: "clue__media", src: written.image, alt: "" }),
      );
    middle.append(h("div", { class: "clue__text", text: written.text ?? "" }));

    /*
     * The host is reading it out and no clock is running yet.
     *
     * The room needs to be told that on purpose: a written round that puts a
     * question on screen with no visible countdown looks like a game that has
     * hung, and a bar that started draining under the host's voice was the
     * thing this beat exists to stop.
     */
    if (view.finalDueAt === null) {
      middle.append(
        h("div", { class: "final__reading", text: "Slušajte pitanje" }),
      );
    } else {
      middle.append(
        renderFinalClock(view, context),
        chips(
          view,
          (player) => Boolean(player.hasResponded),
          (player) =>
            `${player.name} - ${player.hasResponded ? "locked in" : "writing"}`,
          inField,
        ),
      );
    }
  } else {
    middle.append(renderReveal(view));
  }

  return h(
    "div",
    { class: "final" },
    h("div", {
      class: "final__eyebrow",
      text: isDaily ? "Daily Double" : "Final Jeopardy!",
    }),
    middle,
    h("div", {}),
  );
}

/**
 * The reveal: the correct response, and then the field turned over under it.
 *
 * The answer goes up the moment the reveal starts and stays there, because the
 * room is being asked to judge along - a card turns and everybody can see at
 * once whether it was right. It is also what the show does, for the same
 * reason. The cards themselves are walked one at a time and every one stays on
 * screen with its tick or cross, so the crosses accumulate while players are
 * still face down.
 */
function renderReveal(view: ClientView): HTMLElement {
  const written = view.written!;
  // The pen moves once per card, when the spotlight reaches it - not again
  // every time a score changes underneath the reveal.
  const turning = isNew("reveal-spotlight", written.spotlightPlayerId);
  const field = written.revealOrder
    .map((id) => view.players.find((player) => player.id === id))
    .filter((player): player is ClientView["players"][number] =>
      Boolean(player),
    );

  const cards = h(
    "div",
    { class: "reveal-field" },
    ...field.map((player, index) => {
      const done = index < written.revealCount;
      const spotlit = player.id === written.spotlightPlayerId;
      // Not turned over yet: a face-down card, so the room can see how much of
      // the field is still to come.
      if (!done && !spotlit) {
        return h(
          "div",
          { class: "reveal-card reveal-card--hidden" },
          h("div", { class: "reveal-card__name", text: player.name }),
          h("div", { class: "reveal-card__response", text: "…" }),
        );
      }

      const wrote = player.finalResponse;
      return h(
        "div",
        {
          class: [
            "reveal-card",
            spotlit && "reveal-card--spotlit",
            done && player.writtenRuling === true && "reveal-card--correct",
            done && player.writtenRuling === false && "reveal-card--wrong",
          ],
          style: playerTint(player.colorIndex),
        },
        h("div", { class: "reveal-card__name", text: player.name }),
        h("div", {
          // An empty response is a real outcome - somebody ran out of time -
          // and saying so is better than a dash the room has to interpret.
          //
          // The size steps down with the length. A fixed size has to be chosen
          // for the worst case, which leaves every short answer needlessly
          // small; bucketing means "Pariz" gets the room and a rambling
          // sentence still fits its card.
          class: [
            "reveal-card__response",
            spotlit && turning && "reveal-card__response--enter",
            !wrote && "reveal-card__response--none",
            wrote && wrote.length > 48 && "reveal-card__response--tiny",
            wrote &&
              wrote.length > 24 &&
              wrote.length <= 48 &&
              "reveal-card__response--small",
          ],
          text: wrote || "no answer",
        }),
        done
          ? h("div", {
              class: "reveal-card__ruling",
              text: `${player.writtenRuling ? "✓" : "✗"} ${
                player.writtenRuling ? "+" : "−"
              }${Math.abs(player.wager ?? 0)}`,
            })
          : h("div", { class: "reveal-card__ruling", text: "" }),
      );
    }),
  );

  return h(
    "div",
    { class: "final__reveal" },
    written.answerShown
      ? h(
          "div",
          { class: "winner" },
          h("div", { class: "winner__label", text: "The correct response" }),
          h("div", { class: "clue__answer", text: written.answer ?? "" }),
        )
      : null,
    cards,
  );
}
