/**
 * Auto mode's pacing.
 *
 * `nextAutoStep` is pure, so the whole shape of a self-running game night is
 * testable here without a single timer: what the room does next, and how long
 * it waits before doing it.
 *
 * The tests worth having are mostly about the *null* cases. Auto mode is only
 * correct if it knows when to stop and wait for a person - a room that clicks
 * past the host's ruling would be worse than no auto mode at all.
 */

import { describe, expect, it } from "vitest";

import {
  AUTO_BEAT_MS,
  AUTO_MISSED_MS,
  AUTO_QUICK_MS,
  nextAutoStep,
  readingTimeMs,
} from "./auto.js";
import { parseGame } from "../src/shared/schema.js";
import {
  initialState,
  reduce,
  type Action,
  type GameState,
  type Player,
} from "../src/shared/rules.js";
import demoGame from "../games/demo.json" with { type: "json" };

const game = (() => {
  const result = parseGame(demoGame);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.game;
})();

function player(id: string, score = 1000): Player {
  return {
    id,
    name: id.toUpperCase(),
    score,
    connected: true,
    kind: "phone",
    colorIndex: 0,
  };
}

const run = (state: GameState, ...actions: Action[]): GameState =>
  actions.reduce(reduce, state);

/** A room on a live board, with two players seated. */
function onBoard(): GameState {
  let state = reduce(initialState("TEST"), { type: "loadGame", game });
  for (const id of ["a", "b"])
    state = reduce(state, { type: "addPlayer", player: player(id) });
  return run(
    state,
    { type: "startGame", firstPickerId: "a" },
    { type: "advanceIntro" },
    { type: "skipReveal" },
  );
}

describe("reading time", () => {
  it("scales with the length of the clue", () => {
    const short = readingTimeMs("Ovo je glavni grad Francuske.");
    const long = readingTimeMs(
      "Ovaj hrvatski knjizevnik napisao je roman Povratak Filipa Latinovicza, objavljen tisucu devetsto trideset druge godine.",
    );
    expect(long).toBeGreaterThan(short);
  });

  /*
   * Floored and capped at both ends. A fixed delay is wrong twice over - it
   * opens the buzzers over a long clue still being read, and leaves the room
   * waiting on a five-word one - but an unbounded one is worse.
   */
  it("never drops below three seconds, however short the clue", () => {
    expect(readingTimeMs("Pariz?")).toBeGreaterThanOrEqual(3_000);
    expect(readingTimeMs("")).toBeGreaterThanOrEqual(3_000);
  });

  it("never stalls the board on a pathological clue", () => {
    expect(readingTimeMs("rijec ".repeat(400))).toBeLessThanOrEqual(12_000);
  });
});

describe("what auto mode does next", () => {
  it("waits for the host on a live board - that is their one job", () => {
    expect(nextAutoStep(onBoard())).toBeNull();
  });

  it("reads a fresh clue, then calls for buzzers", () => {
    const state = run(onBoard(), { type: "pickClue", clueId: "r0c0q0" });
    const step = nextAutoStep(state);
    expect(step?.action.type).toBe("openBuzzers");
    expect(step?.delayMs).toBeGreaterThanOrEqual(3_000);
  });

  it("keeps its hands off a count-in or an open buzz window", () => {
    let state = run(onBoard(), { type: "pickClue", clueId: "r0c0q0" });
    state = reduce(state, { type: "openBuzzers", at: 0 });
    // Those already run on the room's own timers; a second clock would race it.
    expect(nextAutoStep(state)).toBeNull();
    state = reduce(state, { type: "openBuzzersNow", at: 0 });
    expect(nextAutoStep(state)).toBeNull();
  });

  /** The one thing no server can do: hear whether a spoken answer was right. */
  it("stops dead when somebody is on the hook", () => {
    const state = run(
      onBoard(),
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
    );
    expect(state.answeringPlayerId).toBe("a");
    expect(nextAutoStep(state)).toBeNull();
  });

  it("returns to the board after a ruling", () => {
    const state = run(
      onBoard(),
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
    );
    const step = nextAutoStep(state);
    expect(step?.action.type).toBe("backToBoard");
    expect(step?.delayMs).toBe(AUTO_BEAT_MS);
  });

  /** An answer nobody got is the one the room actually wants to read. */
  it("leaves an unanswered clue up for longer", () => {
    const state = run(
      onBoard(),
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzzWindowExpired" },
    );
    expect(nextAutoStep(state)?.delayMs).toBe(AUTO_MISSED_MS);
  });

  it("leaves a clue everybody got wrong up for just as long", () => {
    const state = run(
      onBoard(),
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "b", offsetMs: 200 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
    );
    expect(state.phase).toBe("clueResolved");
    expect(nextAutoStep(state)?.delayMs).toBe(AUTO_MISSED_MS);
  });

  it("walks the opening on its own", () => {
    let state = reduce(initialState("TEST"), { type: "loadGame", game });
    state = reduce(state, { type: "addPlayer", player: player("a") });
    state = reduce(state, { type: "startGame", firstPickerId: "a" });
    expect(nextAutoStep(state)).toEqual({
      action: { type: "advanceIntro" },
      delayMs: AUTO_BEAT_MS,
    });

    state = reduce(state, { type: "advanceIntro" });
    expect(state.phase).toBe("categoryReveal");
    expect(nextAutoStep(state)?.action.type).toBe("advanceIntro");
  });

  it("moves between rounds and into Final by itself", () => {
    const board = onBoard();
    const roundEnd: GameState = { ...board, phase: "roundEnd" };
    expect(nextAutoStep(roundEnd)?.action.type).toBe("nextRound");

    const lastRound: GameState = { ...roundEnd, roundIndex: 1 };
    expect(nextAutoStep(lastRound)?.action.type).toBe("startFinal");
  });

  it("never touches the podium - the night ends when somebody says so", () => {
    expect(nextAutoStep({ ...onBoard(), phase: "podium" })).toBeNull();
  });
});

describe("auto mode through a written round", () => {
  /**
   * A Daily Double with both players in. The second buy-in completes the field,
   * which closes the window by itself - there is nobody left to wait for.
   */
  function atWager(): GameState {
    return run(
      onBoard(),
      { type: "pickClue", clueId: "r0c2q4", at: 0 },
      { type: "openBuzzersNow", at: 0 },
      { type: "buzz", playerId: "b", offsetMs: 100 },
    );
  }

  it("waits while a wager is outstanding", () => {
    const state = reduce(atWager(), {
      type: "submitWager",
      playerId: "a",
      amount: 100,
    });
    // `room.ts` forces the straggler rather than stalling forever, but the
    // pacing itself must not skip ahead of somebody still deciding.
    expect(nextAutoStep(state)).toBeNull();
  });

  it("shows the clue once every wager is in", () => {
    const state = run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
    );
    expect(nextAutoStep(state)).toEqual({
      action: { type: "revealWrittenClue" },
      delayMs: AUTO_QUICK_MS,
    });
  });

  it("lets the writing clock run while anybody is still writing", () => {
    const state = run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 0 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
    );
    expect(nextAutoStep(state)).toBeNull();
  });

  /*
   * Not auto mode's doing, and deliberately so: the reducer starts the reveal
   * the moment the last response lands, in both modes. There is nothing left
   * for a clock to wait for.
   */
  it("is already revealing once everybody has locked in", () => {
    const state = run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 0 },
      { type: "submitWrittenResponse", playerId: "a", response: "x" },
      { type: "submitWrittenResponse", playerId: "b", response: "y" },
    );
    expect(state.phase).toBe("dailyDoubleReveal");
    // And it stops on the first card for the host to rule on.
    expect(nextAutoStep(state)).toBeNull();
  });

  it("stops on every card for the host to rule on it", () => {
    const state = run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 0 },
      { type: "beginWrittenReveal" },
    );
    expect(nextAutoStep(state)).toBeNull();
  });

  /*
   * The beat the round is built for. Auto mode must not rush past the correct
   * response, because the room has just watched people be right or wrong
   * without being told what the answer was.
   */
  it("holds the correct response, then goes back to the board", () => {
    const state = run(
      atWager(),
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue", at: 0 },
      { type: "beginWrittenReveal" },
      { type: "judgeWritten", correct: true },
      { type: "judgeWritten", correct: false },
    );
    expect(nextAutoStep(state)).toEqual({
      action: { type: "finishWrittenReveal" },
      delayMs: AUTO_MISSED_MS,
    });
  });
});
