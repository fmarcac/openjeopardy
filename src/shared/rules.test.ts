import { describe, expect, it } from "vitest";

import { parseGame, type Game } from "./schema.js";
import {
  ANSWER_WINDOW_MS,
  applyEarlyPress,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  EARLY_PRESS_FORGIVE_MS,
  EARLY_PRESS_FREE,
  EARLY_PRESS_PENALTY_MS,
  MAX_EARLY_PENALTY_MS,
  NO_EARLY_PRESSES,
  DAILY_DOUBLE_WAGER_MS,
  FINAL_THINK_MS,
  FINAL_WAGER_MS,
  isReadingWritten,
  PICK_WINDOW_MS,
  revealOrder,
  dailyDoubleWagerBounds,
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

  /**
   * A Daily Double arms the moment it is uncovered, without the host calling
   * for buzzers - the buy-in is part of uncovering the square. It is still not
   * a race: the count-in exists so nobody misses their one chance to be in.
   */
  it("arms its own buy-in the moment it is uncovered", () => {
    const game = buildGame({ dailyDoubleAt: "c0q3" });
    let state = seated([player("a", 500)], game);
    state = run(state, { type: "pickClue", clueId: "r0c0q3", at: 1_000 });

    expect(state.phase).toBe("dailyDoubleBuzz");
    expect(state.buzzArming).toBe(true);
    expect(state.buzzersOpen).toBe(false);
    expect(state.buzzOpensAt).toBe(1_000 + BUZZ_ARM_MS);

    // And the host calling for buzzers on top of that changes nothing.
    state = run(state, { type: "openBuzzers", at: 2_000 });
    expect(state.buzzOpensAt).toBe(1_000 + BUZZ_ARM_MS);

    state = run(state, { type: "openBuzzersNow", at: 3_000 });
    expect(state.buzzersOpen).toBe(true);
    expect(state.buzzClosesAt).toBe(3_000 + BUZZ_WINDOW_MS);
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

/*
 * The Daily Double, which is a written round now.
 *
 * Buy in, wager blind, write, and be revealed one at a time - the same four
 * beats as Final Jeopardy!, and running on the same four actions. The show
 * gives the square to whoever uncovered it and nobody else plays; here anybody
 * can buy in, which is the point of the change.
 */
describe("Daily Double", () => {
  const game = buildGame({ dailyDoubleAt: "c0q3" });

  /** Seat a field, uncover the Daily Double, and let `extra` players buy in. */
  function uncover(
    players: Player[],
    picker: string,
    extra: string[] = [],
  ): GameState {
    let state = seated(players, game);
    state = { ...state, controlPlayerId: picker };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q3", at: 1_000 },
      // Uncovering arms the buy-in; the count-in has to run before anybody can
      // actually ring in, exactly as it does on an ordinary clue.
      { type: "openBuzzersNow", at: 1_000 + BUZZ_ARM_MS },
    );
    for (const id of extra)
      state = run(state, { type: "buzz", playerId: id, offsetMs: 200 });
    return state;
  }

  it("opens for buy-ins with whoever picked it already in", () => {
    const state = uncover([player("a", 1000), player("b", 400)], "a");
    expect(state.phase).toBe("dailyDoubleBuzz");
    expect(state.buzzersOpen).toBe(true);
    // They found it. Making somebody race for their own Daily Double is the
    // sort of rule that ends an evening.
    expect(state.writtenField).toEqual(["a"]);
  });

  it("lets anybody else buy in by ringing in", () => {
    const state = uncover(
      [player("a", 1000), player("b", 400), player("c", 700)],
      "a",
      ["b"],
    );
    expect(state.phase).toBe("dailyDoubleBuzz");
    expect(state.writtenField).toEqual(["a", "b"]);
  });

  it("treats a second press as already being in, not an error", () => {
    const state = uncover(
      [player("a", 1000), player("b", 400), player("c", 700)],
      "a",
      ["b", "b", "b"],
    );
    expect(state.writtenField).toEqual(["a", "b"]);
  });

  /*
   * Nobody left to wait for, so there is nothing left for the window to do.
   * Making a room that has already decided watch a bar drain is dead time.
   */
  it("closes the buy-in the moment everybody is in", () => {
    const state = uncover([player("a", 1000), player("b", 400)], "a", ["b"]);
    expect(state.phase).toBe("dailyDoubleWager");
    // And the field is already frozen in reveal order.
    expect(state.writtenField).toEqual(["b", "a"]);
  });

  it("freezes the field lowest score first when the buy-in closes", () => {
    let state = uncover(
      [player("a", 3000), player("b", 400), player("c", 1500)],
      "a",
      ["b", "c"],
    );
    state = run(state, { type: "closeBuyIn" });
    expect(state.phase).toBe("dailyDoubleWager");
    // Reveal order, so the round builds the same way Final does rather than
    // following the order thumbs happened to land in.
    expect(state.writtenField).toEqual(["b", "c", "a"]);
    expect(state.buzzersOpen).toBe(false);
  });

  it("closes the buy-in when the window runs out, not only on the host", () => {
    let state = uncover([player("a", 1000)], "a");
    state = run(state, { type: "buzzWindowExpired" });
    expect(state.phase).toBe("dailyDoubleWager");
  });

  it("asks everyone who bought in for a wager, bounded by their own score", () => {
    let state = uncover([player("a", 8000), player("b", 100)], "a", ["b"]);
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 999_999 },
      { type: "submitWager", playerId: "b", amount: 999_999 },
    );
    // a can bet their whole score; b has $100, so their ceiling is the board
    // maximum rather than a's pile.
    expect(state.wagers["a"]).toBe(8000);
    expect(state.wagers["b"]).toBe(1000);
  });

  it("clamps an under-sized wager up to $5", () => {
    let state = uncover([player("a", 300)], "a");
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 0 },
    );
    expect(state.wagers["a"]).toBe(5);
  });

  it("takes no wager from a player who never bought in", () => {
    let state = uncover([player("a", 1000), player("b", 400)], "a");
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "b", amount: 300 },
    );
    expect(state.wagers["b"]).toBeUndefined();
  });

  it("shows nobody the clue until every wager is in", () => {
    let state = uncover([player("a", 1000), player("b", 400)], "a", ["b"]);
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 500 },
      { type: "revealWrittenClue", at: 5_000 },
      { type: "startWriting", at: 5_000 },
    );
    // A wager placed after seeing the question is not a wager.
    expect(state.phase).toBe("dailyDoubleWager");

    state = run(
      state,
      { type: "submitWager", playerId: "b", amount: 200 },
      { type: "revealWrittenClue", at: 5_000 },
      { type: "startWriting", at: 5_000 },
    );
    expect(state.phase).toBe("dailyDoubleClue");
    expect(state.finalDueAt).toBe(5_000 + ANSWER_WINDOW_MS);
  });

  /** The full round, which is the thing worth pinning down. */
  function playThrough(correct: Record<string, boolean>): GameState {
    let state = uncover([player("a", 2000), player("b", 1000)], "a", ["b"]);
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 1500 },
      { type: "submitWager", playerId: "b", amount: 400 },
      { type: "revealWrittenClue", at: 0 },
      { type: "startWriting", at: 0 },
      { type: "submitWrittenResponse", playerId: "a", response: "What is A?" },
      // The last response starts the reveal by itself: the clock has nothing
      // left to count and the think music nothing left to think about.
      { type: "submitWrittenResponse", playerId: "b", response: "What is B?" },
    );
    for (const player of revealOrder(state)) {
      state = run(state, {
        type: "judgeWritten",
        correct: correct[player.id] ?? false,
      });
    }
    return state;
  }

  it("pays each player their own wager, not the clue value", () => {
    const state = playThrough({ a: true, b: false });
    expect(scoreOf(state, "a")).toBe(3500);
    expect(scoreOf(state, "b")).toBe(600);
  });

  /**
   * The beat the whole redesign is for: every response ruled on, and only then
   * the correct one. `revealCount` runs one past the field to say so.
   */
  it("stops on a beat with nobody spotlit, for the correct response", () => {
    const state = playThrough({ a: true, b: true });
    expect(state.phase).toBe("dailyDoubleReveal");
    expect(state.revealCount).toBe(2);
    expect(revealOrder(state)[state.revealCount]).toBeUndefined();
  });

  it("will not leave that beat early", () => {
    let state = uncover([player("a", 2000), player("b", 1000)], "a", ["b"]);
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 0 },
      { type: "startWriting", at: 0 },
      { type: "beginWrittenReveal" },
      { type: "judgeWritten", correct: true },
      // One of the two has been ruled on; the round is not over.
      { type: "finishWrittenReveal" },
    );
    expect(state.phase).toBe("dailyDoubleReveal");
  });

  /**
   * One click, not two. The reveal beat has just shown the answer to the room,
   * so stopping at `clueResolved` would put it on a second screen and ask the
   * host to click past it.
   */
  it("goes straight back to the board, marking the clue played", () => {
    let state = playThrough({ a: true, b: true });
    state = run(state, { type: "finishWrittenReveal" });
    expect(state.phase).toBe("board");
    expect(state.playedClueIds).toContain("r0c0q3");
    // Both were right; the picker keeps their own board.
    expect(state.controlPlayerId).toBe("a");
  });

  it("gives the board to somebody else when the picker missed it", () => {
    let state = playThrough({ a: false, b: true });
    state = run(state, { type: "finishWrittenReveal" });
    expect(state.controlPlayerId).toBe("b");
  });

  /**
   * Nobody right leaves a picker who got their own pick wrong holding the
   * board, so the draw `backToBoard` already does for an ordinary clue has to
   * happen here too - it is the same rule and this round is no exception.
   */
  it("costs a picker the board when nobody got it right", () => {
    const state = run(playThrough({ a: false, b: false }), {
      type: "finishWrittenReveal",
      nextPickerId: "b",
    });
    expect(state.phase).toBe("board");
    expect(state.controlPlayerId).toBe("b");
  });

  it("keeps the count-in but not the race", () => {
    const state = uncover(
      [player("a", 2000), player("b", 500), player("c", 900)],
      "a",
      ["b"],
    );
    // Everybody got the same announced moment to decide...
    expect(state.buzzersOpen).toBe(true);
    // ...but there is nothing to arbitrate: buy-ins never queue, so
    // `resolveBuzz` has no winner to pick and never runs.
    expect(state.buzzQueue).toEqual([]);
    expect(reduce(state, { type: "resolveBuzz" })).toBe(state);
  });

  it("writes for the same window any other clue answers in", () => {
    let state = uncover([player("a", 1000)], "a");
    state = run(
      state,
      { type: "closeBuyIn" },
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "revealWrittenClue", at: 9_000 },
      { type: "startWriting", at: 9_000 },
    );
    // Not Final's thirty: thirty seconds of silence mid-round lands wrong.
    expect(state.finalDueAt).toBe(9_000 + ANSWER_WINDOW_MS);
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
      { type: "revealWrittenClue" },
      { type: "startWriting" },
    );
    expect(state.phase).toBe("finalWager");

    state = run(
      state,
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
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
    expect(revealOrder(state).map((p) => p.id)).toEqual(["b", "c", "a"]);
  });

  it("applies each wager as it is judged and ends at the podium", () => {
    let state = atFinalWager([player("a", 3000), player("b", 1000)]);
    state = run(
      state,
      { type: "submitWager", playerId: "a", amount: 2000 },
      { type: "submitWager", playerId: "b", amount: 1000 },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
      { type: "beginWrittenReveal" },
      { type: "judgeWritten", correct: false }, // b, the trailing player, first
    );
    expect(scoreOf(state, "b")).toBe(0);
    expect(state.phase).toBe("finalReveal");

    state = reduce(state, { type: "judgeWritten", correct: true });
    expect(scoreOf(state, "a")).toBe(5000);

    /*
     * Still on the Final screen, with nobody spotlit. That is the beat where
     * the correct response goes up - it no longer sits above the reveal for the
     * whole round, so the game would otherwise end without ever showing it.
     */
    expect(state.phase).toBe("finalReveal");
    expect(state.revealCount).toBe(2);

    state = reduce(state, { type: "finishWrittenReveal" });
    expect(state.phase).toBe("podium");
  });

  it("does not let a non-finalist response through", () => {
    let state = atFinalWager([player("a", 1000), player("b", -50)]);
    state = run(
      state,
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
      {
        type: "submitWrittenResponse",
        playerId: "b",
        response: "what is nope",
      },
    );
    expect(state.writtenResponses["b"]).toBeUndefined();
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
      { type: "judgeWritten", correct: true },
      { type: "backToBoard" },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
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
    let state = run(
      opened(),
      { type: "advanceIntro" },
      { type: "advanceIntro" },
    );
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

describe("keeping the board by winning it", () => {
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
   * A clue the whole room ducked passes the board on too.
   *
   * The board is held by winning, not by not-losing. Leaving it with whoever
   * picked a question nobody could answer let one player sit on it for a whole
   * column, and gave a quiet table no reason to ring in.
   */
  it("passes the board on when nobody rang in at all", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzzWindowExpired" },
      { type: "backToBoard", nextPickerId: "b" },
    );
    expect(state.controlPlayerId).toBe("b");
  });

  /** Somebody else missing it is not the holder's doing, but it is still a
      clue nobody won - so it moves on just the same. */
  it("passes the board on when another player missed it", () => {
    let state = seated([player("a", 0), player("b", 0), player("c", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "b", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "revealAnswer" },
      { type: "backToBoard", nextPickerId: "c" },
    );
    expect(state.controlPlayerId).toBe("c");
  });

  /** And the host simply putting the answer up is not a win either. */
  it("passes the board on when the host reveals without a ruling", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "revealAnswer" },
      { type: "backToBoard", nextPickerId: "b" },
    );
    expect(state.controlPlayerId).toBe("b");
  });

  /** A won clue does not, however many people missed it on the way. */
  it("keeps the board for a winner who came after two misses", () => {
    let state = seated([player("a", 0), player("b", 0), player("c", 0)]);
    state = { ...state, controlPlayerId: "a" };
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "buzz", playerId: "b", offsetMs: 150 },
      { type: "buzz", playerId: "c", offsetMs: 200 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "judge", correct: false },
      { type: "judge", correct: true },
      { type: "backToBoard", nextPickerId: "a" },
    );
    expect(state.controlPlayerId).toBe("c");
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

  it("charges nothing for an accidental press", () => {
    // A finger slips, or somebody jabs it once out of eagerness. Neither is
    // the behaviour this exists to price.
    expect(spam(1, 0)).toBe(0);
  });

  it("charges nothing for a second one either, however fast it follows", () => {
    // A double-tap, a bounce on the glass, a hand held too tightly. Two is the
    // number of accidents one person makes in a two-second count-in.
    expect(spam(EARLY_PRESS_FREE, 10)).toBe(0);
  });

  it("charges nothing for taps spaced further apart than the forgive window", () => {
    expect(spam(4, EARLY_PRESS_FORGIVE_MS)).toBe(0);
  });

  it("charges every tap past the allowance that lands inside the window", () => {
    expect(spam(EARLY_PRESS_FREE + 1, 50)).toBe(EARLY_PRESS_PENALTY_MS);
    expect(spam(EARLY_PRESS_FREE + 3, 50)).toBe(EARLY_PRESS_PENALTY_MS * 3);
  });

  it("caps the handicap however long the spamming goes on", () => {
    // The cap is the promise that you are never removed from the clue: the
    // worst case is a late start inside a window that is still ten seconds long.
    expect(spam(500, 20)).toBe(MAX_EARLY_PENALTY_MS);
    expect(MAX_EARLY_PENALTY_MS).toBeLessThan(BUZZ_WINDOW_MS);
  });

  it("hands a step back for every quiet stretch, so it is a rate and not a tally", () => {
    const presses = EARLY_PRESS_FREE + 3;
    let tally = NO_EARLY_PRESSES;
    for (let i = 0; i < presses; i += 1)
      tally = applyEarlyPress(tally, 1_000 + i * 50);
    expect(tally.penaltyMs).toBe(EARLY_PRESS_PENALTY_MS * 3);

    // Stop pressing, and the next press is free *and* refunds a step.
    tally = applyEarlyPress(
      tally,
      1_000 + (presses - 1) * 50 + EARLY_PRESS_FORGIVE_MS,
    );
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

/**
 * The pick clock.
 *
 * The board sits on a player's phone now, so a night can stop dead because
 * somebody put theirs down. Ten seconds, and running out costs the choice
 * rather than the turn - the room picks for you.
 */
describe("the clock on choosing a square", () => {
  it("starts when a player arrives at a live board", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
      { type: "backToBoard", at: 50_000 },
    );
    expect(state.phase).toBe("board");
    expect(state.pickDueAt).toBe(50_000 + PICK_WINDOW_MS);
  });

  /*
   * The opening pick of a round belongs to the host, and hurrying the host is
   * not what this is for.
   */
  it("does not run when nobody holds the board", () => {
    const state = run(seated([player("a", 0)]), {
      type: "backToBoard",
      at: 50_000,
    });
    expect(state.controlPlayerId).toBeNull();
    expect(state.pickDueAt).toBeNull();
  });

  it("stops the moment a square is chosen", () => {
    let state = seated([player("a", 0)]);
    // Land on the board *from* somewhere else, which is when it is stamped.
    state = { ...state, phase: "clueResolved", controlPlayerId: "a" };
    state = run(state, { type: "backToBoard", at: 50_000 });
    expect(state.pickDueAt).toBe(50_000 + PICK_WINDOW_MS);

    state = run(state, { type: "pickClue", clueId: "r0c0q0", at: 52_000 });
    expect(state.pickDueAt).toBeNull();
  });

  it("rolls the board on to somebody else when it runs out", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, phase: "clueResolved", controlPlayerId: "a" };
    state = run(state, { type: "backToBoard", at: 50_000 });

    state = run(state, { type: "passPick", nextPickerId: "b", at: 60_000 });
    expect(state.controlPlayerId).toBe("b");
    // And they get a full clock of their own, not the remains of somebody else's.
    expect(state.pickDueAt).toBe(60_000 + PICK_WINDOW_MS);
    // Nothing was played on their behalf.
    expect(state.playedClueIds).toEqual([]);
    expect(state.phase).toBe("board");
  });

  it("will not pass the board to whoever already has it", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, phase: "clueResolved", controlPlayerId: "a" };
    state = run(state, { type: "backToBoard", at: 50_000 });
    const before = state;
    // Otherwise a room of one would roll the clock forever.
    expect(
      run(state, { type: "passPick", nextPickerId: "a", at: 60_000 }),
    ).toBe(before);
  });

  /*
   * Re-stamping on every action would hand a dawdling player a fresh ten
   * seconds each time anybody's score changed underneath them.
   */
  it("is not restarted by anything else happening on the board", () => {
    let state = seated([player("a", 0), player("b", 0)]);
    state = { ...state, phase: "clueResolved", controlPlayerId: "a" };
    state = run(state, { type: "backToBoard", at: 50_000 });
    state = run(state, {
      type: "adjustScore",
      playerId: "b",
      delta: 100,
      at: 55_000,
    } as Action);
    expect(state.pickDueAt).toBe(50_000 + PICK_WINDOW_MS);
  });
});

// --- Reading the clue out ---------------------------------------------------

/**
 * A written round now separates "here is the question" from "go", exactly as an
 * ordinary clue separates showing the clue from opening the buzzers - and for
 * the same reason: only the host knows when they have finished the sentence.
 */
describe("the beat where the host reads a written clue out", () => {
  const field = [player("a", 1000), player("b", 800)];

  function atWager(): GameState {
    return run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "pickClue", clueId: "r0c0q0", at: 1_000 },
      { type: "openBuzzersNow", at: 1_000 },
      { type: "buzz", playerId: "b", offsetMs: 10 },
      { type: "closeBuyIn", at: 2_000 },
    );
  }

  function written(): GameState {
    return run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 400 },
      { type: "submitWager", playerId: "b", amount: 300 },
    );
  }

  it("puts the clue up with no writing clock running", () => {
    const state = run(written(), { type: "revealWrittenClue", at: 5_000 });
    expect(state.phase).toBe("dailyDoubleClue");
    expect(state.finalDueAt).toBeNull();
    expect(isReadingWritten(state)).toBe(true);
  });

  /*
   * The last response in starts the reveal, so one phone submitting early would
   * cut the host off in the middle of the question.
   */
  it("refuses a response until the clock has started", () => {
    const reading = run(written(), { type: "revealWrittenClue", at: 5_000 });
    const tried = reduce(reading, {
      type: "submitWrittenResponse",
      playerId: "a",
      response: "too soon",
    });
    expect(tried).toBe(reading);
    expect(tried.writtenResponses).toEqual({});
  });

  it("starts the window when the host says they have finished", () => {
    const state = run(
      written(),
      { type: "revealWrittenClue", at: 5_000 },
      { type: "startWriting", at: 12_000 },
    );
    expect(state.finalDueAt).toBe(12_000 + ANSWER_WINDOW_MS);
    expect(isReadingWritten(state)).toBe(false);
  });

  it("ignores a second press rather than restarting the clock", () => {
    const going = run(
      written(),
      { type: "revealWrittenClue", at: 5_000 },
      { type: "startWriting", at: 12_000 },
    );
    expect(reduce(going, { type: "startWriting", at: 20_000 })).toBe(going);
  });

  it("takes responses once it is running", () => {
    const state = run(
      written(),
      { type: "revealWrittenClue", at: 5_000 },
      { type: "startWriting", at: 12_000 },
      { type: "submitWrittenResponse", playerId: "a", response: "Tesla" },
    );
    expect(state.writtenResponses).toEqual({ a: "Tesla" });
  });

  /** Final gets its full thirty seconds; a Daily Double gets a clue's window. */
  it("gives Final the longer window", () => {
    const state = run(
      { ...seated([player("a", 1000)]), phase: "roundEnd" as const },
      { type: "startFinal", at: 0 },
      { type: "submitWager", playerId: "a", amount: 500 },
      { type: "revealWrittenClue", at: 1_000 },
      { type: "startWriting", at: 4_000 },
    );
    expect(state.finalDueAt).toBe(4_000 + FINAL_THINK_MS);
  });
});

// --- The wager clock --------------------------------------------------------

/**
 * The one phase that used to have no clock at all. A written round cannot begin
 * until every wager is in, so a single player looking at their drink stopped
 * the night - and the only thing that ever unstuck it lived in auto mode.
 */
describe("the clock on placing a wager", () => {
  const field = [player("a", 1000), player("b", 600)];
  const atRoundEnd = (): GameState => ({
    ...seated(field),
    phase: "roundEnd" as const,
  });

  it("starts when Final's wagers are asked for", () => {
    const state = run(atRoundEnd(), { type: "startFinal", at: 7_000 });
    expect(state.wagerDueAt).toBe(7_000 + FINAL_WAGER_MS);
  });

  it("starts when a Daily Double's buy-in closes", () => {
    const state = run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "pickClue", clueId: "r0c0q0", at: 1_000 },
      { type: "openBuzzersNow", at: 1_000 },
      { type: "closeBuyIn", at: 3_000 },
    );
    expect(state.phase).toBe("dailyDoubleWager");
    expect(state.wagerDueAt).toBe(3_000 + DAILY_DOUBLE_WAGER_MS);
  });

  /* Arrival only - a fresh window every time somebody else wagered would mean
     the clock never ran out on the one player everybody is waiting for. */
  it("does not restart when somebody else wagers", () => {
    const state = run(
      atRoundEnd(),
      { type: "startFinal", at: 7_000 },
      { type: "submitWager", playerId: "a", amount: 100, at: 9_000 },
    );
    expect(state.wagerDueAt).toBe(7_000 + FINAL_WAGER_MS);
  });

  it("bets the minimum for whoever ran it out, and nobody else", () => {
    const state = run(
      atRoundEnd(),
      { type: "startFinal", at: 0 },
      { type: "submitWager", playerId: "a", amount: 750 },
      { type: "wagerWindowExpired", at: FINAL_WAGER_MS },
    );
    expect(state.wagers).toEqual({ a: 750, b: 0 });
  });

  it("bets a Daily Double's floor rather than nothing", () => {
    const state = run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "pickClue", clueId: "r0c0q0", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "closeBuyIn", at: 0 },
      { type: "wagerWindowExpired", at: DAILY_DOUBLE_WAGER_MS },
    );
    // The picker was seeded into the field, and $5 is the legal floor.
    expect(Object.values(state.wagers)).toEqual([5]);
  });

  it("is off again the moment the round leaves the wagers", () => {
    const state = run(
      atRoundEnd(),
      { type: "startFinal", at: 0 },
      { type: "submitWager", playerId: "a", amount: 1 },
      { type: "submitWager", playerId: "b", amount: 1 },
      { type: "revealWrittenClue", at: 500 },
    );
    expect(state.wagerDueAt).toBeNull();
  });
});

// --- The queue behind whoever is answering ----------------------------------

/**
 * The winner is decided in the first 150ms and nothing can take the clue off
 * them. Everyone else's press still counts: it joins the line the clue falls to
 * if they miss. Before this, presses after the grace window were discarded, so
 * the queue was almost always one player long - which killed the miss-handoff
 * the queue exists for, and left the board's race strip showing a single name.
 */
describe("ringing in behind somebody who is already answering", () => {
  const field = [player("a", 0), player("b", 0), player("c", 0)];

  const live = () =>
    run(
      seated(field),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 120 },
      { type: "resolveBuzz" },
    );

  it("keeps taking presses after the winner is settled", () => {
    const state = reduce(live(), {
      type: "buzz",
      playerId: "b",
      offsetMs: 900,
    });
    expect(state.buzzQueue.map((entry) => entry.playerId)).toEqual(["a", "b"]);
    // And it must not disturb who is on the hook.
    expect(state.answeringPlayerId).toBe("a");
  });

  it("hands a missed clue to the player who queued up late", () => {
    const state = run(
      live(),
      { type: "buzz", playerId: "b", offsetMs: 900 },
      { type: "judge", correct: false },
    );
    expect(state.answeringPlayerId).toBe("b");
    expect(state.buzzersOpen).toBe(false);
  });

  it("refuses a second press from somebody already in the queue", () => {
    const once = reduce(live(), {
      type: "buzz",
      playerId: "b",
      offsetMs: 900,
    });
    expect(reduce(once, { type: "buzz", playerId: "b", offsetMs: 1_200 })).toBe(
      once,
    );
  });

  it("refuses a press from somebody already locked out", () => {
    const locked = run(
      live(),
      { type: "judge", correct: false },
      { type: "resolveBuzz" },
    );
    expect(locked.lockedOutPlayerIds).toContain("a");
    expect(
      reduce(locked, { type: "buzz", playerId: "a", offsetMs: 2_000 }),
    ).toBe(locked);
  });

  it("stops once the answer is up", () => {
    const done = run(live(), { type: "revealAnswer" });
    expect(reduce(done, { type: "buzz", playerId: "c", offsetMs: 2_000 })).toBe(
      done,
    );
  });
});

/**
 * Every way a player can end up holding the board, and the clock they get.
 *
 * Written out per path deliberately. `armPickClock` stamps the deadline from
 * the action's `at`, so a transition dispatched without one lands the clock in
 * 1970 - already expired - and the board rolls on the instant it arrives. That
 * has happened once already, and it is invisible except as "the pick timer is
 * not fifteen seconds".
 */
describe("fifteen seconds to choose, however the board arrives", () => {
  const field = [player("a", 0), player("b", 0)];

  it("after a correct answer", () => {
    const state = run(
      seated(field),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
      { type: "backToBoard", at: 60_000 },
    );
    expect(state.phase).toBe("board");
    expect(state.pickDueAt).toBe(60_000 + PICK_WINDOW_MS);
  });

  it("after the board is rolled on for running the clock out", () => {
    const rolled = run(
      seated(field),
      { type: "backToBoard", nextPickerId: "a", at: 10_000 },
      { type: "passPick", nextPickerId: "b", at: 25_000 },
    );
    expect(rolled.controlPlayerId).toBe("b");
    expect(rolled.pickDueAt).toBe(25_000 + PICK_WINDOW_MS);
  });

  it("after a Daily Double hands the board back in one step", () => {
    const state = run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "pickClue", clueId: "r0c0q0", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "closeBuyIn", at: 0 },
      { type: "wagerWindowExpired", at: 1_000 },
      { type: "revealWrittenClue", at: 2_000 },
      { type: "startWriting", at: 3_000 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
      { type: "judgeWritten", correct: true },
      { type: "finishWrittenReveal", at: 90_000 },
    );
    expect(state.phase).toBe("board");
    expect(state.pickDueAt).toBe(90_000 + PICK_WINDOW_MS);
  });

  /* The opening pick of a round is the host's, and hurrying a host is not what
     this clock is for. */
  it("but not while nobody holds it", () => {
    const state = seated(field);
    expect(state.controlPlayerId).toBeNull();
    expect(state.pickDueAt).toBeNull();
  });

  it("and it stops the moment a square is chosen", () => {
    const state = run(
      seated(field),
      { type: "backToBoard", nextPickerId: "a", at: 10_000 },
      { type: "pickClue", clueId: "r0c0q0", at: 12_000 },
    );
    expect(state.pickDueAt).toBeNull();
  });
});

/**
 * Deadlines set by an action the reducer dispatched to *itself*.
 *
 * Every clock here is stamped from the action's `at`, so an inner action
 * without one lands its deadline at `0 + window` - 1970, already expired. The
 * server then arms a timer for `max(0, deadline - now)` and fires it at once,
 * and every surface draws a clock that has already run out.
 */
describe("clocks set by the reducer calling itself", () => {
  const field = [player("a", 0), player("b", 0)];

  /*
   * The horn beats the 150ms grace window, so any buzz in the last 150ms of the
   * ten seconds resolves through `buzzWindowExpired` rather than `resolveBuzz`.
   * That is the most dramatic buzz in the game and it was handing the winner a
   * dead answer clock.
   */
  it("gives a player caught by the horn a full answer window", () => {
    const state = run(
      seated(field),
      { type: "pickClue", clueId: "r0c0q0", at: 100_000 },
      { type: "openBuzzers", at: 100_000 },
      { type: "openBuzzersNow", at: 102_000 },
      { type: "buzz", playerId: "a", offsetMs: 9_950, at: 111_950 },
      { type: "buzzWindowExpired", at: 112_000 },
    );
    expect(state.answeringPlayerId).toBe("a");
    expect(state.answerDueAt).toBe(112_000 + ANSWER_WINDOW_MS);
  });

  /* The last written response starts the reveal from inside the reducer. */
  it("leaves no writing clock behind when the last response starts the reveal", () => {
    const state = run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "pickClue", clueId: "r0c0q0", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "b", offsetMs: 5 },
      { type: "closeBuyIn", at: 0 },
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 1_000 },
      { type: "startWriting", at: 2_000 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
      { type: "submitWrittenResponse", playerId: "b", response: "y" },
    );
    expect(state.phase).toBe("dailyDoubleReveal");
    expect(state.finalDueAt).toBeNull();
  });
});

/**
 * The race is settled the moment somebody is on the hook.
 *
 * Presses that land after that still join the queue - the clue falls to it if
 * the player answering misses - but they join the *back*. Sorting them by press
 * time would put a late arrival at the head, which is what `buzzRace` reads to
 * decide who won: the board would draw somebody as the winner while a different
 * player was visibly answering. A phone can also claim any offset it likes, so
 * a sorted insert after the fact is worth cheating for.
 */
describe("a late press does not jump a settled race", () => {
  const field = [player("a", 0), player("b", 0), player("c", 0)];

  const settled = () =>
    run(
      seated(field),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "b", offsetMs: 120 },
      { type: "resolveBuzz" },
    );

  it("keeps the winner at the head however small the late offset is", () => {
    const state = reduce(settled(), {
      type: "buzz",
      playerId: "a",
      offsetMs: 1,
    });
    expect(state.buzzQueue.map((entry) => entry.playerId)).toEqual(["b", "a"]);
    expect(state.answeringPlayerId).toBe("b");
  });

  it("hands a missed clue on in the order the presses arrived", () => {
    const state = run(
      settled(),
      { type: "buzz", playerId: "c", offsetMs: 900 },
      { type: "buzz", playerId: "a", offsetMs: 1 },
      { type: "judge", correct: false },
    );
    expect(state.answeringPlayerId).toBe("c");
  });

  /* Inside the grace window it must still rank by press time - that is the
     whole reason a winner is not picked on the first packet. */
  it("still ranks by press time before a winner exists", () => {
    const state = run(
      seated(field),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "b", offsetMs: 120 },
      { type: "buzz", playerId: "a", offsetMs: 40 },
    );
    expect(state.buzzQueue.map((entry) => entry.playerId)).toEqual(["a", "b"]);
  });
});

/**
 * A finished Daily Double takes its written round with it.
 *
 * `backToBoard` clears the clue but knows nothing about the round hung off it,
 * so the field, wagers, responses and rulings used to sit in state for the rest
 * of the board - reported to the cockpit on every ordinary clue after it, and
 * read by `fieldPlayers` as "a round is already in progress".
 */
describe("leaving a Daily Double", () => {
  it("clears the written round on the way out", () => {
    const field = [player("a", 500), player("b", 500)];
    const state = run(
      seated(field, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "backToBoard", nextPickerId: "a", at: 0 },
      { type: "pickClue", clueId: "r0c0q0", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "b", offsetMs: 20 },
      { type: "closeBuyIn", at: 0 },
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 1_000 },
      { type: "startWriting", at: 2_000 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
      { type: "submitWrittenResponse", playerId: "b", response: "y" },
      { type: "judgeWritten", correct: true },
      { type: "judgeWritten", correct: false },
      { type: "finishWrittenReveal", at: 5_000 },
    );

    expect(state.phase).toBe("board");
    expect(state.writtenField).toEqual([]);
    expect(state.writtenResponses).toEqual({});
    expect(state.writtenRulings).toEqual({});
    expect(state.wagers).toEqual({});
    expect(state.revealCount).toBe(0);
    // The scoring still happened - this is about what is left behind, not what
    // the round did.
    expect(scoreOf(state, "a")).toBe(600);
    expect(scoreOf(state, "b")).toBe(400);
  });
});

/**
 * Taking a player out of the game.
 *
 * Removal is deliberate - a phone that merely drops off keeps its seat - so
 * this is the host removing somebody, or test mode being switched off with bots
 * mid-clue. Either way the room has to be left in a state it can be played out
 * of, and the leaver can be holding the board, on the hook, in the buzz queue,
 * in a written round's frozen field, or halfway through that round's reveal.
 */
describe("removing a player", () => {
  const three = [player("a", 400), player("b", 600), player("c", 800)];

  const live = () =>
    run(
      seated(three),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "buzz", playerId: "b", offsetMs: 200 },
      { type: "resolveBuzz", at: 1_000 },
    );

  it("hands the clue to the next in the queue when the answerer leaves", () => {
    const state = reduce(live(), {
      type: "removePlayer",
      playerId: "a",
      at: 9_000,
    });
    expect(state.answeringPlayerId).toBe("b");
    expect(state.answerDueAt).toBe(9_000 + ANSWER_WINDOW_MS);
    expect(state.phase).toBe("clue");
  });

  /* Nobody left to hand it to: the clue ends rather than leaving a phantom
     clock running with nobody on it, which used to deadlock auto mode. */
  it("ends the clue when the answerer leaves and the queue is empty", () => {
    const state = run(
      seated(three),
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz", at: 1_000 },
      { type: "removePlayer", playerId: "a", at: 9_000 },
    );
    expect(state.phase).toBe("clueResolved");
    expect(state.answeringPlayerId).toBeNull();
    expect(state.answerDueAt).toBeNull();
    expect(state.answerRevealed).toBe(true);
  });

  it("stops the pick clock when the player holding the board leaves", () => {
    const board = run(seated(three), {
      type: "passPick",
      nextPickerId: "a",
      at: 5_000,
    });
    expect(board.pickDueAt).toBe(5_000 + PICK_WINDOW_MS);

    const state = reduce(board, { type: "removePlayer", playerId: "a" });
    expect(state.controlPlayerId).toBeNull();
    expect(state.pickDueAt).toBeNull();
  });

  it("takes them out of the queue and the lockout list", () => {
    const state = run(
      live(),
      { type: "judge", correct: false, at: 2_000 },
      { type: "removePlayer", playerId: "a" },
    );
    expect(state.buzzQueue.map((entry) => entry.playerId)).not.toContain("a");
    expect(state.lockedOutPlayerIds).not.toContain("a");
  });

  // --- Written rounds -------------------------------------------------------

  function atFinalReveal(): GameState {
    return run(
      { ...seated(three), phase: "roundEnd" as const },
      { type: "startFinal", at: 0 },
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "submitWager", playerId: "c", amount: 100 },
      { type: "revealWrittenClue", at: 1_000 },
      { type: "startWriting", at: 2_000 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
      { type: "submitWrittenResponse", playerId: "b", response: "y" },
      { type: "submitWrittenResponse", playerId: "c", response: "z" },
    );
  }

  /*
   * The spotlight is `revealOrder[revealCount]`, and `revealOrder` is derived
   * from the field - so removing somebody *behind* the cursor shifted the list
   * under it and the next player was silently never shown, never ruled on and
   * never scored.
   */
  it("keeps the reveal pointing at the same player", () => {
    const reveal = reduce(atFinalReveal(), {
      type: "judgeWritten",
      correct: true,
    });
    const spotlit = revealOrder(reveal)[reveal.revealCount]?.id;
    expect(spotlit).toBe("b");

    const state = reduce(reveal, { type: "removePlayer", playerId: "a" });
    expect(revealOrder(state)[state.revealCount]?.id).toBe("b");
  });

  it("does not move the cursor when somebody ahead of it leaves", () => {
    const reveal = reduce(atFinalReveal(), {
      type: "judgeWritten",
      correct: true,
    });
    const state = reduce(reveal, { type: "removePlayer", playerId: "c" });
    expect(revealOrder(state)[state.revealCount]?.id).toBe("b");
  });

  it("forgets their wager, response and ruling", () => {
    const state = reduce(atFinalReveal(), {
      type: "removePlayer",
      playerId: "b",
    });
    expect(state.writtenField).not.toContain("b");
    expect(state.wagers.b).toBeUndefined();
    expect(state.writtenResponses.b).toBeUndefined();
    expect(state.writtenRulings.b).toBeUndefined();
  });

  /*
   * An empty field must not fall through to "everybody in the black".
   *
   * That fallback exists for the beat *before* a round is frozen. Reading it as
   * "no field means no round" enrolled the whole room in a Daily Double they
   * had never been offered - the wager clock then bet the minimum for each of
   * them and the reveal scored them all.
   */
  it("ends a Daily Double whose whole field has left", () => {
    const state = run(
      seated(three, buildGame({ dailyDoubleAt: "c0q0" })),
      { type: "backToBoard", nextPickerId: "a", at: 0 },
      { type: "pickClue", clueId: "r0c0q0", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "closeBuyIn", at: 0 },
      { type: "removePlayer", playerId: "a", at: 1_000 },
    );
    expect(state.phase).toBe("clueResolved");
    expect(state.writtenField).toEqual([]);
    // Nobody else is dragged into it.
    expect(state.wagers).toEqual({});
    expect(scoreOf(state, "b")).toBe(600);
    expect(scoreOf(state, "c")).toBe(800);
  });

  it("ends Final when the whole field has left", () => {
    let state = atFinalReveal();
    for (const id of ["a", "b", "c"])
      state = reduce(state, { type: "removePlayer", playerId: id });
    expect(state.phase).toBe("podium");
  });

  it("is a no-op for somebody who was never in the room", () => {
    const before = live();
    expect(reduce(before, { type: "removePlayer", playerId: "nobody" })).toBe(
      before,
    );
  });
});

/**
 * Both sides of the handicap have to reach the same number.
 *
 * The phone runs `applyEarlyPress` on its own presses so it can show the
 * handicap the instant it is earned, and the room runs it to decide when that
 * phone's buzzer actually arms. They only agree if they are fed the same
 * instants - and they were not: the phone folded press times while the server
 * folded arrival times. The rule turns on a 750ms boundary, so a packet 50ms
 * slower than the one before it was enough to put them a whole step apart, and
 * a step is 250ms. The phone then showed a live gold button while the server
 * silently discarded the press that followed.
 */
describe("the handicap is the same on both sides of the wire", () => {
  const fold = (times: readonly number[]) =>
    times.reduce(applyEarlyPress, NO_EARLY_PRESSES).penaltyMs;

  it("agrees when every packet takes the same time", () => {
    const pressed = [0, 200, 400, 600, 800];
    const latency = 40;
    expect(fold(pressed.map((at) => at + latency))).toBe(fold(pressed));
  });

  /*
   * The shape that actually diverged: one packet slower than its neighbours,
   * shrinking a gap from just over the forgive window to just under it.
   *
   * Timed by press the player is forgiven and owes nothing; timed by arrival
   * they are charged twice. Two full steps apart, from 20ms of jitter.
   */
  it("would have diverged on a single slow packet", () => {
    const pressed = [0, 100, 200, EARLY_PRESS_FORGIVE_MS + 210];
    const arrived = [0, 100, 220, EARLY_PRESS_FORGIVE_MS + 210];

    expect(fold(pressed)).toBe(0);
    expect(fold(arrived)).toBe(EARLY_PRESS_PENALTY_MS * 2);
    // Which is exactly why both sides fold `pressedAt` now, and why the message
    // that carries an early press carries a timestamp at all.
    expect(fold(arrived)).not.toBe(fold(pressed));
  });

  it("is decided by the spacing of presses and nothing else", () => {
    // The same gaps at a different absolute time cost the same.
    const gaps = [0, 40, 80, 120, 160, 200];
    expect(fold(gaps)).toBe(fold(gaps.map((at) => at + 1_000_000)));
  });
});
