/** The board itself: the grid of tiles, and whose turn it is to pick. */

import { h, isNew } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import { PICK_WINDOW_MS } from "../../shared/protocol.js";
import type { ClientView } from "../../shared/views.js";

/**
 * During the opening showcase the grid is drawn one category at a time: the one
 * being read is lit, the ones behind it have settled, and the ones ahead are
 * still blank panels. `index` is the category currently being read.
 */
export interface Showcase {
  readonly index: number;
}

export function renderGrid(
  view: ClientView,
  showcase?: Showcase,
): HTMLElement {
  const board = view.board;
  if (!board) return h("div");

  const rows = board.categories[0]?.tiles.length ?? 5;
  const grid = h("div", {
    class: ["grid", showcase && "grid--showcase"],
    style: { gridTemplateColumns: `repeat(${board.categories.length}, 1fr)` },
  });

  board.categories.forEach((category, columnIndex) => {
    const state = !showcase
      ? "live"
      : columnIndex < showcase.index
        ? "done"
        : columnIndex === showcase.index
          ? "current"
          : "pending";

    const column = h("div", {
      class: [
        "column",
        state === "current" && "column--current",
        state === "pending" && "column--pending",
      ],
      style: { "--rows": String(rows), "--col": String(columnIndex) },
    });

    column.append(
      h(
        "div",
        { class: "tile tile--category" },
        h("div", {
          class: "tile__category-text",
          // A category not yet read stays blank, the way the set holds them
          // behind the panels until the announcer gets to them.
          text: state === "pending" ? "" : category.name,
        }),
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
 * The caption under the showcase: the category being read, big, with its
 * position in the run so the room can see how many are left.
 *
 * This is the bit that was missing. The opening used to be two presses of
 * Continue and a board appearing fully formed, which gave the room nothing to
 * watch and the host nothing to read out.
 */
export function renderShowcase(view: ClientView): HTMLElement {
  const categories = view.board?.categories ?? [];
  const index = Math.min(view.categoryRevealIndex, categories.length - 1);
  const category = categories[index];
  if (!category) return h("div", { class: "showcase" });

  const values = category.tiles.map((tile) => tile.value);
  const range =
    values.length > 0
      ? `${money(Math.min(...values))} - ${money(Math.max(...values))}`
      : "";

  return h(
    "div",
    { class: "showcase" },
    h("div", {
      class: "showcase__count",
      text: `${index + 1} / ${categories.length}`,
    }),
    h("div", { class: "showcase__name", text: category.name }),
    h("div", { class: "showcase__range", text: range }),
  );
}

/**
 * Whose turn it is to choose. On the show the room can see who has the board
 * from where the camera is; here it has to be said out loud on screen, or the
 * host ends up repeating it before every single clue.
 */
/** The seconds left to choose, or nothing when no clock is running. */
function renderPickClock(
  view: ClientView,
  context: RenderContext,
): HTMLElement | null {
  if (view.pickDueAt === null) return null;
  const value = h("span", { class: "on-deck__clock", text: "" });
  context.countdown(view.pickDueAt, PICK_WINDOW_MS, (left) => {
    value.textContent = `${left.toFixed(1)}s`;
    value.classList.toggle("on-deck__clock--urgent", left < 4);
  });
  return value;
}

export function renderOnTheClock(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  if (view.phase !== "board") return h("div", { class: "on-deck" });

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
      class: [
        "on-deck__name",
        "on-deck__name--player",
        // Rises when the board changes hands, not on every push while they
        // are still deciding - and the pick clock pushes plenty.
        isNew("on-deck", control.id) && "on-deck__name--enter",
      ],
      text: control.name,
    }),
    // Their clock, where the room can see it. The pick sits on a phone nobody
    // else can look at, so without this the board just waits with no reason
    // given - and running it out passes the board on, which needs warning.
    renderPickClock(view, context),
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
