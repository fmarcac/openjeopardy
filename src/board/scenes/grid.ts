/** The board itself: the grid of tiles, and whose turn it is to pick. */

import { h } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { ClientView } from "../../shared/views.js";

export function renderGrid(
  view: ClientView,
  revealing: boolean,
): HTMLElement {
  const board = view.board;
  if (!board) return h("div");

  const rows = board.categories[0]?.tiles.length ?? 5;
  const grid = h("div", {
    class: ["grid", revealing && "grid--revealing"],
    style: { gridTemplateColumns: `repeat(${board.categories.length}, 1fr)` },
  });

  board.categories.forEach((category, columnIndex) => {
    const column = h("div", {
      class: "column",
      style: { "--rows": String(rows), "--col": String(columnIndex) },
    });
    column.append(
      h(
        "div",
        { class: "tile tile--category" },
        h("div", { class: "tile__category-text", text: category.name }),
      ),
    );
    category.tiles.forEach((tile, rowIndex) => {
      column.append(
        h(
          "div",
          {
            class: ["tile", tile.played && "tile--played"],
            style: { "--row": String(rowIndex) },
            "data-clue-id": tile.id,
          },
          h("div", { class: "tile__value", text: money(tile.value) }),
        ),
      );
    });
    grid.append(column);
  });

  return grid;
}

/**
 * Whose turn it is to choose. On the show the room can see who has the board
 * from where the camera is; here it has to be said out loud on screen, or the
 * host ends up repeating it before every single clue.
 */
export function renderOnTheClock(view: ClientView): HTMLElement {
  if (view.phase !== "board" && view.phase !== "categoryReveal")
    return h("div", { class: "on-deck" });

  const control = view.players.find((player) => player.hasControl);
  if (!control) {
    return h(
      "div",
      { class: "on-deck" },
      h("span", { class: "on-deck__label", text: "Prvo pitanje bira" }),
      h("span", { class: "on-deck__name", text: "voditelj" }),
    );
  }

  return h(
    "div",
    { class: "on-deck", style: playerTint(control.colorIndex) },
    h("span", { class: "on-deck__label", text: "Na redu je" }),
    h("span", {
      class: "on-deck__name on-deck__name--player",
      text: control.name,
    }),
  );
}

/**
 * Grow the clue out of the tile that was clicked rather than the middle of the
 * screen - the eye is already on that tile, so the clue arrives where it's
 * being looked at.
 */
export function clueOrigin(
  categoryIndex: number,
  rowIndex: number,
  view: ClientView,
): Record<string, string> {
  const columns = view.board?.categories.length ?? 6;
  const rows = view.board?.categories[0]?.tiles.length ?? 5;
  // +1 row for the category header, which is slightly taller than a clue row.
  const x = ((categoryIndex + 0.5) / columns) * 100;
  const y = ((rowIndex + 1.6) / (rows + 1.15)) * 100;
  return { "--origin-x": `${x}%`, "--origin-y": `${y}%` };
}
