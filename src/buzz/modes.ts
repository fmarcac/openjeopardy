/**
 * What the button is, right now.
 *
 * There is exactly one mode at a time and it is never ambiguous - that is the
 * whole design of this screen. Deriving it in one place, away from the
 * rendering, is what keeps it that way: the ordering below *is* the precedence
 * rule, and it is the only thing that decides what the player sees.
 */

import type { ClientView } from "../shared/views.js";

export type Mode =
  | "standby"
  | "ready"
  | "arming"
  | "open"
  | "sent"
  | "won"
  | "beaten"
  | "locked";

/** Which panel owns the screen. The buzzer is the default; the rest interrupt. */
export type Panel = "buzzer" | "wager" | "final" | "waiting";

export const COPY: Record<Mode, { label: string; sub: string }> = {
  standby: { label: "Stand by", sub: "Wait for the next clue" },
  ready: { label: "Get ready", sub: "Buzzers open on the count" },
  arming: { label: "", sub: "Get ready" },
  open: { label: "Buzz", sub: "Now" },
  sent: { label: "In", sub: "Working out who was first" },
  // The one state a player must not be able to misread from across the room,
  // holding the phone at waist height, with the television in front of them.
  won: { label: "YOUR TURN", sub: "Say it out loud" },
  beaten: { label: "", sub: "got in first" },
  locked: { label: "Locked out", sub: "Sit this clue out" },
};

/**
 * `sentForClueId` is the clue this phone has already buzzed on, tracked locally
 * so the button reacts to a press immediately rather than waiting for the
 * server to agree.
 */
export function currentMode(
  view: ClientView,
  sentForClueId: string | null,
): Mode {
  const me = view.me;
  if (!me) return "standby";
  if (me.isAnswering) return "won";
  if (me.lockedOut) return "locked";
  if (me.beatenBy) return "beaten";
  if (view.buzzArming) return "arming";
  if (sentForClueId !== null && sentForClueId === view.clue?.id) return "sent";
  if (me.canBuzz) return "open";
  if (view.phase === "clue") return "ready";
  return "standby";
}

/** The message shown instead of a buzzer when this player has nothing to do. */
export function waitingMessage(view: ClientView): string | null {
  const me = view.me;
  if (!me) return null;
  if (view.phase === "finalClue" && me.finalResponse !== undefined)
    return "Locked in";
  if (view.phase === "finalWager" && me.wager !== undefined)
    return "Wager is in";
  if (
    view.phase === "finalWager" ||
    view.phase === "finalReveal" ||
    view.phase === "podium"
  ) {
    return me.isFinalist ? "Watch the board" : "You're out of this one";
  }
  return null;
}

export function currentPanel(view: ClientView): Panel {
  const me = view.me;
  if (me?.wagerPrompt) return "wager";
  if (me?.awaitingFinalResponse) return "final";
  if (waitingMessage(view)) return "waiting";
  return "buzzer";
}
