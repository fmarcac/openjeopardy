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

import "@fontsource/big-shoulders-display/latin-800.css";
import "@fontsource/big-shoulders-display/latin-ext-800.css";
import "@fontsource/big-shoulders-display/latin-900.css";
import "@fontsource/big-shoulders-display/latin-ext-900.css";
import "@fontsource/bitter/latin-600.css";
import "@fontsource/bitter/latin-ext-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-ext-400.css";
import "@fontsource/caveat/latin-600.css";
import "@fontsource/caveat/latin-ext-600.css";
import "../styles/tokens.css";
import "./buzz.css";

import { audio } from "../audio/cues.js";
import { h } from "../client/dom.js";
import { handlerDelayMs } from "../client/clock.js";
import { flash } from "./flash.js";
import { haptic } from "./haptics.js";
import { mountSurface, type RenderContext } from "../client/surface.js";
import { startTheme } from "../client/theme.js";
import {
  applyEarlyPress,
  NO_EARLY_PRESSES,
  type EarlyPressTally,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { nudgeTooEarly, renderBuzzer } from "./buzzer.js";
import {
  armsAt,
  currentMode,
  currentPanel,
  standbySub,
  waitingMessage,
} from "./modes.js";
import {
  clearDrafts,
  renderFinalResponse,
  renderHeader,
  renderJoin,
  renderPicker,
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
/**
 * What this phone has spent pressing during the current count-in.
 *
 * Kept here rather than read off the view on purpose. The rule is pure and
 * shared (`applyEarlyPress`), so the phone reaches the same number the room
 * does without a round trip - which means the handicap can be *shown* the
 * instant it is earned, and costs the room no broadcast per tap. If a packet
 * goes missing the server's copy is the smaller of the two, so the error can
 * only ever run in the player's favour.
 */
let earlyPresses: EarlyPressTally = NO_EARLY_PRESSES;

document.addEventListener("pointerdown", () => audio.unlock(), { once: true });

function press(view: ClientView, context: RenderContext, redraw: () => void) {
  return (event?: Event) => {
    if (!view.clue) return;
    /*
     * When the finger landed, not when this function got to run.
     *
     * The two differ by however long the main thread was busy - and on a phone
     * holding a full-screen button that has just been rebuilt, that is
     * routinely tens of milliseconds. Charging it to the player's reaction time
     * penalises slower handsets for being slow, which is the same unfairness as
     * penalising a slower connection for being slow, arriving by a different
     * road. The browser records the real instant on the event; subtract the gap.
     */
    const now = context.serverNow() - (event ? handlerDelayMs(event) : 0);

    /*
     * This phone's own arming instant, which it knows in advance.
     *
     * The count-in counts down to `buzzOpensAt`, an absolute instant on the
     * server's clock that every device already has. Waiting for `canBuzz` -
     * which only becomes true when the "buzzers are open" broadcast lands -
     * meant the go-signal travelled over the wifi while the press time was
     * measured on a synchronised clock, so the network delay was charged to
     * the player twice: once waiting for permission, once in their offset. A
     * phone one hop further from the router lost every close race, which is
     * the precise unfairness the clock sync was built to remove.
     *
     * So the phone arms itself. `registerBuzz` accepts a press that beats the
     * server's own timer, and the reducer still refuses anything genuinely
     * early - this trusts the deadline, not the client.
     */
    const arms = armsAt(view, earlyPresses.penaltyMs);
    const armed = arms !== null && now >= arms;
    /*
     * A count-in is a count-in on either kind of clue.
     *
     * This used to require `phase === "clue"`, so a Daily Double's buy-in was
     * still gated on the "buzzers are open" broadcast arriving - and a player
     * who tapped the instant their own count-in reached zero was knocked back
     * as early and their press thrown away. If they did not tap again they
     * never bought in at all, which is why *some* players could not get into a
     * Daily Double and others could: it was who happened to tap late enough for
     * the packet to have landed, not who they were or what they had.
     */
    const countingIn =
      view.buzzArming &&
      (view.phase === "clue" || view.phase === "dailyDoubleBuzz");

    if (!view.me?.canBuzz && !(armed && countingIn)) {
      // A press during a *race's* count-in is what the handicap prices. A
      // Daily Double's buy-in counts nobody down to a winner, so pressing
      // through its count-in costs nothing and is not worth a packet.
      // Already in the queue behind whoever is answering: pressing again is not
      // an early press and must not be knocked back as one.
      if (view.me?.beatenBy && view.phase === "clue") return;
      if (view.buzzArming && view.phase === "clue") {
        const before = earlyPresses.penaltyMs;
        earlyPresses = applyEarlyPress(earlyPresses, now);
        context.send({ type: "earlyBuzz", pressedAt: now });
        // Redraw only when the number actually moved, so the count-in the
        // player is watching visibly grows. Doing it on every tap would rebuild
        // the button under a thumb that is still on it - which is the one thing
        // this app does not do to a live control.
        if (earlyPresses.penaltyMs !== before) redraw();
      }
      return nudgeTooEarly();
    }

    // Live for the room, but this phone is still serving its handicap. Treated
    // exactly like any other too-early press: knocked, never sent, and never
    // charged again - one mistimed jab must not spiral into losing the clue.
    if (arms !== null && now < arms) return nudgeTooEarly();

    // Stamp the press against the server's clock, not this phone's, so a slow
    // connection costs nothing.
    context.send({ type: "buzz", pressedAt: now });
    buzzSentForClue = view.clue.id;
    redraw();
  };
}

/** This phone's own handicap, and the clock to judge it against. */
function held(context: RenderContext) {
  return { handicapMs: earlyPresses.penaltyMs, now: context.serverNow() };
}

/**
 * Everything that changes the shape of the screen, and nothing that merely
 * ticks. Deadlines are animated in place, so they must stay out of this.
 */
function signature(view: ClientView, context: RenderContext): string {
  const me = view.me;
  if (!me) return `join|${view.roomCode}|${online}`;
  return [
    currentPanel(view),
    currentMode(view, buzzSentForClue, held(context)),
    earlyPresses.penaltyMs,
    me.beatenBy ?? "",
    me.score,
    me.name,
    online,
    waitingMessage(view) ?? "",
    standbySub(view) ?? "",
    view.written?.text ?? "",
    /*
     * Whether the writing clock is running, not when it ends.
     *
     * The reading beat and the writing beat are the same phase and differ only
     * by this - the input is withheld while the host reads the clue out. Left
     * out, the phone kept showing "listen" after the clock had started, because
     * nothing else about its view had changed.
     */
    view.finalDueAt === null ? "reading" : "writing",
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
    case "pick":
      frame.append(renderPicker(view, context));
      break;
    case "waiting":
      frame.append(renderWaiting(waitingMessage(view)!, view, context));
      break;
    case "buzzer": {
      const mode = currentMode(view, buzzSentForClue, held(context));
      frame.append(
        renderBuzzer(
          view,
          mode,
          context,
          press(view, context, () => phone.refresh()),
          earlyPresses.penaltyMs,
        ),
      );
      // Nothing arrives from the server when a handicap runs out - the room
      // went live a moment ago and has no idea this phone is still waiting. So
      // wake once, at that instant, and let the button turn gold.
      if (mode === "held") {
        context.at(armsAt(view, earlyPresses.penaltyMs), () => phone.refresh());
      }
      break;
    }
  }

  frame.append(renderStatus(view, online));
  return frame;
}

/**
 * Flash the whole screen on a ruling.
 *
 * Deliberately outside the render: it is not a state the phone is *in*, it is a
 * moment that happened, and putting it in the view would mean a reconnecting
 * phone replaying somebody's ruling from a minute ago. It also must not rebuild
 * the buzzer - the player may already be holding it for the next clue.
 */
function flashRuling(correct: boolean): void {
  flash(correct ? "correct" : "wrong");
  haptic(correct ? "correct" : "wrong");
}

const phone = mountSurface({
  surface: "buzz",
  root,
  signature,
  render,
  placeholder: () =>
    h(
      "div",
      { class: "join" },
      h("div", { class: "status", text: "Connecting…" }),
    ),
  onView: (next, previous) => {
    // A new clue clears the local "I already buzzed" flag, and whatever was
    // half-typed for the last one - a draft that outlived its round would come
    // back as somebody's answer to a question they have not been asked yet.
    if (next.clue?.id !== previous?.clue?.id) {
      buzzSentForClue = null;
      clearDrafts();
    }
    // Every count-in starts clean, matching what the room does. A clue that
    // reopens after a wrong answer is a fresh race, and a handicap that
    // followed a player into it would be being charged twice for one mistake.
    if (next.buzzArming && !previous?.buzzArming) {
      earlyPresses = NO_EARLY_PRESSES;
      // And no press has been made into *this* race yet. A clue that reopens
      // after a wrong answer keeps its id, so without this the "I already
      // buzzed" flag would survive into the new count-in.
      buzzSentForClue = null;
    }
  },
  onStatus: (status, { refresh }) => {
    online = status === "open";
    refresh();
  },
  onEvent: (event) => {
    // A phone in a pocket is a speaker nobody wants; only this player's own
    // outcomes make a sound. The room's audio comes from the board.
    const me = phone.view?.me;
    if (!me) return;
    if (event.kind === "lockout" && event.playerId === me.id) audio.lockout();
    /*
     * The ruling, in the hand of the player it was about.
     *
     * They have just said something out loud to a room and are looking at the
     * host, not at a screen - so the answer to "was I right?" has to be
     * readable from the corner of an eye. Green or red across the whole phone,
     * for as long as it takes to register, and nothing to read.
     *
     * The signal colours, which is why they do not flip with the theme: a
     * ruling is read in peripheral vision and must mean the same thing on a
     * handset set to light as on one set to dark.
     */
    if (
      (event.kind === "correct" || event.kind === "wrong") &&
      event.playerId === me.id
    )
      flashRuling(event.kind === "correct");
  },
});
