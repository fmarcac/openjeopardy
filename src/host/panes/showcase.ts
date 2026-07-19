/**
 * The opening showcase, from the host's side.
 *
 * The board is reading one category at a time and waiting to be told to move
 * on, so this pane's job is to give the host something to say: the name that is
 * up on screen, what is actually in it, and one button to go on with. It used
 * to be a bare "Continue", which is why the opening was two blind presses and
 * a board that simply appeared.
 */

import { h } from "../../client/dom.js";
import { money } from "../../client/format.js";
import type { ClientView } from "../../shared/views.js";
import { BINDINGS, hint as bindingHint } from "../input.js";
import {
  carryOn,
  actions,
  button,
  eyebrow,
  hint,
  type Cockpit,
} from "../ui.js";

/** A peek at the clues in the category being read, so the host can pitch it. */
function renderPeek(view: ClientView, index: number): HTMLElement | null {
  const category = view.board?.categories[index];
  if (!category) return null;

  const list = h("div", { class: "wager-list" });
  for (const tile of category.tiles) {
    list.append(
      h(
        "div",
        { class: "peek" },
        h("span", { class: "peek__value", text: money(tile.value) }),
        h("span", {
          class: "peek__clue",
          // The host's board carries the clues; nobody else's does.
          text: tile.clue ?? "",
        }),
        tile.dailyDouble
          ? h("span", { class: "tag tag--control", text: "★ DD" })
          : null,
      ),
    );
  }
  return list;
}

export function renderShowcase(cockpit: Cockpit): HTMLElement {
  const { view, act } = cockpit;
  const categories = view.board?.categories ?? [];
  const total = categories.length;
  const index = Math.min(view.categoryRevealIndex, Math.max(0, total - 1));
  const category = categories[index];
  const last = index >= total - 1;

  return h(
    "div",
    { class: "setup setup--fill" },
    eyebrow(`Category ${index + 1} of ${total}`),
    h("div", {
      class: "showcase-name",
      text: category?.name ?? "",
    }),
    hint(
      "This is up on the board now. Read it out, say something about it, then move on.",
    ),
    renderPeek(view, index),
    actions(
      button({
        text: last ? "That's the board - let's play" : "Next category",
        primary: carryOn(view),
        onClick: () => act({ type: "advanceIntro" }),
      }),
      !last &&
        button({
          text: "Skip the rest",
          onClick: () => act({ type: "skipReveal" }),
        }),
    ),
    h("div", {
      class: "hint",
      html: bindingHint(BINDINGS.nextCategory, BINDINGS.skip),
    }),
  );
}

/** The title card, before the showcase starts. */
export function renderOpening({ view, act }: Cockpit): HTMLElement {
  return h(
    "div",
    { class: "setup" },
    eyebrow("Opening"),
    h("div", {
      class: "clue-read",
      text: "The title is up on the board. When the room has settled, walk them through the categories.",
    }),
    actions(
      button({
        text: "Show the categories",
        primary: carryOn(view),
        onClick: () => act({ type: "advanceIntro" }),
      }),
      button({
        text: "Skip to the board",
        onClick: () => act({ type: "skipReveal" }),
      }),
    ),
  );
}
