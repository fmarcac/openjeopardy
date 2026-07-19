/**
 * The phone.
 *
 * The player is watching the television, not this. Everything here follows from
 * that: the button is the whole screen, the state is carried by colour rather
 * than by words, and the moment the buzzers go live the phone changes colour
 * *and* vibrates - a buzz in the hand is the only cue that reaches someone whose
 * eyes are somewhere else.
 *
 * This module is only the wiring. What the button *is* lives in `modes.ts`, how
 * it looks in `buzzer.ts`, and everything else on the screen in `panels.ts`.
 */

import "@fontsource/big-shoulders-display/800.css";
import "@fontsource/big-shoulders-display/900.css";
import "@fontsource/bitter/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/caveat/600.css";
import "../styles/tokens.css";
import "./buzz.css";

import { audio } from "../audio/cues.js";
import { h } from "../client/dom.js";
import { mountSurface, type RenderContext } from "../client/surface.js";
import { startTheme } from "../client/theme.js";
import type { ClientView } from "../shared/views.js";
import { nudgeTooEarly, renderBuzzer } from "./buzzer.js";
import { currentMode, currentPanel, waitingMessage } from "./modes.js";
import {
  renderFinalResponse,
  renderHeader,
  renderJoin,
  renderStatus,
  renderWager,
  renderWaiting,
} from "./panels.js";

const root = document.getElementById("app")!;

// The phone has no theme control of its own - it follows whatever the handset
// is set to, which at a party is usually the right answer already.
startTheme();

/** Set the instant we send a buzz, so the button reacts before the server replies. */
let buzzSentForClue: string | null = null;
let online = false;

document.addEventListener("pointerdown", () => audio.unlock(), { once: true });

function press(view: ClientView, context: RenderContext, redraw: () => void) {
  return () => {
    if (!view.clue) return;

    // Not live yet. The press costs nothing and makes no sound, but it must
    // still be answered - see `nudgeTooEarly`.
    if (!view.me?.canBuzz) return nudgeTooEarly();

    // Stamp the press against the server's clock, not this phone's, so a slow
    // connection costs nothing.
    context.send({ type: "buzz", pressedAt: context.serverNow() });
    buzzSentForClue = view.clue.id;
    redraw();
  };
}

/**
 * Everything that changes the shape of the screen, and nothing that merely
 * ticks. Deadlines are animated in place, so they must stay out of this.
 */
function signature(view: ClientView): string {
  const me = view.me;
  if (!me) return `join|${view.roomCode}|${online}`;
  return [
    currentPanel(view),
    currentMode(view, buzzSentForClue),
    me.beatenBy ?? "",
    me.score,
    me.name,
    online,
    waitingMessage(view) ?? "",
    view.final?.text ?? "",
  ].join("|");
}

function render(view: ClientView, context: RenderContext): Node {
  const frame = document.createDocumentFragment();

  if (!view.me) {
    frame.append(renderJoin(view, context));
    return frame;
  }

  frame.append(renderHeader(view));

  switch (currentPanel(view)) {
    case "wager":
      frame.append(renderWager(view, context));
      break;
    case "final":
      frame.append(renderFinalResponse(view, context));
      break;
    case "waiting":
      frame.append(renderWaiting(waitingMessage(view)!));
      break;
    case "buzzer":
      frame.append(
        renderBuzzer(
          view,
          currentMode(view, buzzSentForClue),
          context,
          press(view, context, () => phone.refresh()),
        ),
      );
      break;
  }

  frame.append(renderStatus(view, online));
  return frame;
}

const phone = mountSurface({
  surface: "buzz",
  root,
  signature,
  render,
  placeholder: () =>
    h("div", { class: "join" }, h("div", { class: "status", text: "Connecting…" })),
  onView: (next, previous) => {
    // A new clue clears the local "I already buzzed" flag.
    if (next.clue?.id !== previous?.clue?.id) buzzSentForClue = null;
  },
  onStatus: (status, { refresh }) => {
    online = status === "open";
    refresh();
  },
  onEvent: (event) => {
    // A phone in a pocket is a speaker nobody wants; only this player's own
    // outcomes make a sound. The room's audio comes from the board.
    const me = phone.view?.me;
    if (me && event.kind === "lockout" && event.playerId === me.id)
      audio.lockout();
  },
});
