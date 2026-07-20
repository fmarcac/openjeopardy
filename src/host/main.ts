/**
 * The host cockpit.
 *
 * Three columns, all visible at once: where we are on the board, what is live
 * right now and how to rule on it, and who is playing. The host never changes
 * mode or scrolls to find a control - under time pressure, hunting for a button
 * is the failure.
 *
 * This module is only the wiring; each column lives under `panes/`.
 */

import "@fontsource/big-shoulders-display/latin-700.css";
import "@fontsource/big-shoulders-display/latin-ext-700.css";
import "@fontsource/big-shoulders-display/latin-800.css";
import "@fontsource/big-shoulders-display/latin-ext-800.css";
import "@fontsource/bitter/latin-600.css";
import "@fontsource/bitter/latin-ext-600.css";
import "@fontsource/bitter/latin-700.css";
import "@fontsource/bitter/latin-ext-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-ext-400.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-ext-600.css";
import "../styles/tokens.css";
import "./host.css";

import { h } from "../client/dom.js";
import { byStanding, money, playerTint } from "../client/format.js";
import {
  mountSurface,
  viewSignature,
  type RenderContext,
} from "../client/surface.js";
import { startTheme } from "../client/theme.js";
import type { HostAction } from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { renderPlayers } from "./panes/players.js";
import { renderRail } from "./panes/rail.js";
import { renderStage } from "./panes/stage.js";
import { installGamepad } from "./gamepad.js";
import { isHandheld, onLayoutChange } from "./layout.js";
import { lastInput, onInputChange } from "./input.js";
import { installShortcuts } from "./shortcuts.js";
import type { Cockpit } from "./ui.js";

const root = document.getElementById("app")!;

// Before the first paint, so the cockpit never flashes the wrong theme.
startTheme();

/** The last thing that went wrong, shown until the host does anything else. */
let notice = "";

function act(action: HostAction): void {
  if (notice) {
    notice = "";
    cockpit.refresh();
  }
  cockpit.send({ type: "host", action });
}

/** Reading a dropped file is the one place the cockpit can fail on its own. */
async function loadFile(file: File): Promise<void> {
  try {
    const text = await file.text();
    act({ type: "loadGame", file: JSON.parse(text) });
  } catch (error) {
    notice = `Couldn't read ${file.name} - ${(error as Error).message}`;
    cockpit.refresh();
  }
}

/*
 * Where a controller's D-pad is pointing on the board.
 *
 * Null until a pad actually moves it, so a host on a mouse and keyboard never
 * sees a highlight they did not ask for. Cleared whenever the board changes
 * underneath it - a selection left pointing at a square that has since been
 * played is worse than no selection at all.
 */
let selection: { column: number; row: number } | null = null;

/** Move the selection, clamped to the board, skipping nothing. */
function moveSelection(dx: number, dy: number): void {
  const board = cockpit.view?.board;
  if (!board) return;
  const columns = board.categories.length;
  const rows = board.categories[0]?.tiles.length ?? 0;
  if (columns === 0 || rows === 0) return;

  // The first nudge lands on the top-left rather than moving from nowhere.
  const from = selection ?? { column: 0, row: 0 };
  selection = selection
    ? {
        column: Math.min(columns - 1, Math.max(0, from.column + dx)),
        row: Math.min(rows - 1, Math.max(0, from.row + dy)),
      }
    : from;
  cockpit.refresh();
}

/** Pick the selected square. False if there is nothing there to pick. */
function pickSelection(): boolean {
  const board = cockpit.view?.board;
  if (!board || !selection) return false;
  const tile = board.categories[selection.column]?.tiles[selection.row];
  if (!tile || tile.played) return false;
  act({ type: "pickClue", clueId: tile.id });
  return true;
}

/**
 * The scores, small enough to live in the top bar on a phone.
 *
 * The players column is a collapsed section down there, and a host should not
 * have to open a drawer to answer "what is Ana on?" - it is the question the
 * room asks most. Scrolls sideways rather than wrapping, so six players do not
 * push the clue off the screen.
 */
function renderScoreStrip(view: ClientView): HTMLElement {
  return h(
    "div",
    { class: "topbar__scores" },
    // Same order as the rail below, so the two halves of one screen do not
    // disagree about who is winning.
    ...byStanding(view.players).map((player) =>
      h(
        "div",
        {
          class: [
            "topbar__score",
            player.hasControl && "topbar__score--control",
          ],
          style: playerTint(player.colorIndex),
        },
        h("span", { class: "topbar__name", text: player.name }),
        h("span", { class: "topbar__money", text: money(player.score) }),
      ),
    ),
  );
}

/**
 * The bar a phone gets instead of a left rail: where we are, and who is on what.
 *
 * Everything else the rail carries is reference material and moves into the
 * collapsed sections at the foot of the page. This is the part that has to be
 * true at a glance while the host is reading a clue out loud.
 */
function renderTopBar(view: ClientView): HTMLElement {
  return h(
    "div",
    { class: "topbar" },
    h(
      "div",
      { class: "topbar__line" },
      h("span", {
        class: "topbar__round",
        text: view.board?.roundName ?? "Jeopardy!",
      }),
      h("span", { class: "topbar__code", text: view.roomCode }),
    ),
    renderScoreStrip(view),
  );
}

/**
 * A section the host can put away.
 *
 * `<details>` rather than a toggle of our own: it keeps its own open state
 * across the rebuilds this surface does constantly, which a `let` up here would
 * not, and it is a real disclosure widget to a screen reader for free.
 */
function collapsible(label: string, body: HTMLElement): HTMLElement {
  return h(
    "details",
    { class: "drawer" },
    h("summary", { class: "drawer__summary", text: label }),
    body,
  );
}

function render(view: ClientView, context: RenderContext): Node {
  const panes: Cockpit = { view, context, act, selection };
  const frame = document.createDocumentFragment();
  const stage = renderStage(panes, notice, (file) => void loadFile(file));

  /*
   * The dev server is running code older than the source on disk.
   *
   * Vite reloads the browser and not the room, so from here the game simply
   * behaves as though the last few fixes were never made. It is the only
   * condition in the app that makes correct code look broken, so it is said
   * plainly, at the top of the screen the person is already looking at.
   */
  if (view.serverStale)
    frame.append(
      h(
        "div",
        { class: "stale-banner" },
        h("strong", { text: "Server code changed. " }),
        h("span", {
          text: "The browser has it and this room does not - restart the dev server.",
        }),
      ),
    );

  /*
   * On a phone the cockpit is one column with the stage at the top, because
   * the stage is the only part that is ever urgent. The two reference columns
   * become sections at the foot of the page, closed until they are wanted -
   * three columns stacked in full is a page nobody can find anything on.
   */
  if (isHandheld()) {
    frame.append(
      renderTopBar(view),
      stage,
      collapsible("Players & scoring", renderPlayers(panes)),
      collapsible("Board, room & settings", renderRail(panes)),
    );
    return frame;
  }

  frame.append(renderRail(panes), stage, renderPlayers(panes));
  return frame;
}

const cockpit = mountSurface({
  surface: "host",
  root,
  // The hints change with the device, so the device is part of what is on
  // screen - without it the cockpit would keep drawing the old bindings.
  signature: (view) =>
    [
      viewSignature(view),
      notice,
      `${selection?.column}:${selection?.row}`,
      lastInput(),
      // The layout is structural, not a stylesheet, so crossing the breakpoint
      // has to rebuild rather than restyle.
      isHandheld(),
    ].join("|"),
  render,
  onView: (next, previous) => {
    // A selection pointing at a square that has since been played, or at a
    // board that no longer exists, is worse than none at all.
    if (next.phase !== "board" || next.roundIndex !== previous?.roundIndex)
      selection = null;
  },
  onError: (message, { refresh }) => {
    notice = message;
    refresh();
  },
});

onInputChange(() => cockpit.refresh());
onLayoutChange(() => cockpit.refresh());
installShortcuts(() => cockpit.view, act);
installGamepad({
  view: () => cockpit.view,
  act,
  moveSelection,
  pickSelection,
});
