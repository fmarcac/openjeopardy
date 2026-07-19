/**
 * The clue on screen, and the three clocks that can be running under it.
 *
 * The countdowns are driven by `context.countdown`, which writes into text nodes
 * and CSS custom properties from a shared animation frame. Nothing here is
 * rebuilt on a tick.
 */

import { h } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
} from "../../shared/protocol.js";
import type { ClientView } from "../../shared/views.js";
import { clueOrigin } from "./grid.js";

/**
 * The clue whose zoom-out has already played. Without this the overlay replays
 * its animation every time anything changes - so the clue visibly re-zooms the
 * instant someone buzzes, which looks broken.
 */
let animatedClueId: string | null = null;
/** The same, for the Daily Double splash, which now fills up while it is open. */
let animatedDailyDoubleId: string | null = null;

/** A labelled bar with a number over it, the shape both clue clocks share. */
function meter(label: string, wide = false): {
  element: HTMLElement;
  value: HTMLElement;
  fill: HTMLElement;
} {
  const value = h("div", { class: "countdown__value", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const element = h(
    "div",
    { class: ["countdown", wide && "countdown--wide"] },
    h("div", { class: "countdown__label", text: label }),
    value,
    h("div", { class: "countdown__bar" }, fill),
  );
  return { element, value, fill };
}

const setFill = (element: HTMLElement, progress: number) =>
  element.style.setProperty("--fill", String(progress));

/**
 * Who rang in, and how fast, on the clue screen itself.
 *
 * This has to live here rather than over the podiums. The clue is a fixed,
 * full-screen overlay, so the lecterns underneath it are completely covered for
 * the whole time buzzing is happening - the chips over the podiums render
 * perfectly and nobody ever sees one. The room is looking at the clue, so the
 * times belong on the clue.
 *
 * Fastest first, winner picked out. The margin is the story: `184ms` next to
 * `219ms` is why the room shouts, and neither number means anything alone.
 */
function renderRace(view: ClientView): HTMLElement | null {
  if (view.buzzRace.length === 0) return null;

  const strip = h("div", { class: "race" });
  view.buzzRace.forEach((entry, index) => {
    const player = view.players.find((p) => p.id === entry.playerId);
    strip.append(
      h(
        "div",
        {
          class: ["race__chip", index === 0 && "race__chip--won"],
          style: player ? playerTint(player.colorIndex) : {},
        },
        h("span", { class: "race__name", text: entry.name }),
        h("span", {
          class: "race__time",
          text: `${Math.round(entry.offsetMs)}ms`,
        }),
        index > 0
          ? h("span", {
              class: "race__gap",
              text: `+${Math.round(entry.deltaMs)}ms`,
            })
          : null,
      ),
    );
  });

  return strip;
}

function renderFooter(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const footer = h("div", { class: "clue__footer" });
  const answering = view.players.find((player) => player.isAnswering);

  if (answering) {
    // Who is on the hook, and how long they have left to say something.
    const clock = meter("Vrijeme za odgovor");
    footer.append(
      h("div", {
        class: "clue__answering",
        style: playerTint(answering.colorIndex),
        text: answering.name,
      }),
      clock.element,
    );
    context.countdown(view.answerDueAt, ANSWER_WINDOW_MS, (left, progress) => {
      clock.value.textContent = `${left.toFixed(1)}s`;
      clock.value.classList.toggle("countdown__value--urgent", left < 5);
      setFill(clock.fill, progress);
    });
    return footer;
  }

  if (view.buzzArming) {
    // The count-in, so the room sees the exact instant the buzzers go live.
    const count = h("div", { class: "clue__count", text: "" });
    const fill = h("div", { class: "countdown__fill" });
    footer.append(
      count,
      h(
        "div",
        { class: "countdown" },
        h("div", { class: "countdown__label", text: "Zvona se otvaraju" }),
        h("div", { class: "countdown__bar" }, fill),
      ),
    );
    context.countdown(view.buzzOpensAt, BUZZ_ARM_MS, (left, progress) => {
      count.textContent = left > 0 ? String(Math.ceil(left)) : "Sad!";
      setFill(fill, progress);
    });
    return footer;
  }

  if (view.buzzersOpen) {
    // How long is left to ring in, as a number as well as a bar - ten seconds
    // is long enough that a bar alone stops being legible as "hurry up".
    const clock = meter("Vrijeme za zvono", true);
    footer.append(clock.element);
    context.countdown(view.buzzClosesAt, BUZZ_WINDOW_MS, (left, progress) => {
      clock.value.textContent = `${left.toFixed(1)}s`;
      clock.value.classList.toggle("countdown__value--urgent", left < 3);
      setFill(clock.fill, progress);
    });
  }

  return footer;
}

export function renderClue(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const clue = view.clue;
  if (!clue) return h("div");

  const body = h("div", { class: "clue__body" });
  if (clue.image)
    body.append(h("img", { class: "clue__media", src: clue.image, alt: "" }));
  body.append(h("div", { class: "clue__text", text: clue.text }));
  if (clue.answer)
    body.append(h("div", { class: "clue__answer", text: clue.answer }));
  if (clue.audio)
    body.append(
      h("audio", { src: clue.audio, autoplay: "true", controls: "true" }),
    );

  // The zoom only plays when the clue first appears, not on every state push.
  const fresh = animatedClueId !== clue.id;
  animatedClueId = clue.id;

  return h(
    "div",
    {
      class: ["clue", !fresh && "clue--settled"],
      style: clueOrigin(clue.categoryIndex, clue.rowIndex, view),
    },
    h(
      "div",
      { class: "clue__meta" },
      h("span", { text: clue.category }),
      h("span", {
        text: clue.dailyDouble ? "Daily Double" : money(clue.value),
      }),
    ),
    body,
    h(
      "div",
      { class: "clue__foot-stack" },
      renderRace(view),
      renderFooter(view, context),
    ),
  );
}

/**
 * The square being uncovered, and the door being held open.
 *
 * The splash used to name one player and tell them to wager, because the show
 * gives the Daily Double to whoever found it. It is a buy-in now: everybody can
 * play, so the screen calls for the room rather than for one person, and shows
 * the field filling up as thumbs land.
 */
export function renderDailyDouble(view: ClientView): HTMLElement {
  const inField = view.written?.revealOrder ?? [];
  const names = view.players
    .filter((player) => inField.includes(player.id))
    .map((player) => player.name);

  /*
   * The splash lands once, when the square is uncovered - not again every time
   * somebody buys in.
   *
   * The board rebuilds its DOM on every state push, so a CSS animation on a
   * just-recreated element runs from the beginning again. With the field now
   * filling up live underneath it, that meant the whole card flew in afresh on
   * every buzz instead of a name quietly joining the list. Same fix as the clue
   * overlay's zoom, and for the same reason.
   */
  const fresh = animatedDailyDoubleId !== view.clue?.id;
  animatedDailyDoubleId = view.clue?.id ?? null;

  return h(
    "div",
    { class: ["daily-double", !fresh && "daily-double--settled"] },
    h(
      "div",
      {},
      h("div", { class: "daily-double__title", text: "Daily Double" }),
      h("div", { class: "daily-double__sub", text: "Buzz in to play" }),
      h(
        "div",
        { class: "daily-double__field" },
        // A name at a time, each animating itself in as it arrives. The ones
        // already there are untouched, which is the whole point.
        ...names.map((name) =>
          h("span", { class: "daily-double__name", text: name }),
        ),
        names.length === 0
          ? h("span", { class: "daily-double__waiting", text: "Nobody in yet" })
          : null,
      ),
    ),
  );
}
