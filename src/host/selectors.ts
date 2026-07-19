/**
 * The few questions the cockpit keeps asking about the room.
 *
 * Shared by the panes and the keyboard shortcuts, so that a key and the button
 * beside it can never disagree about whether an action is available.
 */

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
