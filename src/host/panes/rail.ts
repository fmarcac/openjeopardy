/**
 * The left rail: where we are on the board, and how players get in.
 *
 * Reference material, not controls. The minimap carries position only - no text
 * - because the host reads the board itself from the centre column.
 */

import { h } from "../../client/dom.js";
import {
  nextPreference,
  readPreference,
  setPreference,
  THEME_LABEL,
} from "../../client/theme.js";
import type { ClientView } from "../../shared/views.js";
import { button, eyebrow, hint, type Cockpit } from "../ui.js";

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

/**
 * Auto → Light → Dark, and back. The label reports the *preference*, not the
 * resolved theme, so "Auto" stays honest when the laptop flips at sunset.
 *
 * It relabels itself in place rather than asking for a re-render: this button
 * lives in the rail beside the room code, and a rebuild would blink the whole
 * pane every time somebody tries a theme on.
 */
function renderThemeToggle(): HTMLElement {
  const button = h("button", {
    class: "btn btn--quiet",
    text: THEME_LABEL[readPreference()],
    title: "Light, dark, or follow the system",
  });

  button.addEventListener("click", () => {
    const preference = nextPreference(readPreference());
    setPreference(preference);
    button.textContent = THEME_LABEL[preference];
  });

  return button;
}

/**
 * Auto mode, on the rail rather than in the stage.
 *
 * The rail is the one column that is on screen in every phase, which is the
 * requirement: the pacing can be handed over before the game starts and taken
 * back in the middle of it, without hunting for where the switch went.
 */
function renderAutoToggle({ view, act, context }: Cockpit): HTMLElement[] {
  const on = view.autoMode === true;

  /*
   * The number, in seconds, so the host can tell "about to move" apart from
   * "quietly stopped". Without it, auto mode's two legitimate resting states -
   * waiting on a ruling, and waiting on a square - look exactly like a hang.
   */
  const countdown = h("div", { class: "clock" });
  if (on && view.autoDueAt != null) {
    const value = h("div", { class: "clock__value", text: "" });
    countdown.append(value, h("div", { class: "hint", text: "until the next beat" }));
    context.countdown(view.autoDueAt, 8_000, (left) => {
      value.textContent = `${left.toFixed(1)}s`;
    });
  } else if (on) {
    countdown.append(h("div", { class: "hint", text: "Waiting on you" }));
  }

  return [
    eyebrow("Pacing"),
    hint(
      on
        ? "The room is running itself. Pick a square and rule on the answers - everything else moves on its own."
        : "You drive: open the buzzers, reveal, and return to the board yourself.",
    ),
    button({
      text: on ? "Auto - on" : "Auto - off",
      primary: on,
      onClick: () => act({ type: "setAutoMode", on: !on }),
    }),
    countdown,
  ];
}

export function renderRail(cockpit: Cockpit): HTMLElement {
  const { view } = cockpit;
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
    ...renderAutoToggle(cockpit),
    /*
     * The bindings, written down.
     *
     * A controller has no labels on it and the host is standing at a television
     * rather than reading a manual. Four lines on the one column that is always
     * on screen is cheaper than anybody having to remember which bumper is
     * which mid-clue.
     */
    eyebrow("Controller"),
    h("div", { class: "hint", html: "<kbd>LB</kbd> correct &nbsp; <kbd>RB</kbd> wrong" }),
    h("div", { class: "hint", html: "<kbd>A</kbd> pick / carry on" }),
    h("div", { class: "hint", html: "<kbd>B</kbd> nobody got it &nbsp; <kbd>Y</kbd> show answer" }),
    h("div", { class: "hint", html: "<kbd>D-pad</kbd> move around the board" }),
    eyebrow("Theme"),
    renderThemeToggle(),
  );

  return pane;
}
