/**
 * Auto mode: the room hosting itself.
 *
 * With this on, the host is never asked to press Continue, Reveal, or Back to
 * the board. Their whole job becomes three things: pick a square, open the
 * buzzers when they have finished reading, and say whether a spoken answer was
 * right. Everything between those happens on a clock.
 *
 * The three that are left are the three no clock can do. Judging needs somebody
 * who can hear the answer. Opening the buzzers needs somebody who knows they
 * have finished the sentence - a timer scaled to the length of a clue is a
 * guess at reading pace, and being wrong either talks over the host or leaves
 * the room waiting. Auto mode removes the buttons that only ever meant "yes,
 * carry on"; those three never meant that.
 *
 * This file is pure. It maps a state to "what happens next, and how long from
 * now", and `room.ts` owns the timer that runs it - the same split the reducer
 * has with the rest of the room. That makes the pacing of a whole game night
 * unit-testable without a single timer.
 */

import {
  revealOrder,
  type Action,
  type GameState,
} from "../src/shared/rules.js";

/**
 * How long the room sits on something before moving itself on.
 *
 * Five seconds is the house default and most things use it. The two that do not
 * are the ones where five seconds is measurably the wrong answer: reading a
 * clue aloud takes as long as the clue is, and an answer nobody got is the one
 * the room actually wants to look at.
 */
export const AUTO_BEAT_MS = 5_000;
/** An answer nobody got right. The groan needs somewhere to go. */
export const AUTO_MISSED_MS = 8_000;
/** Enough of a pause that a screen change is not instant, but no more. */
export const AUTO_QUICK_MS = 2_000;

/** Somebody rang in and was not subsequently ruled wrong. */
function someoneGotIt(state: GameState): boolean {
  return state.buzzQueue.some(
    (entry) => !state.lockedOutPlayerIds.includes(entry.playerId),
  );
}

export interface AutoStep {
  readonly action: Action;
  readonly delayMs: number;
}

/**
 * What the room should do to itself next, and when.
 *
 * `null` means "nothing - wait for a human". That is the correct answer in
 * exactly three places: a live board (the host is picking), a player on the
 * hook (the host is about to rule), and a response in the spotlight (same).
 * Everywhere else, auto mode carries on by itself.
 */
export function nextAutoStep(state: GameState): AutoStep | null {
  switch (state.phase) {
    // The opening card, and the category showcase that follows it.
    case "intro":
      return { action: { type: "advanceIntro" }, delayMs: AUTO_BEAT_MS };
    case "categoryReveal":
      return { action: { type: "advanceIntro" }, delayMs: AUTO_BEAT_MS };

    // The host is picking. Nothing to do but wait for them.
    case "board":
      return null;

    /*
     * A live clue is the host's, from end to end.
     *
     * Opening the buzzers used to happen on a timer scaled to the length of the
     * clue, which is a guess at how fast somebody reads aloud - and being wrong
     * either talks over the host or leaves the room waiting. The host knows
     * when they have finished the sentence, and nobody else does.
     *
     * So auto mode asks for three things across a whole game: pick a square,
     * open the buzzers, rule on the answer. Everything between them is a clock.
     */
    case "clue":
      return null;

    case "clueResolved":
      return {
        action: { type: "backToBoard" },
        delayMs: someoneGotIt(state) ? AUTO_BEAT_MS : AUTO_MISSED_MS,
      };

    case "roundEnd":
      return {
        action:
          state.game && state.roundIndex + 1 < state.game.rounds.length
            ? { type: "nextRound" }
            : { type: "startFinal" },
        delayMs: AUTO_BEAT_MS,
      };

    // The buy-in arms and closes on the buzz timers already.
    case "dailyDoubleBuzz":
      return null;

    case "dailyDoubleWager":
    case "finalWager": {
      const field = revealOrder(state);
      // Still waiting on somebody. The wager clock is what unsticks this, and
      // it runs in both modes now - a room hosted by hand could otherwise wait
      // on one distracted player forever.
      if (field.some((player) => state.wagers[player.id] === undefined))
        return null;
      return {
        action: { type: "revealWrittenClue" },
        delayMs: AUTO_QUICK_MS,
      };
    }

    /*
     * The clue is up. Two different waits live here and both are somebody
     * else's to end.
     *
     * Before the clock starts, the host is reading the question out, and only
     * they know when they have finished the sentence - the same reason opening
     * the buzzers is theirs. After it starts, the field is writing, and the
     * reducer begins the reveal itself the moment the last response lands, in
     * both modes. All that is left for a clock is somebody running out of time,
     * which `room.ts` handles off the deadline.
     */
    case "dailyDoubleClue":
    case "finalClue":
      return null;

    case "dailyDoubleReveal":
    case "finalReveal": {
      // A card is up and the host is ruling on it.
      if (revealOrder(state)[state.revealCount]) return null;
      // Everybody ruled on, and the correct response is on the board. This is
      // the one beat auto mode must not rush: it is the whole point of the
      // round, and nobody has read it yet.
      return {
        action: { type: "finishWrittenReveal" },
        delayMs: AUTO_MISSED_MS,
      };
    }

    // The end of the night. It stays on screen until somebody says otherwise.
    case "podium":
    case "lobby":
      return null;
  }
}
