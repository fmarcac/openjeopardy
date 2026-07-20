/**
 * What the button is, right now.
 *
 * There is exactly one mode at a time and it is never ambiguous - that is the
 * whole design of this screen. Deriving it in one place, away from the
 * rendering, is what keeps it that way: the ordering below *is* the precedence
 * rule, and it is the only thing that decides what the player sees.
 */

import { BUZZ_WINDOW_MS } from "../shared/protocol.js";
import {
  isRevealPhase,
  isWagerPhase,
  isWritingPhase,
} from "../shared/rules.js";
import type { ClientView } from "../shared/views.js";

export type Mode =
  | "standby"
  | "ready"
  | "arming"
  | "open"
  /** Live for the room, but not yet for this phone - see `armsAt`. */
  | "held"
  | "sent"
  | "won"
  /** Somebody else won it, but this phone may still join the queue behind them. */
  | "queue"
  /** Rang in, lost the race, and is next in line if the winner misses. */
  | "queued"
  /** Already in a Daily Double's field - there is nothing left to press for. */
  | "boughtIn"
  | "beaten"
  | "locked";

/** Which panel owns the screen. The buzzer is the default; the rest interrupt. */
export type Panel = "buzzer" | "pick" | "wager" | "final" | "waiting";

export const COPY: Record<Mode, { label: string; sub: string }> = {
  standby: { label: "Stand by", sub: "Wait for the next clue" },
  ready: { label: "Get ready", sub: "Buzzers open on the count" },
  arming: { label: "", sub: "Get ready" },
  open: { label: "Buzz", sub: "Now" },
  sent: { label: "In", sub: "Working out who was first" },
  // The one state a player must not be able to misread from across the room,
  // holding the phone at waist height, with the television in front of them.
  won: { label: "YOUR TURN", sub: "Say it out loud" },
  // Pressable, and deliberately not red: this is an opportunity, not a lockout.
  // The clue falls to the queue if the player on the hook misses it, so getting
  // in line is a real move rather than a consolation.
  queue: { label: "Get in line", sub: "in case they miss it" },
  queued: { label: "In line", sub: "it comes to you if they miss" },
  /*
   * Whoever uncovered the square is in automatically, and their button is
   * therefore inert - which needs saying, or it reads as a broken buzzer at the
   * one moment a player is watching for it to do something.
   *
   * It used to borrow `sent`, whose sub-label is "Working out who was first".
   * A buy-in has no winner and nothing is being worked out, so that copy told
   * the one player who could not press that a race they were not in was being
   * decided.
   */
  boughtIn: { label: "You're in", sub: "Waiting for the others" },
  beaten: { label: "", sub: "got in first" },
  locked: { label: "Locked out", sub: "Sit this clue out" },
  // The label is the handicap counting down,-written by the ticker. The reason
  // is spelled out rather than implied: a player who is still waiting while the
  // room's buzzers are already gold is owed a sentence explaining why.
  held: { label: "", sub: "You pressed early - hold on" },
};

/**
 * When *this* phone's buzzer arms, on the server's clock.
 *
 * The room's own open is `buzzOpensAt` while the count-in runs, and afterwards
 * has to be recovered from the close - the window is a fixed length, so it is
 * `buzzClosesAt - BUZZ_WINDOW_MS`. Deriving it beats carrying a third deadline:
 * the handicap moves this one phone only, so nothing new is projected per
 * player and nothing new has to be kept out of `viewSignature`.
 */
export function armsAt(view: ClientView, handicapMs: number): number | null {
  const roomOpensAt =
    view.buzzOpensAt ??
    (view.buzzClosesAt === null ? null : view.buzzClosesAt - BUZZ_WINDOW_MS);
  return roomOpensAt === null ? null : roomOpensAt + handicapMs;
}

/**
 * `sentForClueId` is the clue this phone has already buzzed on, tracked locally
 * so the button reacts to a press immediately rather than waiting for the
 * server to agree.
 *
 * `held` is this phone's own early-press handicap and the current time in the
 * server's frame. Also local: the handicap is derived on the phone from the
 * same shared rule the room applies, so it needs no round trip and costs no
 * broadcast. Omitted by callers that do not have a clock.
 */
export function currentMode(
  view: ClientView,
  sentForClueId: string | null,
  held?: { handicapMs: number; now: number },
): Mode {
  const me = view.me;
  if (!me) return "standby";
  if (me.isAnswering) return "won";
  if (me.lockedOut) return "locked";
  /*
   * Somebody else got in first. Three different things that can mean, and the
   * old screen said "beaten" to all of them - which reads as "you are out of
   * this clue", and since the queue survives a wrong answer it is not true.
   */
  if (me.beatenBy) {
    // Already in line: this phone rang in and lost the race, and the clue falls
    // to it if the player on the hook misses.
    if (view.buzzRace.some((entry) => entry.playerId === me.id))
      return "queued";
    // Not in yet, and may still join.
    if (me.canBuzz) return "queue";
    return "beaten";
  }
  /*
   * A press that has actually gone outranks the count-in it went during.
   *
   * The phone arms itself against `buzzOpensAt` now rather than waiting to be
   * told the buzzers are open, so a real buzz can be sent while `buzzArming` is
   * still true - the room has not pushed the flip yet. Ranked the other way
   * round, that press produced no feedback at all: the button went on drawing
   * the grey count-in, pinned at "1", and a good press and a knocked-back early
   * one looked identical.
   *
   * `buzzSentForClue` is cleared at the start of every count-in (see
   * `main.ts`), so a press from before a clue reopened cannot leak into the
   * fresh race this way.
   */
  if (sentForClueId !== null && sentForClueId === view.clue?.id) return "sent";
  if (view.buzzArming) return "arming";
  if (me.canBuzz) {
    // The room is live but this phone is still serving what it spent on the
    // count-in. Ranked below `sent` so a player who got their buzz away is
    // never dragged back into waiting.
    const arms =
      held && held.handicapMs > 0 ? armsAt(view, held.handicapMs) : null;
    return arms !== null && held!.now < arms ? "held" : "open";
  }
  // A Daily Double buy-in you already took: in, and waiting on everyone else.
  if (view.phase === "dailyDoubleBuzz") {
    return me.inWrittenRound ? "boughtIn" : "ready";
  }
  if (view.phase === "clue") return "ready";
  return "standby";
}

/** The message shown instead of a buzzer when this player has nothing to do. */
export function waitingMessage(view: ClientView): string | null {
  const me = view.me;
  if (!me) return null;

  const writing =
    isWritingPhase(view.phase);
  const wagering =
    isWagerPhase(view.phase);
  const revealing =
    isRevealPhase(view.phase);

  if (writing && me.finalResponse !== undefined) return "Locked in";
  if (wagering && me.wager !== undefined) return "Wager is in";
  if (wagering || revealing || view.phase === "podium") {
    // On a Daily Double "out of this one" is a real and common answer: it means
    // you did not buy in, and it should not read as an error.
    return me.isFinalist ? "Watch the board" : "You're out of this one";
  }
  // Writing, but not in the field - nothing to do but watch.
  if (writing && !me.inWrittenRound) return "You're out of this one";
  return null;
}

/**
 * What the resting buzzer says underneath itself.
 *
 * Now that the pick is on a player's phone rather than the host's screen, a
 * board sitting idle means somebody is choosing - and every other phone should
 * say who. Carried on the standby button rather than replacing it with a text
 * panel: the big button is this screen's resting state and players watch for it
 * to change colour, so taking it away for the whole of a board phase would cost
 * more than the sentence is worth.
 */
export function standbySub(view: ClientView): string | null {
  if (view.phase !== "board") return null;
  const picker = view.players.find((player) => player.hasControl);
  return picker ? `${picker.name} is picking` : null;
}

export function currentPanel(view: ClientView): Panel {
  const me = view.me;
  if (me?.wagerPrompt) return "wager";
  if (me?.awaitingFinalResponse) return "final";
  // The board belongs to whoever won the last clue, and so does the choosing.
  // Only ever one phone at a time - everybody else gets the waiting screen.
  if (me?.hasControl && view.phase === "board" && view.board) return "pick";
  if (waitingMessage(view)) return "waiting";
  return "buzzer";
}
