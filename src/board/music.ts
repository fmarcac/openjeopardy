/**
 * When the think music plays.
 *
 * Driven from the view rather than from events, on purpose. Events are
 * fire-and-forget: a board that reloads mid-clue, or reconnects after a dropped
 * socket, never receives the one that started the music and would sit in
 * silence under a running clock. State says what is true *now*, so the music
 * can be made to match it from any starting point.
 *
 * There are exactly two moments a room sits and waits, and both get the theme:
 * the 25 seconds after somebody rings in, and the 30 seconds of Final
 * Jeopardy!.
 */

import { audio } from "../audio/cues.js";
import type { ClientView } from "../shared/views.js";

type Cue = "answer" | "final" | null;

/** What should be playing, given where the game is. */
export function musicFor(view: ClientView): Cue {
  /*
   * Both written rounds get the think bed: a Daily Double is half a minute of a
   * room writing in silence otherwise, which is the exact moment the music
   * exists for.
   *
   * Only once the clock is running, though. The clue goes up first with no
   * deadline while the host reads it out, and starting the bed under them is
   * the same mistake as starting the countdown under them - the music *is* the
   * clock, so it begins when the clock does.
   */
  if (
    (view.phase === "finalClue" || view.phase === "dailyDoubleClue") &&
    view.finalDueAt !== null
  )
    return "final";
  if (
    view.phase === "clue" &&
    view.players.some((player) => player.isAnswering)
  ) {
    return "answer";
  }
  return null;
}

let playing: Cue = null;
/** Which clue the answer bed belongs to, so a new clue restarts it. */
let playingFor: string | null = null;

export function syncMusic(view: ClientView): void {
  const wanted = musicFor(view);
  const key = wanted === "answer" ? (view.clue?.id ?? null) : null;

  if (wanted === playing && key === playingFor) return;
  playing = wanted;
  playingFor = key;

  if (wanted === null) {
    audio.stopMusic();
    return;
  }

  if (wanted === "final") {
    // Final Jeopardy! is the one place the theme is heard from the top - it is
    // the thing everybody in the room is waiting for.
    audio.startMusic({ gain: 0.5, from: 0 });
    return;
  }

  // Under an answer clock the bed drops in somewhere further along, so a dozen
  // clues in a row do not all open with the same four bars.
  audio.startMusic({ gain: 0.32, from: 4 + Math.random() * 18 });
}

/** Forget what is playing - used when the surface tears down or resets. */
export function resetMusic(): void {
  playing = null;
  playingFor = null;
  audio.stopMusic(0.1);
}
