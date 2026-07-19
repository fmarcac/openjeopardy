/** The board itself: the grid of tiles, and whose turn it is to pick. */

import { h, isNew } from "../../client/dom.js";
import { money, playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import { PICK_WARNING_MS, PICK_WINDOW_MS } from "../../shared/protocol.js";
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
        // Only when the showcase actually reaches this one: the board is
        // rebuilt on every state push and the drop would replay each time.
        state === "current" &&
          isNew("showcase", String(showcase?.index)) &&
          "column--current--enter",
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
/**
 * The seconds left to choose - a number *and* a bar, like every other clock.
 *
 * A number says how long; a bar says how much of it is gone without being read.
 * Across a room the bar is what registers in peripheral vision, so a clock with
 * only one of the two is half a clock.
 */
function renderPickClock(
  view: ClientView,
  context: RenderContext,
  card: HTMLElement,
): HTMLElement | null {
  if (view.pickDueAt === null) return null;

  const value = h("div", { class: "on-deck__clock", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const clock = h(
    "div",
    { class: "on-deck__timer" },
    value,
    h("div", { class: "countdown__bar on-deck__bar" }, fill),
  );

  context.countdown(view.pickDueAt, PICK_WINDOW_MS, (left, progress) => {
    value.textContent = `${left.toFixed(1)}s`;
    // The warning window, matching the cue the room hears at the same moment.
    const urgent = left * 1000 < PICK_WARNING_MS;
    value.classList.toggle("on-deck__clock--urgent", urgent);
    clock.classList.toggle("on-deck__timer--urgent", urgent);
    // The card itself, not just the number - this is the whole strip going red
    // rather than a small figure changing colour in the corner of it.
    card.classList.toggle("on-deck--urgent", urgent);
    fill.style.setProperty("--fill", String(progress));
  });

  return clock;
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

  /*
   * Whose turn it is, at the size the question deserves.
   *
   * This was a caption - a small grey label and a name barely larger than it -
   * for the one fact the room needs while nothing is happening. The pick lives
   * on a phone nobody else can see now, so the board is the *only* place this
   * is legible from, and it was the smallest thing on screen.
   *
   * So it is a card in the player's own colour, at podium weight, with their
   * clock beside it. Big enough to answer "whose go is it?" from a sofa without
   * anybody asking.
   */
  const card = h(
    "div",
    {
      class: [
        "on-deck",
        "on-deck--live",
        isNew("on-deck", control.id) && "on-deck--enter",
      ],
      style: playerTint(control.colorIndex),
    },
    h(
      "div",
      { class: "on-deck__who" },
      h("span", { class: "on-deck__label", text: "Na redu je" }),
      h("span", {
        class: ["on-deck__name", "on-deck__name--player"],
        text: control.name,
      }),
    ),
  );

  // Their clock, where the room can see it. Running it out passes the board
  // on, so it is telegraphed rather than arriving as a surprise.
  const clock = renderPickClock(view, context, card);
  if (clock) card.append(clock);
  return card;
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
