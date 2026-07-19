/**
 * The few questions the cockpit keeps asking about the room.
 *
 * Shared by the panes and the keyboard shortcuts, so that a key and the button
 * beside it can never disagree about whether an action is available.
 */

import { isWagerPhase } from "../shared/rules.js";
import type { HostAction } from "../shared/protocol.js";
import type { ClientView, PlayerView } from "../shared/views.js";

export function answeringPlayer(view: ClientView): PlayerView | null {
  return view.players.find((player) => player.isAnswering) ?? null;
}

/** A ruling is only possible while somebody is on the hook for a live clue. */
export function canJudge(view: ClientView): boolean {
  return view.phase === "clue" && answeringPlayer(view) !== null;
}

/** What is riding on the clue on screen right now. */
export function stake(view: ClientView): number {
  const clue = view.clue;
  if (!clue) return 0;
  if (!clue.dailyDouble) return clue.value;
  return answeringPlayer(view)?.wager ?? 0;
}

/** Buzzers can be called for: a live clue, nothing running, nobody in. */
export function canOpenBuzzers(view: ClientView): boolean {
  return (
    view.phase === "clue" &&
    !view.buzzersOpen &&
    !view.buzzArming &&
    !answeringPlayer(view) &&
    !view.clue?.dailyDouble
  );
}

/**
 * A ruling on a written round: a card is in the spotlight waiting to be called.
 *
 * Separate from `canJudge` because they are different actions on different
 * phases - a buzzed-in clue is `judge`, a written response is `judgeWritten` -
 * and a control that fires the wrong one does nothing at all, silently.
 */
export function canJudgeWritten(view: ClientView): boolean {
  return (
    (view.phase === "finalReveal" || view.phase === "dailyDoubleReveal") &&
    view.written?.spotlightPlayerId != null
  );
}

/** Every player in the written round on screen has locked a wager in. */
export function allWagersIn(view: ClientView): boolean {
  const field = view.written?.revealOrder ?? [];
  if (field.length === 0) return false;
  return field.every((id) =>
    Boolean(view.players.find((player) => player.id === id)?.hasWagered),
  );
}

/**
 * The clue is up and the host is reading it out, with no writing clock running.
 *
 * The written round's equivalent of an armed-but-unopened buzzer, and the host
 * owns the transition for the same reason they own that one: only they know
 * when they have finished the sentence. A clock guessing at reading pace either
 * talks over them or leaves the room waiting.
 */
export function isReadingWritten(view: ClientView): boolean {
  return (
    (view.phase === "dailyDoubleClue" || view.phase === "finalClue") &&
    view.finalDueAt === null
  );
}

/**
 * The answer can be put up and the clue ended without anybody scoring - what
 * the host does when the room has run dry.
 */
export function canRevealAnswer(view: ClientView): boolean {
  return view.phase === "clue";
}

/**
 * The obvious next beat, whatever it is.
 *
 * One intent, resolved in one place, so the space bar, the gamepad's A button
 * and the primary button on screen can never mean three different things.
 * `null` means there is nothing to carry on to - the host is being asked for a
 * ruling, or for a square.
 */
export function nextBeat(view: ClientView): HostAction | null {
  /*
   * A count-in is a count-in on both kinds of clue, and carrying on through one
   * means cutting it short - never ending the thing it is counting down to.
   *
   * This used to test `phase === "clue"`, so during a Daily Double's count-in
   * the next branch matched instead and space, or the gamepad's A, sent
   * `closeBuyIn`. The reducer accepts that while arming and freezes the field
   * to whoever picked the square, so one press of the button that means "yes,
   * carry on" locked the entire room out of a buy-in that had not opened yet.
   */
  if (view.buzzArming) return { type: "openBuzzersNow" };
  if (canOpenBuzzers(view)) return { type: "openBuzzers" };
  if (view.phase === "clueResolved") return { type: "backToBoard" };
  if (view.phase === "intro" || view.phase === "categoryReveal")
    return { type: "advanceIntro" };
  if (view.phase === "dailyDoubleBuzz") return { type: "closeBuyIn" };
  // Not until every wager is in - the reducer refuses it, so offering it as the
  // next beat means space and the gamepad fire into silence while the button
  // beside them is correctly greyed out.
  if (isWagerPhase(view.phase))
    return allWagersIn(view) ? { type: "revealWrittenClue" } : null;
  // Reading it out comes before writing, and writing before revealing.
  if (isReadingWritten(view)) return { type: "startWriting" };
  if (view.phase === "dailyDoubleClue" || view.phase === "finalClue")
    return { type: "beginWrittenReveal" };
  // Every response ruled on: the way out of a written round.
  if (
    (view.phase === "dailyDoubleReveal" || view.phase === "finalReveal") &&
    view.written?.spotlightPlayerId == null
  )
    return { type: "finishWrittenReveal" };
  if (view.phase === "roundEnd") {
    return view.roundIndex + 1 < view.roundCount
      ? { type: "nextRound" }
      : { type: "startFinal" };
  }
  return null;
}
