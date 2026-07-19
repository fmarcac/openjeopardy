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

function render(view: ClientView, context: RenderContext): Node {
  const panes: Cockpit = { view, context, act };
  const frame = document.createDocumentFragment();
  frame.append(
    renderRail(panes),
    renderStage(panes, notice, (file) => void loadFile(file)),
    renderPlayers(panes),
  );
  return frame;
}

const cockpit = mountSurface({
  surface: "host",
  root,
  signature: (view) => `${viewSignature(view)}|${notice}`,
  render,
  onError: (message, { refresh }) => {
    notice = message;
    refresh();
  },
});

installShortcuts(() => cockpit.view, act);
