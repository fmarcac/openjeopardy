/**
 * The board - the screen everybody in the room is looking at.
 *
 * It renders whatever the server sends and originates nothing, with two
 * exceptions: it plays the audio cues, and it watches the keyboard on behalf of
 * players seated at this machine rather than holding a phone.
 *
 * This module is only the wiring; each screen lives under `scenes/`.
 */

import "@fontsource/big-shoulders-display/latin-700.css";
import "@fontsource/big-shoulders-display/latin-ext-700.css";
import "@fontsource/big-shoulders-display/latin-800.css";
import "@fontsource/big-shoulders-display/latin-ext-800.css";
import "@fontsource/big-shoulders-display/latin-900.css";
import "@fontsource/big-shoulders-display/latin-ext-900.css";
import "@fontsource/bitter/latin-600.css";
import "@fontsource/bitter/latin-ext-600.css";
import "@fontsource/bitter/latin-700.css";
import "@fontsource/bitter/latin-ext-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-ext-400.css";
import "@fontsource/caveat/latin-600.css";
import "@fontsource/caveat/latin-ext-600.css";
import "../styles/tokens.css";
import "./board.css";

import QRCode from "qrcode";

import { audio } from "../audio/cues.js";
import { h } from "../client/dom.js";
import { applyTheme } from "../client/theme.js";
import {
  mountSurface,
  viewSignature,
  type RenderContext,
} from "../client/surface.js";
import type { GameEvent } from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { renderCornerClock } from "./scenes/clock.js";
import { renderClue, renderDailyDouble } from "./scenes/clue.js";
import { renderWritten } from "./scenes/final.js";
import {
  renderGrid,
  renderOnTheClock,
  renderShowcase,
  type Showcase,
} from "./scenes/grid.js";
import { renderIntro, renderLobby, renderRoundCard } from "./scenes/lobby.js";
import { renderPodiums, renderWinner } from "./scenes/podiums.js";
import { syncMusic } from "./music.js";

const root = document.getElementById("app")!;

// The board is a television. It is dark whatever the host's laptop is set to.
applyTheme("dark");

let qrDataUrl = "";
let offline = false;

/**
 * Sound needs a gesture, and this screen is the one nobody touches.
 *
 * A browser will not let a page play audio until somebody has interacted with
 * that page. The board lives on a television while the host works from a
 * laptop, so in an ordinary game night nothing ever clicks it - and every cue,
 * every sting and the whole think music simply never played, with nothing on
 * screen to say why.
 *
 * So it asks. The prompt stays up until a gesture has actually produced a
 * running audio context - not merely been received, because a gesture the
 * browser declines has to be followed by another one.
 */
let soundReady = false;

async function enableSound(): Promise<void> {
  if (soundReady) return;
  if (await audio.unlock()) {
    soundReady = true;
    board.refresh();
  }
}

/**
 * Every cue the room hears comes from this machine.
 *
 * The think music is deliberately absent: it is driven from state by
 * `syncMusic`, so a board that reconnects mid-clue still ends up with the right
 * thing playing. Only one-shot stings belong here.
 */
const CUES: Record<GameEvent["kind"], () => void> = {
  // Only ever fired for the player who actually won the buzz - a press before
  // the buzzers are live never reaches the server, so no amount of spamming
  // during the count-in makes a sound.
  buzz: () => audio.buzz(),
  correct: () => audio.correct(),
  wrong: () => audio.wrong(),
  dailyDouble: () => audio.dailyDouble(),
  clueOpened: () => audio.clueOpened(),
  buzzersOpen: () => audio.buzzersOpen(),
  timeUp: () => audio.timeUp(),
  // Losing a turn is the only thing here that takes something away without the
  // player doing anything, so the room hears both halves of it: the warning
  // while there is still time to act, and the handover itself.
  pickWarning: () => audio.pickWarning(),
  pickPassed: () => audio.pickPassed(),
  lockout: () => audio.lockout(),
  roundEnd: () => audio.roundEnd(),
  gameOver: () => audio.gameOver(),
  // Handled by syncMusic, from state.
  finalThink: () => {},
  // The count-in is silent on purpose: the host is still reading the clue.
  buzzArming: () => {},
};

/** The board, the players, and whoever has the board - under every screen. */
function shell(
  view: ClientView,
  context: RenderContext,
  showcase?: Showcase,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  fragment.append(
    renderGrid(view, showcase),
    showcase ? renderShowcase(view) : renderOnTheClock(view, context),
    renderPodiums(view),
  );
  return fragment;
}

function render(view: ClientView, context: RenderContext): Node {
  const frame = document.createDocumentFragment();

  if (offline)
    frame.append(h("div", { class: "offline", text: "Reconnecting…" }));
  // Unmissable, because a silent game night is worse than a banner.
  if (!soundReady)
    frame.append(
      h(
        "div",
        { class: "sound-prompt" },
        h("div", { class: "sound-prompt__icon", text: "🔊" }),
        h("div", { class: "sound-prompt__text", text: "Kliknite za zvuk" }),
      ),
    );
  // So a room full of bots is never mistaken for a room full of people.
  if (view.testMode)
    frame.append(h("div", { class: "test-badge", text: "Test mode" }));

  switch (view.phase) {
    case "lobby":
      frame.append(renderLobby(view, qrDataUrl));
      break;
    case "intro":
      frame.append(renderIntro(view));
      break;
    case "podium":
      frame.append(renderWinner(view), renderPodiums(view));
      break;
    // The square being uncovered, with the buy-in open over the top of it.
    case "dailyDoubleBuzz":
      frame.append(shell(view, context), renderDailyDouble(view, context));
      break;
    // Every written round draws the same scene: Final Jeopardy!, and a Daily
    // Double, which now runs the same four beats.
    case "dailyDoubleWager":
    case "dailyDoubleClue":
    case "dailyDoubleReveal":
    case "finalWager":
    case "finalClue":
    case "finalReveal":
      frame.append(shell(view, context), renderWritten(view, context));
      break;
    case "roundEnd":
      frame.append(
        shell(view, context),
        renderRoundCard(view.board?.roundName ?? "", "Round complete"),
      );
      break;
    case "categoryReveal":
      frame.append(shell(view, context, { index: view.categoryRevealIndex }));
      break;
    case "clue":
    case "clueResolved":
      frame.append(shell(view, context), renderClue(view, context));
      break;
    default:
      frame.append(shell(view, context));
  }

  /*
   * The corner clock, over everything.
   *
   * Appended last and positioned over the scene rather than placed inside one,
   * because it belongs to the room rather than to any phase: it is the same
   * corner in the lobby, on the board, under a clue and through Final, and
   * that constancy is the whole point of it. Scenes keep their own clocks -
   * the 3-2-1, the bar on a clue, the ring on a written round - and this one
   * answers "how long have we got?" without the room having to know which
   * scene it is looking at.
   */
  const corner = renderCornerClock(view, context);
  if (corner) frame.append(corner);

  return frame;
}

const board = mountSurface({
  surface: "board",
  root,
  signature: (view) =>
    `${viewSignature(view)}|${offline}|${qrDataUrl.length}|${soundReady}`,
  render,
  // Music follows the state, not the events - see `music.ts`.
  onView: (view) => syncMusic(view),
  onWelcome: ({ joinUrl }, { refresh }) => {
    void QRCode.toDataURL(joinUrl, {
      margin: 1,
      width: 512,
      color: { dark: "#04061FFF", light: "#F2ECDDFF" },
    }).then((url) => {
      qrDataUrl = url;
      refresh();
    });
  },
  onStatus: (status, { refresh }) => {
    offline = status !== "open";
    refresh();
  },
  onEvent: (event) => CUES[event.kind](),
});

// Registered after the mount, like every other listener here: `enableSound`
// calls `board.refresh()`, and nothing may reach that binding before it exists.
// Deliberately not `once` - until it works, every interaction is another chance.
for (const type of ["pointerdown", "keydown", "touchstart"] as const) {
  window.addEventListener(type, () => void enableSound());
}

/** Players seated at this keyboard buzz with their assigned key. */
window.addEventListener("keydown", (event) => {
  const view = board.view;
  if (event.repeat || !view) return;
  const key = event.key.toLowerCase();
  const player = view.players.find(
    (candidate) =>
      candidate.kind === "keyboard" && candidate.key?.toLowerCase() === key,
  );
  if (!player) return;
  event.preventDefault();
  board.send({
    type: "keyboardBuzz",
    playerId: player.id,
    pressedAt: board.serverNow(),
  });
});
