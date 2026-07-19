/**
 * Auto mode: the room hosting itself.
 *
 * With this on, the host is never asked to press Continue, Reveal, or Back to
 * the board. Their whole job becomes two things: pick a square, and say whether
 * a spoken answer was right. Everything between those - opening the buzzers,
 * showing the clue, letting an answer land, moving on - happens on a clock.
 *
 * Judging is deliberately *not* automated. A player says their answer out loud;
 * no server can hear it. Auto mode removes the buttons that only ever meant
 * "yes, carry on", which is all of them except the ruling.
 *
 * This file is pure. It maps a state to "what happens next, and how long from
 * now", and `room.ts` owns the timer that runs it - the same split the reducer
 * has with the rest of the room. That makes the pacing of a whole game night
 * unit-testable without a single timer.
 */

import {
  activeClue,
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
/**
 * How long auto mode waits on a missing wager before betting the minimum for
 * whoever is holding everybody up. Generous, because being bet the least you
 * could have bet is a bad outcome - just a better one than a stalled night.
 */
export const AUTO_WAGER_GRACE_MS = 45_000;

/** Reading pace, for working out how long a clue takes to say out loud. */
const MS_PER_WORD = 350;
const MIN_READ_MS = 3_000;
const MAX_READ_MS = 12_000;

/**
 * How long to leave a clue on screen before the buzzers arm.
 *
 * Scaled by length rather than fixed, because a fixed delay is wrong at both
 * ends: it either opens the buzzers over the top of a long clue still being
 * read, or leaves the room waiting on a five-word one. Floored and capped so a
 * pathological clue cannot stall or rush the board.
 */
export function readingTimeMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(MAX_READ_MS, Math.max(MIN_READ_MS, words * MS_PER_WORD));
}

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

    case "clue": {
      // Somebody is on the hook: the host is about to rule. Their call.
      if (state.answeringPlayerId) return null;
      // The count-in and the buzz window already run on their own timers.
      if (state.buzzArming || state.buzzersOpen) return null;
      const clue = activeClue(state);
      if (!clue) return null;
      // Fresh on screen, or reopened after a wrong answer: read it, then arm.
      return {
        action: { type: "openBuzzers" },
        delayMs: readingTimeMs(clue.clue),
      };
    }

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
      // Still waiting on somebody. The room does not hurry a wager - see
      // `room.ts`, which forces stragglers rather than stalling forever.
      if (field.some((player) => state.wagers[player.id] === undefined))
        return null;
      return {
        action: { type: "revealWrittenClue" },
        delayMs: AUTO_QUICK_MS,
      };
    }

    case "dailyDoubleClue":
    case "finalClue": {
      const field = revealOrder(state);
      const allIn = field.every(
        (player) => state.writtenResponses[player.id] !== undefined,
      );
      // Everyone locked in early, so do not sit out the rest of the clock.
      if (allIn)
        return { action: { type: "beginWrittenReveal" }, delayMs: AUTO_QUICK_MS };
      // Otherwise the writing clock runs; `room.ts` moves on when it expires.
      return null;
    }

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
