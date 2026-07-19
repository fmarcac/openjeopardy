/**
 * The phone.
 *
 * The player is watching the television, not this. Everything here follows from
 * that: the button is the whole screen, the state is carried by colour rather
 * than by words, and the moment the buzzers go live the phone changes colour
 * *and* vibrates - a buzz in the hand is the only cue that reaches someone whose
 * eyes are somewhere else.
 *
 * There is exactly one button state at a time and it is never ambiguous. The
 * DOM is rebuilt only when that state changes; the countdown inside it is
 * written by the shared ticker, so nothing flashes or re-animates on a tick.
 */

import "@fontsource/big-shoulders-display/800.css";
import "@fontsource/big-shoulders-display/900.css";
import "@fontsource/bitter/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/caveat/600.css";
import "../styles/tokens.css";
import "./buzz.css";

import { audio } from "../audio/cues.js";
import { Connection } from "../client/net.js";
import { Countdown, onTick, vibrate } from "../client/clock.js";
import { h, money, playerColor } from "../client/dom.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";

const root = document.getElementById("app")!;

let view: ClientView | null = null;
let connectionStatus: "connecting" | "open" | "closed" = "connecting";
/** Set the instant we send a buzz, so the button reacts before the server replies. */
let buzzSentForClue: string | null = null;
/** What the DOM was last built for. Rebuild only when this changes. */
let builtSignature = "";
let stopTicker: (() => void) | null = null;
/** The live button, so an early press can be answered without a re-render. */
let buzzerElement: HTMLButtonElement | null = null;

const connection = new Connection("buzz", {
  onView: (next) => {
    if (next.clue?.id !== view?.clue?.id) buzzSentForClue = null;
    view = next;
    render();
  },
  onStatus: (next) => {
    connectionStatus = next;
    render();
  },
  onEvent: (event) => {
    // A phone in a pocket is a speaker nobody wants; only this player's own
    // outcomes make a sound. The room's audio comes from the board.
    if (!view?.me) return;
    if (event.kind === "lockout" && event.playerId === view.me.id)
      audio.lockout();
  },
});

const countdown = new Countdown(() => connection.serverNow());

document.addEventListener("pointerdown", () => audio.unlock(), { once: true });

function sendBuzz(): void {
  if (!view?.clue) return;

  // Not live yet. The press costs nothing and makes no sound  -  but it must
  // still be *answered*, or the button reads as broken. Making an early press
  // completely inert was a regression: players pressed during the count-in,
  // felt nothing at all, and reasonably concluded the buzzer was dead.
  if (!view.me?.canBuzz) {
    nudgeTooEarly();
    return;
  }
  // Stamp the press against the server's clock, not this phone's, so a slow
  // connection costs nothing.
  connection.send({ type: "buzz", pressedAt: connection.serverNow() });
  buzzSentForClue = view.clue.id;
  render();
}

/**
 * Acknowledge a press that came too early: a short visual knock, and nothing
 * else. Silent by design  -  the whole point of the count-in is that the host can
 * be heard  -  but visibly alive, so the player knows the phone registered them
 * and simply is not open yet.
 */
function nudgeTooEarly(): void {
  const button = buzzerElement;
  if (!button) return;
  button.classList.remove("buzzer--too-early");
  // Force a reflow so the class re-applies even on rapid repeat presses.
  void button.offsetWidth;
  button.classList.add("buzzer--too-early");
}

// --- The one thing the button can be at any moment --------------------------

type Mode =
  | "standby"
  | "ready"
  | "arming"
  | "open"
  | "sent"
  | "won"
  | "beaten"
  | "locked";

function currentMode(current: ClientView): Mode {
  const me = current.me;
  if (!me) return "standby";
  if (me.isAnswering) return "won";
  if (me.lockedOut) return "locked";
  if (me.beatenBy) return "beaten";
  if (current.buzzArming) return "arming";
  if (buzzSentForClue !== null && buzzSentForClue === current.clue?.id)
    return "sent";
  if (me.canBuzz) return "open";
  if (current.phase === "clue") return "ready";
  return "standby";
}

const COPY: Record<Mode, { label: string; sub: string }> = {
  standby: { label: "Stand by", sub: "Wait for the next clue" },
  ready: { label: "Get ready", sub: "Buzzers open on the count" },
  arming: { label: "", sub: "Get ready" },
  open: { label: "Buzz", sub: "Now" },
  sent: { label: "In", sub: "Working out who was first" },
  won: { label: "You're in", sub: "Answer out loud" },
  beaten: { label: "", sub: "got in first" },
  locked: { label: "Locked out", sub: "Sit this clue out" },
};

// --- Render -----------------------------------------------------------------

function render(): void {
  if (!view) {
    root.replaceChildren(
      h(
        "div",
        { class: "join" },
        h("div", { class: "status", text: "Connecting…" }),
      ),
    );
    builtSignature = "";
    return;
  }

  const me = view.me;
  if (!me) {
    if (builtSignature !== "join") {
      builtSignature = "join";
      root.replaceChildren(renderJoin());
    }
    return;
  }

  const mode = currentMode(view);
  const panel = me.wagerPrompt
    ? "wager"
    : me.awaitingFinalResponse
      ? "final"
      : waitingMessage(view)
        ? "waiting"
        : "buzzer";

  // Anything that changes the shape of the screen goes in the signature.
  const signature = [
    panel,
    mode,
    me.beatenBy ?? "",
    me.score,
    me.name,
    connectionStatus,
    waitingMessage(view) ?? "",
    view.final?.text ?? "",
  ].join("|");

  if (signature === builtSignature) return;
  builtSignature = signature;

  stopTicker?.();
  stopTicker = null;

  const frame = document.createDocumentFragment();
  frame.append(renderHeader());

  if (panel === "wager") frame.append(renderWager());
  else if (panel === "final") frame.append(renderFinalResponse());
  else if (panel === "waiting")
    frame.append(renderWaiting(waitingMessage(view)!));
  else frame.append(renderBuzzer(mode));

  frame.append(
    h("div", {
      class: `status${connectionStatus !== "open" ? " status--offline" : ""}`,
      text:
        connectionStatus === "open" ? `Room ${view.roomCode}` : "Reconnecting…",
    }),
  );

  root.replaceChildren(frame);
}

function waitingMessage(current: ClientView): string | null {
  const me = current.me!;
  if (current.phase === "finalClue" && me.finalResponse !== undefined)
    return "Locked in";
  if (current.phase === "finalWager" && me.wager !== undefined)
    return "Wager is in";
  if (
    current.phase === "finalWager" ||
    current.phase === "finalReveal" ||
    current.phase === "podium"
  ) {
    return me.isFinalist ? "Watch the board" : "You're out of this one";
  }
  return null;
}

function renderHeader(): HTMLElement {
  const me = view!.me!;
  return h(
    "div",
    {
      class: "buzz-head",
      style: { "--player-color": playerColor(me.colorIndex) } as never,
    },
    h("div", { class: "buzz-head__name", text: me.name }),
    h("div", {
      class: `buzz-head__score${me.score < 0 ? " buzz-head__score--negative" : ""}`,
      text: money(me.score),
    }),
  );
}

function renderBuzzer(mode: Mode): HTMLElement {
  const me = view!.me!;
  const copy = COPY[mode];

  const label = h("span", {
    class: "buzzer__label",
    text: mode === "beaten" ? (me.beatenBy ?? "") : copy.label,
  });
  const sub = h("span", { class: "buzzer__sub", text: copy.sub });
  // The draining bar lives on the button so the time left is where the thumb is.
  const meter = h("span", { class: "buzzer__meter" });

  const button = h(
    "button",
    {
      class: `buzzer buzzer--${mode}`,
      type: "button",
      "aria-live": "assertive",
      "aria-label": `${copy.label} ${copy.sub}`,
      onpointerdown: (event: PointerEvent) => {
        event.preventDefault();
        sendBuzz();
      },
    },
    label,
    sub,
    meter,
  );

  buzzerElement = button;

  button.addEventListener("keydown", (event) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      sendBuzz();
    }
  });

  // The cues that reach a player who is looking at the television.
  if (mode === "open") {
    audio.buzzersOpen();
    vibrate(70);
  }
  if (mode === "won") vibrate([50, 40, 90]);
  if (mode === "locked") vibrate(220);

  // Countdowns write straight into the nodes above - no rebuilds, no flashing.
  if (mode === "arming" || mode === "open" || mode === "won") {
    stopTicker = onTick(() => {
      const current = view;
      if (!current) return;

      if (mode === "arming") {
        const left = countdown.remaining(current.buzzOpensAt);
        // Whole seconds counting down: 3, 2, 1. A player glancing down gets a
        // number, not a bar they have to interpret.
        label.textContent = String(Math.max(1, Math.ceil(left)));
        meter.style.setProperty(
          "--fill",
          String(countdown.progress(current.buzzOpensAt, BUZZ_ARM_MS)),
        );
      } else if (mode === "open") {
        meter.style.setProperty(
          "--fill",
          String(countdown.progress(current.buzzClosesAt, BUZZ_WINDOW_MS)),
        );
      } else {
        const left = countdown.remaining(current.answerDueAt);
        sub.textContent =
          left > 0 ? `${left.toFixed(1)}s to answer` : "Out of time";
        meter.style.setProperty(
          "--fill",
          String(countdown.progress(current.answerDueAt, ANSWER_WINDOW_MS)),
        );
      }
    });
  }

  return button;
}

function renderWager(): HTMLElement {
  const me = view!.me!;
  const { min, max, label } = me.wagerPrompt!;

  const input = h("input", {
    class: "big-input",
    type: "number",
    inputmode: "numeric",
    value: String(max),
    min: String(min),
    max: String(max),
  });

  const submit = () => {
    const amount = Number(input.value);
    if (!Number.isFinite(amount)) return;
    connection.send({ type: "submitWager", amount });
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });

  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: label }),
    h("div", { class: "panel__hint", text: `${money(min)} to ${money(max)}` }),
    input,
    h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    h("div", {
      class: "panel__hint",
      text: "Nobody else sees this until the reveal",
    }),
  );
}

function renderFinalResponse(): HTMLElement {
  const final = view!.final;
  const input = h("input", {
    class: "hand-input",
    type: "text",
    placeholder: "What is…",
    maxlength: "120",
    autocomplete: "off",
    autocapitalize: "off",
  });

  const submit = () => {
    if (!input.value.trim()) return;
    connection.send({ type: "submitFinalResponse", response: input.value });
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });

  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: "Final Jeopardy!" }),
    final?.text ? h("div", { class: "panel__clue", text: final.text }) : null,
    input,
    h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    h("div", { class: "panel__hint", text: "Phrase it as a question" }),
  );
}

function renderWaiting(message: string): HTMLElement {
  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: message }),
    h("div", { class: "panel__hint", text: "Watch the board" }),
  );
}

function renderJoin(): HTMLElement {
  const input = h("input", {
    class: "big-input",
    type: "text",
    placeholder: "Name",
    maxlength: "16",
    autocomplete: "off",
    style: { fontSize: "2rem" },
  });

  const join = () => {
    const name = input.value.trim();
    if (!name) return;
    audio.unlock();
    connection.send({ type: "setName", name });
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") join();
  });

  return h(
    "div",
    { class: "join" },
    h("div", { class: "join__wordmark", text: "Jeopardy!" }),
    h("div", { class: "panel__hint", text: `Room ${view?.roomCode ?? ""}` }),
    input,
    h("button", { class: "big-btn", text: "Join the game", onclick: join }),
    h("div", {
      class: "panel__hint",
      text: "Keep this open and hold onto your phone",
    }),
  );
}

// Connect last. `connect()` reports its status synchronously, which renders -
// so every piece of module state it touches has to be initialised first.
connection.connect();
