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
import { money } from "../../client/format.js";
import { eyebrow } from "../ui.js";
import type { Cockpit } from "../ui.js";

export function renderPicker({ view, act, selection }: Cockpit): HTMLElement {
  const board = view.board;
  if (!board) return h("div");

  const rows = board.categories[0]?.tiles.length ?? 5;
  const picker = h("div", {
    class: "picker",
    style: {
      gridTemplateColumns: `repeat(${board.categories.length}, minmax(0, 1fr))`,
    },
  });

  for (const category of board.categories) {
    picker.append(h("div", { class: "picker__head", text: category.name }));
  }

  for (let row = 0; row < rows; row += 1) {
    for (const [column, category] of board.categories.entries()) {
      const tile = category.tiles[row];
      if (!tile) continue;
      picker.append(
        h("button", {
          class: [
            "picker__cell",
            tile.dailyDouble && !tile.played && "picker__cell--dd",
            // Where a controller's D-pad is pointing. Only drawn once a pad has
            // actually moved it, so a mouse-and-keyboard host never sees it.
            selection?.column === column &&
              selection?.row === row &&
              "picker__cell--selected",
          ],
          text: tile.played ? "" : money(tile.value),
          disabled: tile.played,
          title: tile.clue ?? "",
          onclick: () => act({ type: "pickClue", clueId: tile.id }),
        }),
      );
    }
  }

  return picker;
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
  const control = cockpit.view.players.find((player) => player.hasControl);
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
    renderPicker(cockpit),
  );
}
