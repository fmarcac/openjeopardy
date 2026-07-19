/**
 * The board - the screen everybody in the room is looking at.
 *
 * It renders whatever the server sends and originates nothing, with two
 * exceptions: it plays the audio cues, and it watches the keyboard on behalf of
 * players seated at this machine rather than holding a phone.
 */

import "@fontsource/big-shoulders-display/700.css";
import "@fontsource/big-shoulders-display/800.css";
import "@fontsource/big-shoulders-display/900.css";
import "@fontsource/bitter/600.css";
import "@fontsource/bitter/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/caveat/600.css";
import "../styles/tokens.css";
import "./board.css";

import QRCode from "qrcode";

import { audio } from "../audio/cues.js";
import { Connection } from "../client/net.js";
import { Countdown, onTick } from "../client/clock.js";
import {
  animateNumber,
  h,
  money,
  playerColor,
  viewSignature,
} from "../client/dom.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";

const root = document.getElementById("app")!;

let view: ClientView | null = null;
let qrDataUrl = "";
/** Previous scores, so the podiums can count rather than jump. */
const lastScores = new Map<string, number>();
let offline = false;
let builtSignature = "";
let stopTicker: (() => void) | null = null;
/**
 * The clue whose zoom-out has already played. Without this the overlay replays
 * its animation every time anything changes - so the clue visibly re-zooms the
 * instant someone buzzes, which looks broken.
 */
let animatedClueId: string | null = null;

const connection = new Connection("board", {
  onView: (next) => {
    view = next;
    render();
  },
  onWelcome: ({ joinUrl }) => {
    void QRCode.toDataURL(joinUrl, {
      margin: 1,
      width: 512,
      color: { dark: "#04061FFF", light: "#F2ECDDFF" },
    }).then((url) => {
      qrDataUrl = url;
      render();
    });
  },
  onStatus: (status) => {
    offline = status !== "open";
    render();
  },
  onEvent: (event) => {
    switch (event.kind) {
      case "buzz":
        return audio.buzz();
      case "correct":
        return audio.correct();
      case "wrong":
        return audio.wrong();
      case "dailyDouble":
        return audio.dailyDouble();
      case "clueOpened":
        return audio.clueOpened();
      case "buzzersOpen":
        return audio.buzzersOpen();
      case "timeUp":
        return audio.timeUp();
      case "lockout":
        return audio.lockout();
      case "roundEnd":
        return audio.roundEnd();
      case "gameOver":
        return audio.gameOver();
      case "finalThink":
        return audio.finalThink();
      case "buzzArming":
        return;
    }
  },
});

const countdown = new Countdown(() => connection.serverNow());

// Audio needs a gesture. Any key or click on the board machine will do.
for (const type of ["keydown", "pointerdown"] as const) {
  window.addEventListener(type, () => audio.unlock(), { once: true });
}

/** Players seated at this keyboard buzz with their assigned key. */
window.addEventListener("keydown", (event) => {
  if (event.repeat || !view) return;
  const key = event.key.toLowerCase();
  const player = view.players.find(
    (candidate) =>
      candidate.kind === "keyboard" && candidate.key?.toLowerCase() === key,
  );
  if (!player) return;
  event.preventDefault();
  connection.send({
    type: "keyboardBuzz",
    playerId: player.id,
    pressedAt: connection.serverNow(),
  });
});

// --- Rendering --------------------------------------------------------------

function render(): void {
  if (!view) return;

  // Rebuild only on a real state change - never on a clock tick.
  const signature = `${viewSignature(view as unknown as Record<string, unknown>)}|${offline}|${qrDataUrl.length}`;
  if (signature === builtSignature) return;
  builtSignature = signature;

  stopTicker?.();
  stopTicker = null;

  const frame = document.createDocumentFragment();

  if (offline)
    frame.append(h("div", { class: "offline", text: "Reconnecting…" }));

  switch (view.phase) {
    case "lobby":
      frame.append(renderLobby(view));
      break;
    case "intro":
      frame.append(renderIntro(view));
      break;
    case "podium":
      frame.append(renderWinner(view), renderPodiums(view));
      break;
    case "finalWager":
    case "finalClue":
    case "finalReveal":
      frame.append(renderBoardShell(view), renderFinal(view));
      break;
    case "roundEnd":
      frame.append(
        renderBoardShell(view),
        renderRoundCard(view.board?.roundName ?? "", "Round complete"),
      );
      break;
    case "categoryReveal":
      frame.append(renderBoardShell(view, true));
      break;
    case "dailyDoubleWager":
      frame.append(renderBoardShell(view), renderDailyDouble(view));
      break;
    case "clue":
    case "clueResolved":
      frame.append(renderBoardShell(view), renderClue(view));
      break;
    default:
      frame.append(renderBoardShell(view));
  }

  root.replaceChildren(frame);
}

function renderBoardShell(
  current: ClientView,
  revealing = false,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  fragment.append(
    renderGrid(current, revealing),
    renderOnTheClock(current),
    renderPodiums(current),
  );
  return fragment;
}

/**
 * Whose turn it is to choose. On the show the room can see who has the board
 * from where the camera is; here it has to be said out loud on screen, or the
 * host ends up repeating it before every single clue.
 */
function renderOnTheClock(current: ClientView): HTMLElement {
  if (current.phase !== "board" && current.phase !== "categoryReveal")
    return h("div", { class: "on-deck" });

  const control = current.players.find((player) => player.hasControl);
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
    {
      class: "on-deck",
      style: { "--player-color": playerColor(control.colorIndex) } as never,
    },
    h("span", { class: "on-deck__label", text: "Na redu je" }),
    h("span", {
      class: "on-deck__name on-deck__name--player",
      text: control.name,
    }),
  );
}

function renderGrid(current: ClientView, revealing: boolean): HTMLElement {
  const board = current.board;
  if (!board) return h("div");

  const rows = board.categories[0]?.tiles.length ?? 5;
  const grid = h("div", {
    class: `grid${revealing ? " grid--revealing" : ""}`,
    style: { gridTemplateColumns: `repeat(${board.categories.length}, 1fr)` },
  });

  board.categories.forEach((category, columnIndex) => {
    const column = h("div", {
      class: "column",
      style: { "--rows": String(rows), "--col": String(columnIndex) } as never,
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
            class: `tile${tile.played ? " tile--played" : ""}`,
            style: { "--row": String(rowIndex) } as never,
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

function renderPodiums(current: ClientView): HTMLElement {
  const podiums = h("div", { class: "podiums" });

  for (const player of current.players) {
    const classes = ["podium"];
    if (player.isAnswering) classes.push("podium--answering");
    if (player.hasControl) classes.push("podium--control");
    if (player.lockedOut) classes.push("podium--locked");
    if (!player.connected) classes.push("podium--disconnected");

    const score = h("div", {
      class: `podium__score${player.score < 0 ? " podium__score--negative" : ""}`,
      text: money(player.score),
    });

    const previous = lastScores.get(player.id);
    if (previous !== undefined && previous !== player.score) {
      animateNumber(score, previous, player.score, money);
    }
    lastScores.set(player.id, player.score);

    podiums.append(
      h(
        "div",
        {
          class: classes.join(" "),
          style: { "--player-color": playerColor(player.colorIndex) } as never,
        },
        h("div", { class: "podium__name", text: player.name }),
        score,
      ),
    );
  }

  return podiums;
}

function renderLobby(current: ClientView): HTMLElement {
  return h(
    "div",
    { class: "lobby" },
    h("div", { class: "wordmark", text: "Jeopardy!" }),
    h(
      "div",
      { class: "lobby__join" },
      qrDataUrl
        ? h("img", {
            class: "lobby__qr",
            src: qrDataUrl,
            alt: `QR code to ${current.joinUrl}`,
          })
        : null,
      h(
        "div",
        { class: "lobby__join-text" },
        h("div", { class: "lobby__label", text: "Play along - scan, or open" }),
        h("div", { class: "lobby__url", text: current.joinUrl }),
        h("div", { class: "lobby__label", text: "Room" }),
        h("div", { class: "lobby__code", text: current.roomCode }),
      ),
    ),
    current.players.length > 0
      ? h(
          "div",
          { class: "lobby__roster" },
          ...current.players.map((player) =>
            h("div", {
              class: "lobby__player",
              style: {
                "--player-color": playerColor(player.colorIndex),
              } as never,
              text: player.name,
            }),
          ),
        )
      : h("div", { class: "lobby__hint", text: "Waiting for players" }),
    h("div", {
      class: "lobby__hint",
      text: current.hasGame
        ? `Loaded: ${current.title}`
        : "The host still needs to load a game",
    }),
  );
}

function renderIntro(current: ClientView): HTMLElement {
  return h(
    "div",
    { class: "lobby" },
    h("div", { class: "wordmark", text: "Jeopardy!" }),
    h("div", { class: "lobby__label", text: current.title ?? "" }),
  );
}

function renderRoundCard(title: string, eyebrow: string): HTMLElement {
  return h(
    "div",
    { class: "round-card" },
    h("div", { class: "lobby__label", text: eyebrow }),
    h("div", { class: "round-card__title", text: title }),
  );
}

function renderDailyDouble(current: ClientView): HTMLElement {
  const player = current.players.find((candidate) => candidate.isAnswering);
  return h(
    "div",
    { class: "daily-double" },
    h(
      "div",
      {},
      h("div", { class: "daily-double__title", text: "Daily Double" }),
      h("div", {
        class: "daily-double__sub",
        text: player ? `${player.name} - make your wager` : "Make your wager",
      }),
    ),
  );
}

function renderClue(current: ClientView): HTMLElement {
  const clue = current.clue;
  if (!clue) return h("div");

  const answering = current.players.find((player) => player.isAnswering);

  const body = h("div", { class: "clue__body" });
  if (clue.image)
    body.append(h("img", { class: "clue__media", src: clue.image, alt: "" }));
  body.append(h("div", { class: "clue__text", text: clue.text }));
  if (clue.answer)
    body.append(h("div", { class: "clue__answer", text: clue.answer }));
  if (clue.audio)
    body.append(
      h("audio", { src: clue.audio, autoplay: "true", controls: "true" }),
    );

  const footer = h("div", { class: "clue__footer" });
  if (answering) {
    // Who is on the hook, and how long they have left to say something.
    const seconds = h("div", { class: "countdown__value", text: "" });
    const fill = h("div", { class: "countdown__fill" });
    footer.append(
      h("div", {
        class: "clue__answering",
        style: { "--player-color": playerColor(answering.colorIndex) } as never,
        text: answering.name,
      }),
      h(
        "div",
        { class: "countdown" },
        h("div", { class: "countdown__label", text: "Vrijeme za odgovor" }),
        seconds,
        h("div", { class: "countdown__bar" }, fill),
      ),
    );
    stopTicker = onTick(() => {
      if (!view) return;
      const left = countdown.remaining(view.answerDueAt);
      seconds.textContent = `${left.toFixed(1)}s`;
      seconds.classList.toggle("countdown__value--urgent", left < 5);
      fill.style.setProperty(
        "--fill",
        String(countdown.progress(view.answerDueAt, ANSWER_WINDOW_MS)),
      );
    });
  } else if (current.buzzArming) {
    // The count-in, so the room sees the exact instant the buzzers go live.
    const count = h("div", { class: "clue__count", text: "" });
    const fill = h("div", { class: "countdown__fill" });
    footer.append(
      count,
      h(
        "div",
        { class: "countdown" },
        h("div", { class: "countdown__label", text: "Zvona se otvaraju" }),
        h("div", { class: "countdown__bar" }, fill),
      ),
    );
    stopTicker = onTick(() => {
      if (!view) return;
      const left = countdown.remaining(view.buzzOpensAt);
      count.textContent = left > 0 ? String(Math.ceil(left)) : "Sad!";
      fill.style.setProperty(
        "--fill",
        String(countdown.progress(view.buzzOpensAt, BUZZ_ARM_MS)),
      );
    });
  } else if (current.buzzersOpen) {
    // How long is left to ring in, as a number as well as a bar - ten seconds
    // is long enough that a bar alone stops being legible as "hurry up".
    const seconds = h("div", { class: "countdown__value", text: "" });
    const fill = h("div", { class: "countdown__fill" });
    footer.append(
      h(
        "div",
        { class: "countdown countdown--wide" },
        h("div", { class: "countdown__label", text: "Vrijeme za zvono" }),
        seconds,
        h("div", { class: "countdown__bar" }, fill),
      ),
    );
    stopTicker = onTick(() => {
      if (!view) return;
      const left = countdown.remaining(view.buzzClosesAt);
      seconds.textContent = `${left.toFixed(1)}s`;
      seconds.classList.toggle("countdown__value--urgent", left < 3);
      fill.style.setProperty(
        "--fill",
        String(countdown.progress(view.buzzClosesAt, BUZZ_WINDOW_MS)),
      );
    });
  }

  // The zoom only plays when the clue first appears, not on every state push.
  const fresh = animatedClueId !== clue.id;
  animatedClueId = clue.id;

  return h(
    "div",
    {
      class: `clue${fresh ? "" : " clue--settled"}`,
      style: clueOrigin(clue.categoryIndex, clue.rowIndex, current),
    },
    h(
      "div",
      { class: "clue__meta" },
      h("span", { text: clue.category }),
      h("span", {
        text: clue.dailyDouble ? "Daily Double" : money(clue.value),
      }),
    ),
    body,
    footer,
  );
}

/**
 * Grow the clue out of the tile that was clicked rather than the middle of the
 * screen - the eye is already on that tile, so the clue arrives where it's
 * being looked at.
 */
function clueOrigin(
  categoryIndex: number,
  rowIndex: number,
  current: ClientView,
): Record<string, string> {
  const columns = current.board?.categories.length ?? 6;
  const rows = current.board?.categories[0]?.tiles.length ?? 5;
  // +1 row for the category header, which is slightly taller than a clue row.
  const x = ((categoryIndex + 0.5) / columns) * 100;
  const y = ((rowIndex + 1.6) / (rows + 1.15)) * 100;
  return { "--origin-x": `${x}%`, "--origin-y": `${y}%` };
}

function renderFinal(current: ClientView): HTMLElement {
  const final = current.final;
  if (!final) return h("div");

  const container = h(
    "div",
    { class: "final" },
    h("div", { class: "final__eyebrow", text: "Final Jeopardy!" }),
  );

  const middle = h("div", { class: "clue__body" });

  if (current.phase === "finalWager") {
    middle.append(h("div", { class: "final__category", text: final.category }));
    middle.append(
      h(
        "div",
        { class: "final__wagers" },
        ...current.players
          .filter((player) => player.isFinalist)
          .map((player) =>
            h("div", {
              class: `final__wager-chip${player.hasWagered ? " final__wager-chip--locked" : ""}`,
              text: player.hasWagered
                ? `${player.name} - in`
                : `${player.name} - wagering`,
            }),
          ),
      ),
    );
  } else if (current.phase === "finalClue") {
    if (final.image)
      middle.append(
        h("img", { class: "clue__media", src: final.image, alt: "" }),
      );
    middle.append(h("div", { class: "clue__text", text: final.text ?? "" }));
    middle.append(
      h(
        "div",
        { class: "final__wagers" },
        ...current.players
          .filter((player) => player.isFinalist)
          .map((player) =>
            h("div", {
              class: `final__wager-chip${player.hasResponded ? " final__wager-chip--locked" : ""}`,
              text: player.hasResponded
                ? `${player.name} - locked in`
                : `${player.name} - writing`,
            }),
          ),
      ),
    );
  } else {
    middle.append(renderFinalReveal(current));
  }

  container.append(middle, h("div", {}));
  return container;
}

/** The handwriting reveal - the moment the whole game builds to. */
function renderFinalReveal(current: ClientView): HTMLElement {
  const final = current.final!;
  const spotlight = current.players.find(
    (player) => player.id === final.spotlightPlayerId,
  );

  if (!spotlight) {
    return h(
      "div",
      { class: "winner" },
      h("div", { class: "winner__label", text: "The correct response" }),
      h("div", { class: "clue__answer", text: final.answer ?? "" }),
    );
  }

  const revealed = current.players.filter(
    (player) =>
      final.revealOrder.indexOf(player.id) < final.revealCount &&
      player.isFinalist,
  );

  return h(
    "div",
    { class: "stack", style: { gap: "1.5rem", alignItems: "center" } },
    h("div", { class: "clue__answer", text: final.answer ?? "" }),
    h(
      "div",
      {
        class: "reveal-card",
        style: { "--player-color": playerColor(spotlight.colorIndex) } as never,
      },
      h("div", { class: "reveal-card__name", text: spotlight.name }),
      h("div", {
        class: "reveal-card__response",
        text: spotlight.finalResponse || "-",
      }),
    ),
    revealed.length > 0
      ? h("div", {
          class: "lobby__hint",
          text: `${revealed.length} of ${final.revealOrder.length} revealed`,
        })
      : null,
  );
}

function renderWinner(current: ClientView): HTMLElement {
  const ranked = [...current.players].sort((a, b) => b.score - a.score);
  const winner = ranked[0];
  const tied = ranked.filter((player) => player.score === winner?.score);

  return h(
    "div",
    { class: "winner" },
    h("div", {
      class: "winner__label",
      text: tied.length > 1 ? "It ends in a tie" : "Today's champion",
    }),
    h("div", {
      class: "winner__name",
      text: tied.map((player) => player.name).join(" & ") || "-",
    }),
    h("div", { class: "winner__score", text: money(winner?.score ?? 0) }),
  );
}

// Connect last: `connect()` reports status synchronously, which renders, so all
// module state it touches has to exist first.
connection.connect();
