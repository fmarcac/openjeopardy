import { describe, expect, it } from "vitest";

import { parseGame, type Game } from "./schema.js";
import {
  ANSWER_WINDOW_MS,
  applyEarlyPress,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  EARLY_PRESS_FORGIVE_MS,
  EARLY_PRESS_PENALTY_MS,
  MAX_EARLY_PENALTY_MS,
  NO_EARLY_PRESSES,
  dailyDoubleWagerBounds,
  finalRevealOrder,
  finalWagerBounds,
  findPlayer,
  initialState,
  isFinalEligible,
  isRoundComplete,
  reduce,
  type Action,
  type GameState,
  type Player,
} from "./rules.js";

// --- Fixtures ---------------------------------------------------------------

function buildGame(overrides: { dailyDoubleAt?: string } = {}): Game {
  const category = (name: string, categoryIndex: number) => ({
    name,
    clues: [0, 1, 2, 3, 4].map((row) => ({
      clue: `${name} clue ${row}`,
      answer: `${name} answer ${row}`,
      ...(overrides.dailyDoubleAt === `c${categoryIndex}q${row}`
        ? { dailyDouble: true }
        : {}),
    })),
  });

  const round = (prefix: string) => ({
    categories: [0, 1].map((i) => category(`${prefix}${i}`, i)),
  });

  const result = parseGame({
    title: "Test Game",
    rounds: [round("A"), round("B")],
    final: {
      category: "FINALE",
      clue: "The final clue",
      answer: "The final answer",
    },
  });

  if (!result.ok)
    throw new Error(`fixture is invalid: ${result.errors.join("; ")}`);
  return result.game;
}

function player(
  id: string,
  score: number,
  extra: Partial<Player> = {},
): Player {
  return {
    id,
    name: id.toUpperCase(),
    score,
    connected: true,
    kind: "phone",
    colorIndex: 0,
    ...extra,
  };
}

/** Build a state that is mid-board with the given players. */
function seated(players: Player[], game = buildGame()): GameState {
  let state = reduce(initialState("TEST"), { type: "loadGame", game });
  for (const p of players)
    state = reduce(state, { type: "addPlayer", player: p });
  // Walk the opening so we land on a live board. `skipReveal` jumps the
  // category showcase, which has its own tests below.
  state = reduce(state, { type: "startGame" });
  state = reduce(state, { type: "advanceIntro" });
  state = reduce(state, { type: "skipReveal" });
  return state;
}

function run(state: GameState, ...actions: Action[]): GameState {
  return actions.reduce(reduce, state);
}

/**
 * The host calling for buzzers now arms a three-count first, so opening them in
 * a test takes both steps.
 */
const OPEN_BUZZERS: Action[] = [
  { type: "openBuzzers" },
  { type: "openBuzzersNow" },
];

const scoreOf = (state: GameState, id: string) =>
  findPlayer(state, id)?.score ?? NaN;

// --- Wager bounds -----------------------------------------------------------

describe("Daily Double wager bounds", () => {
  it("lets a leader bet their whole score", () => {
    expect(dailyDoubleWagerBounds(4200, 1000)).toEqual({ min: 5, max: 4200 });
  });

  it("lets a player below the board maximum still bet the board maximum", () => {
    expect(dailyDoubleWagerBounds(200, 1000)).toEqual({ min: 5, max: 1000 });
  });

  it("lets a player in the red bet the board maximum", () => {
    expect(dailyDoubleWagerBounds(-600, 2000)).toEqual({ min: 5, max: 2000 });
  });

  it("never allows a wager below $5", () => {
    expect(dailyDoubleWagerBounds(0, 1000).min).toBe(5);
  });
});

describe("Final Jeopardy! wager bounds", () => {
  it("caps the wager at the player score", () => {
    expect(finalWagerBounds(4200)).toEqual({ min: 0, max: 4200 });
  });

  it("allows a wager of nothing", () => {
    expect(finalWagerBounds(4200).min).toBe(0);
  });

  it("never offers a negative ceiling", () => {
    expect(finalWagerBounds(-500)).toEqual({ min: 0, max: 0 });
  });
});

describe("Final Jeopardy! eligibility", () => {
  it("excludes players at zero and below", () => {
    expect(isFinalEligible(player("a", 1))).toBe(true);
    expect(isFinalEligible(player("b", 0))).toBe(false);
    expect(isFinalEligible(player("c", -400))).toBe(false);
  });
});

// --- Scoring ----------------------------------------------------------------

describe("judging a normal clue", () => {
  it("awards the clue value and hands over control", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q2" }, // $600
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 120 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
    );

    expect(scoreOf(state, "a")).toBe(600);
    expect(state.controlPlayerId).toBe("a");
    expect(state.phase).toBe("clueResolved");
    expect(state.answerRevealed).toBe(true);
  });

  it("docks the clue value on a wrong answer and reopens the buzzers", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q2" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 120 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
    );

    expect(scoreOf(state, "a")).toBe(-600);
    expect(state.phase).toBe("clue");
    // Reopens via the count-in rather than instantly, so the ruling is heard.
    expect(state.buzzArming).toBe(true);
    expect(state.buzzersOpen).toBe(false);
    expect(state.lockedOutPlayerIds).toContain("a");
    expect(state.answerRevealed).toBe(false);
  });

  it("drives a score negative and keeps it there", () => {
    let state = seated([player("a", 200), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q4" }, // $1000
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
    );
    expect(scoreOf(state, "a")).toBe(-800);
  });

  it("resolves the clue once every player has missed it", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      // A wrong answer re-arms rather than reopening, so the count-in has to
      // run before the next player can ring in.
      { type: "openBuzzersNow" },
      { type: "buzz", playerId: "b", offsetMs: 20 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
    );

    expect(state.phase).toBe("clueResolved");
    expect(state.answerRevealed).toBe(true);
    expect(scoreOf(state, "a")).toBe(-200);
    expect(scoreOf(state, "b")).toBe(-200);
  });

  it("leaves scores untouched when nobody rings in", () => {
    let state = seated([player("a", 500), player("b", 300)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzzWindowExpired" },
    );

    expect(state.phase).toBe("clueResolved");
    expect(scoreOf(state, "a")).toBe(500);
    expect(scoreOf(state, "b")).toBe(300);
    expect(state.controlPlayerId).toBeNull();
  });
});

describe("arming the buzzers", () => {
  it("arms rather than opening, and publishes the instant they go live", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 10_000 },
    );

    expect(state.buzzArming).toBe(true);
    expect(state.buzzersOpen).toBe(false);
    expect(state.buzzOpensAt).toBe(10_000 + BUZZ_ARM_MS);
  });

  it("refuses a buzz during the three-count", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers" },
      { type: "buzz", playerId: "a", offsetMs: 5 },
      { type: "resolveBuzz" },
    );
    expect(state.buzzQueue).toHaveLength(0);
    expect(state.answeringPlayerId).toBeNull();
  });

  it("opens the buzzers and starts the window clock", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 10_000 },
      { type: "openBuzzersNow", at: 13_000 },
    );
    expect(state.buzzersOpen).toBe(true);
    expect(state.buzzArming).toBe(false);
    expect(state.buzzOpensAt).toBeNull();
    expect(state.buzzClosesAt).toBe(13_000 + BUZZ_WINDOW_MS);
  });

  it("ignores a second call for buzzers while already arming", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 10_000 },
    );
    const armed = state;
    state = reduce(state, { type: "openBuzzers", at: 20_000 });
    expect(state).toBe(armed); // no restarted countdown
  });

  it("starts the answer clock for whoever wins the buzz", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz", at: 50_000 },
    );
    expect(state.answerDueAt).toBe(50_000 + ANSWER_WINDOW_MS);
    expect(state.buzzClosesAt).toBeNull();
  });

  it("counts in again after a wrong answer instead of reopening instantly", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false, at: 90_000 },
    );

    // The ruling needs air before the next buzz lands on top of it.
    expect(state.buzzersOpen).toBe(false);
    expect(state.buzzArming).toBe(true);
    expect(state.buzzOpensAt).toBe(90_000 + BUZZ_ARM_MS);
    expect(state.buzzClosesAt).toBeNull();
    expect(state.answerDueAt).toBeNull();
  });

  it("refuses a buzz during the gap after a wrong answer", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false, at: 90_000 },
      { type: "buzz", playerId: "b", offsetMs: 20 },
      { type: "resolveBuzz" },
    );
    expect(state.buzzQueue).toHaveLength(0);
    expect(state.answeringPlayerId).toBeNull();
  });

  it("opens for everyone still eligible once that gap expires", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false, at: 90_000 },
      { type: "openBuzzersNow", at: 92_000 },
      { type: "buzz", playerId: "b", offsetMs: 30 },
      { type: "resolveBuzz" },
    );
    expect(state.answeringPlayerId).toBe("b");
    // The player who already missed it stays out.
    expect(state.lockedOutPlayerIds).toContain("a");
  });

  it("clears every clock when the clue resolves", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz", at: 1_000 },
      { type: "judge", correct: true, at: 2_000 },
    );
    expect(state.buzzOpensAt).toBeNull();
    expect(state.buzzClosesAt).toBeNull();
    expect(state.answerDueAt).toBeNull();
    expect(state.buzzArming).toBe(false);
  });

  it("never arms on a Daily Double", () => {
    const game = buildGame({ dailyDoubleAt: "c0q3" });
    let state = seated([player("a", 500)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 200 },
      { type: "openBuzzers" },
    );
    expect(state.buzzArming).toBe(false);
    expect(state.buzzersOpen).toBe(false);
  });
});

describe("buzzing", () => {
  it("gives the clue to the earliest press, not the first packet to arrive", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      // B's message arrives first, but A pressed 80ms earlier. Within the grace
      // window both are queued, and A - who was actually faster - wins.
      { type: "buzz", playerId: "b", offsetMs: 300 },
      { type: "buzz", playerId: "a", offsetMs: 220 },
      { type: "resolveBuzz" },
    );
    expect(state.answeringPlayerId).toBe("a");
    expect(state.buzzQueue.map((entry) => entry.playerId)).toEqual(["a", "b"]);
  });

  it("does not lock anyone in before the grace window closes", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "b", offsetMs: 300 },
    );
    expect(state.answeringPlayerId).toBeNull();
    expect(state.buzzersOpen).toBe(true);
  });

  it("honours a buzz that lands exactly as the window closes", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: BUZZ_WINDOW_MS - 10 },
      { type: "buzzWindowExpired" },
    );
    expect(state.answeringPlayerId).toBe("a");
    expect(state.phase).toBe("clue");
  });

  it("ignores buzzes before the host opens the buzzers", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "buzz", playerId: "a", offsetMs: 5 },
    );
    expect(state.answeringPlayerId).toBeNull();
    expect(state.buzzQueue).toHaveLength(0);
  });

  it("ignores a second buzz from a player already in the queue", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "buzz", playerId: "a", offsetMs: 10 }, // mashing to improve their time
    );
    expect(state.buzzQueue).toHaveLength(1);
    expect(state.buzzQueue[0]!.offsetMs).toBe(100);
  });

  it("ignores a locked-out player trying again", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "buzz", playerId: "a", offsetMs: 20 },
      { type: "resolveBuzz" },
    );
    expect(state.answeringPlayerId).toBeNull();
  });
});

// --- Daily Double -----------------------------------------------------------

describe("Daily Double", () => {
  const game = buildGame({ dailyDoubleAt: "c0q3" });

  it("asks the controlling player to wager before showing the clue", () => {
    let state = seated([player("a", 1000), player("b", 0)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "b", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
      { type: "backToBoard" },
      { type: "pickClue", clueId: "r0c0q3" },
    );

    expect(state.phase).toBe("dailyDoubleWager");
    expect(state.answeringPlayerId).toBe("b"); // b took control
    // The clue is selected but the phase gates it - the wagering player must
    // not see what they're betting on. `views.ts` withholds the text here.
    expect(state.activeClueId).toBe("r0c0q3");
  });

  it("clamps an over-sized wager to the legal maximum", () => {
    let state = seated([player("a", 300)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 999_999 },
    );
    // Score is 300, board top value is 1000, so the ceiling is 1000.
    expect(state.wagers["a"]).toBe(1000);
    expect(state.phase).toBe("clue");
  });

  it("clamps an under-sized wager up to $5", () => {
    let state = seated([player("a", 300)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 0 },
    );
    expect(state.wagers["a"]).toBe(5);
  });

  it("pays the wager, not the clue value", () => {
    let state = seated([player("a", 2000)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 1500 },
      { type: "judge", correct: true },
    );
    expect(scoreOf(state, "a")).toBe(3500);
  });

  it("ends the clue immediately when the wagering player misses it", () => {
    let state = seated([player("a", 2000), player("b", 2000)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 1500 },
      { type: "judge", correct: false },
    );
    expect(scoreOf(state, "a")).toBe(500);
    expect(scoreOf(state, "b")).toBe(2000); // nobody else was ever in for it
    expect(state.phase).toBe("clueResolved");
  });

  /**
   * Anyone may take the Daily Double, not only whoever held the board.
   *
   * The show gives it to the player who uncovered it, but that assumes the
   * board knows who that was. Here control goes stale - the host picks on
   * someone's behalf, or the last clue went unanswered - and a wager prompt
   * stuck on the wrong phone stops the game dead.
   */
  it("accepts a wager from any player, and gives them the clue", () => {
    let state = seated([player("a", 1000), player("b", 400)], game);
    state = { ...state, controlPlayerId: "a" };
    state = run(state, { type: "pickClue", clueId: "r0c0q3" });
    expect(state.phase).toBe("dailyDoubleWager");

    state = run(state, { type: "submitWager", playerId: "b", amount: 300 });
    expect(state.phase).toBe("clue");
    expect(state.answeringPlayerId).toBe("b");
    expect(state.wagers["b"]).toBe(300);
  });

  /** The bounds follow whoever actually wagered, not whoever had the board. */
  it("bounds the wager by the wagering player's own score", () => {
    let state = seated([player("a", 8000), player("b", 100)], game);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "b", amount: 9999 },
    );
    // b has $100, so the ceiling is the board maximum rather than a's score.
    expect(state.wagers["b"]).toBe(1000);
  });

  /**
   * Nobody rings in on a Daily Double, so `resolveBuzz` - which is what starts
   * the answer clock on an ordinary clue - never runs. Without a clock set here
   * the clue arrived reading 0.0s and the player had no idea how long they had.
   */
  it("starts the answer clock when the wager is locked in", () => {
    let state = seated([player("a", 1000)], game);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 500, at: 7_000 },
    );
    expect(state.answerDueAt).toBe(7_000 + ANSWER_WINDOW_MS);
  });

  it("does not open the buzzers", () => {
    let state = seated([player("a", 2000)], game);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3" },
      { type: "submitWager", playerId: "a", amount: 500 },
      ...OPEN_BUZZERS,
    );
    expect(state.buzzersOpen).toBe(false);
  });
});

// --- Round progression ------------------------------------------------------

describe("rounds", () => {
  it("ends the round once the last clue is played", () => {
    let state = seated([player("a", 0)]);
    const round = state.game!.rounds[0]!;
    for (const category of round.categories) {
      for (const clue of category.clues) {
        state = run(
          state,
          { type: "pickClue", clueId: clue.id },
          ...OPEN_BUZZERS,
          { type: "buzzWindowExpired" },
          { type: "backToBoard" },
        );
      }
    }

    expect(isRoundComplete(state)).toBe(true);
    expect(state.phase).toBe("roundEnd");
  });

  it("doubles the clue values in the second round", () => {
    const game = buildGame();
    expect(game.rounds[0]!.categories[0]!.clues[0]!.value).toBe(200);
    expect(game.rounds[1]!.categories[0]!.clues[0]!.value).toBe(400);
    expect(game.rounds[0]!.topValue).toBe(1000);
    expect(game.rounds[1]!.topValue).toBe(2000);
  });

  it("clears the board and wagers when moving to the next round", () => {
    let state = seated([player("a", 0)]);
    state = {
      ...state,
      phase: "roundEnd",
      playedClueIds: ["r0c0q0"],
      wagers: { a: 500 },
    };
    state = reduce(state, { type: "nextRound" });

    expect(state.roundIndex).toBe(1);
    expect(state.playedClueIds).toEqual([]);
    expect(state.wagers).toEqual({});
    expect(state.phase).toBe("categoryReveal");
  });
});

// --- Final Jeopardy! --------------------------------------------------------

describe("Final Jeopardy!", () => {
  function atFinalWager(players: Player[]): GameState {
    const state = seated(players);
    return reduce({ ...state, phase: "roundEnd" }, { type: "startFinal" });
  }

  it("skips straight to the podium when nobody is in the black", () => {
    const state = atFinalWager([player("a", 0), player("b", -200)]);
    expect(state.phase).toBe("podium");
  });

  it("holds the clue back until every finalist has wagered", () => {
    let state = atFinalWager([player("a", 1000), player("b", 2000)]);
    state = run(
      state,
      { type: "submitWager", playerId: "a", amount: 500 },
      { type: "revealFinalClue" },
    );
    expect(state.phase).toBe("finalWager");

    state = run(
      state,
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealFinalClue" },
    );
    expect(state.phase).toBe("finalClue");
  });

  it("ignores a player in the red who tries to wager", () => {
    let state = atFinalWager([player("a", 1000), player("b", -200)]);
    state = reduce(state, { type: "submitWager", playerId: "b", amount: 100 });
    expect(state.wagers["b"]).toBeUndefined();
  });

  it("clamps a wager to the player score", () => {
    let state = atFinalWager([player("a", 1000)]);
    state = reduce(state, { type: "submitWager", playerId: "a", amount: 5000 });
    expect(state.wagers["a"]).toBe(1000);
  });

  it("reveals responses from the lowest score up", () => {
    const state = atFinalWager([
      player("a", 3000),
      player("b", 1000),
      player("c", 2000),
    ]);
    expect(finalRevealOrder(state).map((p) => p.id)).toEqual(["b", "c", "a"]);
  });

  it("applies each wager as it is judged and ends at the podium", () => {
    let state = atFinalWager([player("a", 3000), player("b", 1000)]);
    state = run(
      state,
      { type: "submitWager", playerId: "a", amount: 2000 },
      { type: "submitWager", playerId: "b", amount: 1000 },
      { type: "revealFinalClue" },
      { type: "beginFinalReveal" },
      { type: "judgeFinal", correct: false }, // b, the trailing player, first
    );
    expect(scoreOf(state, "b")).toBe(0);
    expect(state.phase).toBe("finalReveal");

    state = reduce(state, { type: "judgeFinal", correct: true });
    expect(scoreOf(state, "a")).toBe(5000);
    expect(state.phase).toBe("podium");
  });

  it("does not let a non-finalist response through", () => {
    let state = atFinalWager([player("a", 1000), player("b", -50)]);
    state = run(
      state,
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "revealFinalClue" },
      { type: "submitFinalResponse", playerId: "b", response: "what is nope" },
    );
    expect(state.finalResponses["b"]).toBeUndefined();
  });
});

// --- Host override ----------------------------------------------------------

describe("host override", () => {
  it("adjusts a score in any phase", () => {
    let state = seated([player("a", 1000)]);
    state = reduce(state, { type: "adjustScore", playerId: "a", delta: -400 });
    expect(scoreOf(state, "a")).toBe(600);

    state = reduce(
      { ...state, phase: "podium" },
      { type: "adjustScore", playerId: "a", delta: 400 },
    );
    expect(scoreOf(state, "a")).toBe(1000);
  });

  it("resets scores but keeps the players and the loaded game", () => {
    let state = seated([player("a", 1000), player("b", -200)]);
    state = reduce(state, { type: "resetGame" });
    expect(state.players.map((p) => p.score)).toEqual([0, 0]);
    expect(state.game).not.toBeNull();
    expect(state.phase).toBe("lobby");
  });
});

// --- Robustness -------------------------------------------------------------

describe("out-of-phase actions", () => {
  it("are ignored rather than throwing", () => {
    const state = seated([player("a", 0)]);
    const actions: Action[] = [
      { type: "judge", correct: true },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 0 },
      { type: "nextRound" },
      { type: "judgeFinal", correct: true },
      { type: "backToBoard" },
      { type: "revealFinalClue" },
      { type: "submitFinalResponse", playerId: "a", response: "x" },
    ];
    for (const action of actions) {
      expect(() => reduce(state, action)).not.toThrow();
      expect(reduce(state, action).phase).toBe("board");
    }
  });

  it("ignores a pick for a clue that was already played", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzzWindowExpired" },
      { type: "backToBoard" },
      { type: "pickClue", clueId: "r0c0q0" },
    );
    expect(state.phase).toBe("board");
    expect(state.activeClueId).toBeNull();
  });

  it("ignores a buzz from an unknown player", () => {
    let state = seated([player("a", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "ghost", offsetMs: 1 },
    );
    expect(state.answeringPlayerId).toBeNull();
  });

  it("drops a removed player out of the buzz queue and control", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 5 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
      { type: "removePlayer", playerId: "a" },
    );
    expect(state.controlPlayerId).toBeNull();
    expect(state.buzzQueue).toHaveLength(0);
  });
});

/**
 * The opening showcase.
 *
 * The show reads the categories out one at a time before anybody picks
 * anything. This used to be a single `categoryReveal` step that the host
 * clicked through blind, so the room saw a title card and then a fully formed
 * board with nothing in between.
 */
describe("the category showcase", () => {
  /** A game state parked on the title card, before the showcase starts. */
  function opened(): GameState {
    let state = reduce(initialState("TEST"), {
      type: "loadGame",
      game: buildGame(),
    });
    state = reduce(state, { type: "addPlayer", player: player("a", 0) });
    return reduce(state, { type: "startGame" });
  }

  it("starts on the title card, not the board", () => {
    expect(opened().phase).toBe("intro");
  });

  it("moves from the title card to the first category", () => {
    const state = reduce(opened(), { type: "advanceIntro" });
    expect(state.phase).toBe("categoryReveal");
    expect(state.categoryRevealIndex).toBe(0);
  });

  it("walks one category at a time rather than jumping to the board", () => {
    let state = reduce(opened(), { type: "advanceIntro" });
    const categories = state.game!.rounds[0]!.categories.length;
    expect(categories).toBeGreaterThan(1);

    for (let i = 1; i < categories; i += 1) {
      state = reduce(state, { type: "advanceIntro" });
      expect(state.phase, `after ${i} advances`).toBe("categoryReveal");
      expect(state.categoryRevealIndex).toBe(i);
    }
  });

  it("opens the board once the last category has been read", () => {
    let state = reduce(opened(), { type: "advanceIntro" });
    const categories = state.game!.rounds[0]!.categories.length;
    for (let i = 0; i < categories; i += 1)
      state = reduce(state, { type: "advanceIntro" });
    expect(state.phase).toBe("board");
  });

  it("lets the host skip straight to a live board", () => {
    const state = reduce(opened(), { type: "skipReveal" });
    expect(state.phase).toBe("board");
  });

  it("lets the host skip out of a showcase already under way", () => {
    let state = run(opened(), { type: "advanceIntro" }, { type: "advanceIntro" });
    expect(state.phase).toBe("categoryReveal");
    state = reduce(state, { type: "skipReveal" });
    expect(state.phase).toBe("board");
  });

  /** Skipping is an opening control, not a way out of a live clue. */
  it("ignores a skip once the game is under way", () => {
    const state = seated([player("a", 0)]);
    expect(reduce(state, { type: "skipReveal" })).toBe(state);
  });

  /** The second board is as unfamiliar as the first, so it gets its own run. */
  it("runs the showcase again for the next round, from the top", () => {
    let state = seated([player("a", 500)]);
    const round = state.game!.rounds[0]!;
    for (const category of round.categories)
      for (const clue of category.clues)
        state = run(
          state,
          { type: "pickClue", clueId: clue.id },
          { type: "revealAnswer" },
          { type: "backToBoard" },
        );

    expect(state.phase).toBe("roundEnd");
    state = reduce(state, { type: "nextRound" });
    expect(state.phase).toBe("categoryReveal");
    expect(state.categoryRevealIndex).toBe(0);
  });

  it("ignores an advance once the board is live", () => {
    const state = seated([player("a", 0)]);
    expect(reduce(state, { type: "advanceIntro" })).toBe(state);
  });
});

/**
 * Who answers next, and who picks next.
 *
 * Both of these exist to stop one player monopolising the game by being wrong:
 * the queue means a near-miss earns the next go rather than another race, and
 * losing the board on your own pick means a cold streak cannot hold a column.
 */
describe("working down the buzz queue", () => {
  /** Three players, all of whom rang in, in a known order. */
  function raced(): GameState {
    let state = seated([player("a", 0), player("b", 0), player("c", 0)]);
    return run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 180 },
      { type: "buzz", playerId: "b", offsetMs: 240 },
      { type: "buzz", playerId: "c", offsetMs: 700 },
      { type: "resolveBuzz" },
    );
  }

  it("asks the fastest first", () => {
    expect(raced().answeringPlayerId).toBe("a");
  });

  /** The whole point: b was 60ms behind, so b is next - no second race. */
  it("hands a miss straight to whoever was next fastest", () => {
    const state = run(raced(), { type: "judge", correct: false });
    expect(state.answeringPlayerId).toBe("b");
    expect(state.buzzersOpen).toBe(false);
    expect(state.buzzArming).toBe(false);
  });

  it("starts a fresh answer clock for each player it hands to", () => {
    const state = run(raced(), { type: "judge", correct: false, at: 5_000 });
    expect(state.answerDueAt).toBe(5_000 + ANSWER_WINDOW_MS);
  });

  it("works all the way down the queue", () => {
    let state = run(raced(), { type: "judge", correct: false });
    expect(state.answeringPlayerId).toBe("b");
    state = run(state, { type: "judge", correct: false });
    expect(state.answeringPlayerId).toBe("c");
  });

  /** A player who has already answered is out of this clue for good. */
  it("never comes back to someone who already missed", () => {
    let state = run(raced(), { type: "judge", correct: false });
    state = run(state, { type: "judge", correct: false });
    expect(state.lockedOutPlayerIds).toEqual(["a", "b"]);
    expect(state.answeringPlayerId).toBe("c");
  });

  it("refuses a second buzz from a player who already rang in", () => {
    const state = raced();
    const again = reduce(state, { type: "buzz", playerId: "b", offsetMs: 900 });
    expect(again).toBe(state);
  });

  it("refuses a buzz from someone locked out of this clue", () => {
    const state = run(raced(), { type: "judge", correct: false });
    const again = reduce(state, { type: "buzz", playerId: "a", offsetMs: 900 });
    expect(again).toBe(state);
  });

  /**
   * Once the original race is exhausted the clue goes back to the room - but
   * only to players who never rang in, and only after the count-in.
   */
  it("reopens to the room once the queue runs out", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false, at: 9_000 },
    );

    expect(state.answeringPlayerId).toBeNull();
    expect(state.buzzArming).toBe(true);
    expect(state.buzzOpensAt).toBe(9_000 + BUZZ_ARM_MS);
    expect(state.buzzQueue).toHaveLength(0);
  });

  it("resolves the clue when the queue and the room are both exhausted", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "buzz", playerId: "b", offsetMs: 200 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "judge", correct: false },
    );

    expect(state.phase).toBe("clueResolved");
    expect(state.answerRevealed).toBe(true);
  });
});

describe("losing the board on your own pick", () => {
  /** A state where `a` holds the board and has just got their own clue wrong. */
  function holderMissed(): GameState {
    let state = seated([player("a", 0), player("b", 0), player("c", 0)]);
    state = { ...state, controlPlayerId: "a" };
    return run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "revealAnswer" },
    );
  }

  it("passes the board to the drawn player", () => {
    const state = run(holderMissed(), {
      type: "backToBoard",
      nextPickerId: "c",
    });
    expect(state.controlPlayerId).toBe("c");
  });

  /** Without a draw there is nobody to give it to, so it stays put. */
  it("keeps the board when no replacement was drawn", () => {
    const state = run(holderMissed(), { type: "backToBoard" });
    expect(state.controlPlayerId).toBe("a");
  });

  it("ignores a draw that names the player who just missed", () => {
    const state = run(holderMissed(), {
      type: "backToBoard",
      nextPickerId: "a",
    });
    expect(state.controlPlayerId).toBe("a");
  });

  it("ignores a draw naming somebody who is not in the room", () => {
    const state = run(holderMissed(), {
      type: "backToBoard",
      nextPickerId: "nobody",
    });
    expect(state.controlPlayerId).toBe("a");
  });

  /** Answering correctly is how you keep the board - that has not changed. */
  it("leaves the board with a holder who got it right", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
      { type: "backToBoard", nextPickerId: "b" },
    );
    expect(state.controlPlayerId).toBe("a");
  });

  /** Somebody else answering correctly takes the board, as it always did. */
  it("hands the board to whoever answered correctly", () => {
    let state = seated([player("a", 0), player("b", 0), player("c", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "buzz", playerId: "b", offsetMs: 150 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "judge", correct: true },
      { type: "backToBoard", nextPickerId: "c" },
    );
    expect(state.controlPlayerId).toBe("b");
  });

  /**
   * A clue nobody rang in on is not a miss. The holder keeps the board rather
   * than being punished for a question the whole room ducked.
   */
  it("keeps the board when nobody rang in at all", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzzWindowExpired" },
      { type: "backToBoard", nextPickerId: "b" },
    );
    expect(state.controlPlayerId).toBe("a");
  });
});

/**
 * The early-press handicap.
 *
 * This is the rule most likely to be argued about at a party, so the tests are
 * written as the arguments themselves: the eager player must not be charged,
 * the spammer must be, and nobody may ever be removed from the clue entirely.
 */
describe("the early-press handicap", () => {
  /** Press `count` times, `gapMs` apart, and report what it cost. */
  const spam = (count: number, gapMs: number, from = 1_000): number => {
    let tally = NO_EARLY_PRESSES;
    for (let i = 0; i < count; i += 1) {
      tally = applyEarlyPress(tally, from + i * gapMs);
    }
    return tally.penaltyMs;
  };

  it("charges nothing for the first press", () => {
    // Pressing once during the count-in is eagerness, not cheating.
    expect(spam(1, 0)).toBe(0);
  });

  it("charges nothing for taps spaced further apart than the forgive window", () => {
    expect(spam(4, EARLY_PRESS_FORGIVE_MS)).toBe(0);
  });

  it("charges every tap that lands inside the forgive window", () => {
    expect(spam(2, 50)).toBe(EARLY_PRESS_PENALTY_MS);
    expect(spam(4, 50)).toBe(EARLY_PRESS_PENALTY_MS * 3);
  });

  it("caps the handicap however long the spamming goes on", () => {
    // The cap is the promise that you are never removed from the clue: the
    // worst case is a late start inside a window that is still ten seconds long.
    expect(spam(500, 20)).toBe(MAX_EARLY_PENALTY_MS);
    expect(MAX_EARLY_PENALTY_MS).toBeLessThan(BUZZ_WINDOW_MS);
  });

  it("hands a step back for every quiet stretch, so it is a rate and not a tally", () => {
    let tally = NO_EARLY_PRESSES;
    for (let i = 0; i < 4; i += 1) tally = applyEarlyPress(tally, 1_000 + i * 50);
    expect(tally.penaltyMs).toBe(EARLY_PRESS_PENALTY_MS * 3);

    // Stop pressing, and the next press is free *and* refunds a step.
    tally = applyEarlyPress(tally, 1_150 + EARLY_PRESS_FORGIVE_MS);
    expect(tally.penaltyMs).toBe(EARLY_PRESS_PENALTY_MS * 2);
  });

  it("never goes negative, however patient the player is", () => {
    let tally = NO_EARLY_PRESSES;
    for (let i = 0; i < 10; i += 1) {
      tally = applyEarlyPress(tally, 1_000 + i * EARLY_PRESS_FORGIVE_MS * 2);
    }
    expect(tally.penaltyMs).toBe(0);
  });

  it("still leaves a fully-spammed player most of the buzz window", () => {
    expect(BUZZ_WINDOW_MS - MAX_EARLY_PENALTY_MS).toBeGreaterThan(8_000);
  });
});
