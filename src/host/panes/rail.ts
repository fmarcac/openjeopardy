/**
 * The left rail: where we are on the board, and how players get in.
 *
 * Reference material, not controls. The minimap carries position only - no text
 * - because the host reads the board itself from the centre column.
 */

import { h } from "../../client/dom.js";
import type { ClientView } from "../../shared/views.js";
import { eyebrow, hint } from "../ui.js";

function renderMinimap(view: ClientView): HTMLElement {
  const board = view.board!;
  const rows = board.categories[0]?.tiles.length ?? 5;
  const map = h("div", {
    class: "minimap",
    style: { gridTemplateColumns: `repeat(${board.categories.length}, 1fr)` },
  });

  // Row-major, so the grid reads the same way the board does.
  for (let row = 0; row < rows; row += 1) {
    for (const category of board.categories) {
      const tile = category.tiles[row];
      if (!tile) continue;
      map.append(
        h("div", {
          class: [
            "minimap__cell",
            tile.played && "minimap__cell--played",
            tile.dailyDouble && !tile.played && "minimap__cell--dd",
          ],
        }),
      );
    }
  }

  return map;
}

export function renderRail(view: ClientView): HTMLElement {
  const pane = h("div", { class: "pane" });

  if (view.board) {
    pane.append(
      eyebrow("Board"),
      renderMinimap(view),
      h("div", { class: "round-badge", text: view.board.roundName }),
    );
  }

  pane.append(
    eyebrow("Room"),
    h("div", { class: "room-code", text: view.roomCode }),
    hint(view.joinUrl),
  );

  return pane;
}
