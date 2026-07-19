/**
 * The board picker.
 *
 * Every cell is a direct child of one grid, so the rows line up regardless of
 * how many lines each category name wraps to. Laying this out as a row of
 * independent columns - the obvious approach - is what made it ragged: each
 * column sized its own header, so the $400 row sat at a different height in
 * every column. `src/client/boot.test.ts` asserts the flat shape.
 */

import { h } from "../../client/dom.js";
import { bindCountdown } from "../../client/countdown.js";
import { renderBoardGrid } from "../../client/grid.js";
import { PICK_WARNING_MS, PICK_WINDOW_MS } from "../../shared/rules.js";
import { BINDINGS, hint as bindingHint } from "../input.js";
import { eyebrow } from "../ui.js";
import type { Cockpit } from "../ui.js";

export function renderPicker({ view, act, selection }: Cockpit): HTMLElement {
  const board = view.board;
  if (!board) return h("div");

  return renderBoardGrid({
    block: "picker",
    categories: board.categories,
    onPick: (tile) => act({ type: "pickClue", clueId: tile.id }),
    decorate: (tile, { column, row }) => ({
      classes: [
        tile.dailyDouble && !tile.played && "picker__cell--dd",
        // Where a controller's D-pad is pointing. Only drawn once a pad has
        // actually moved it, so a mouse-and-keyboard host never sees it.
        selection?.column === column &&
          selection?.row === row &&
          "picker__cell--selected",
      ],
      title: tile.clue ?? "",
    }),
  });
}

/**
 * Whose turn it is, and the board as a backstop.
 *
 * The pick lives on the phone of whoever holds the board now, so this is
 * normally just a waiting screen. The grid stays underneath it because a
 * player whose phone has locked, gone flat, or wandered into the kitchen would
 * otherwise stop the night with no way out - and a stalled game is a far worse
 * failure than a host having one more thing on screen.
 */
export function renderPickPrompt(cockpit: Cockpit): HTMLElement {
  const { view, context } = cockpit;
  const control = view.players.find((player) => player.hasControl);

  // How long they have left, in seconds, so the host knows whether to prompt
  // them or just wait it out.
  const clock = h("div", { class: "clock" });
  if (view.pickDueAt !== null) {
    const value = h("div", { class: "clock__value", text: "" });
    const fill = h("div", { class: "clock__fill" });
    clock.append(value, h("div", { class: "clock__bar" }, fill));
    bindCountdown(
      context,
      { value, fill, urgentTarget: clock, urgentClass: "clock--urgent" },
      {
        deadline: view.pickDueAt,
        windowMs: PICK_WINDOW_MS,
        expired: "Passing it on",
        urgentAt: PICK_WARNING_MS / 1000,
      },
    );
  }

  return h(
    "div",
    { class: "setup" },
    eyebrow(control ? `${control.name} is picking` : "Pick the opening clue"),
    h("div", {
      class: "clue-read",
      text: control
        ? `The board is on ${control.name}'s phone. Pick here only if they cannot.`
        : "Nobody has the board yet, so this first one is yours.",
    }),
    clock,
    renderPicker(cockpit),
    // Where a controller host learns the board is theirs to drive too.
    h("div", { class: "hint", html: bindingHint(BINDINGS.pick) }),
  );
}
