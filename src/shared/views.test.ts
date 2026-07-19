/**
 * Tests for the per-surface redaction boundary.
 *
 * `server/room.test.ts` drives this end-to-end over real sockets. This suite is
 * the fast complement, aimed at the branches inside `project()` rather than the
 * happy path - because every one of those branches is the difference between
 * "the answer is on the big screen" and "the answer is in a player's hand".
 */

import { describe, expect, it } from "vitest";

import { parseGame, type Game } from "./schema.js";
import {
  initialState,
  reduce,
  type Action,
  type GameState,
  type Player,
} from "./rules.js";
import { project, type ClientView, type ProjectionExtras } from "./views.js";

// --- Fixtures ---------------------------------------------------------------

const JOIN_URL = "http://10.0.0.5:3000/buzz";

function buildGame(overrides: { dailyDoubleAt?: string } = {}): Game {
  const category = (name: string, categoryIndex: number) => ({
    name,
    clues: [0, 1, 2, 3, 4].map((row) => ({
      clue: `${name} clue ${row}`,
      answer: `${name} answer ${row}`,
      // One clue carries media, so the "media rides along with the text" branch
      // has something to withhold.
      ...(categoryIndex === 0 && row === 0
        ? { image: "https://example.test/clue.png", audio: "clue.mp3" }
        : {}),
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
      image: "https://example.test/final.png",
      audio: "final.mp3",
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

/** A state parked on a live board with the given players. */
function seated(players: Player[], game = buildGame()): GameState {
  let state = reduce(initialState("TEST"), { type: "loadGame", game });
  for (const p of players)
    state = reduce(state, { type: "addPlayer", player: p });
  state = reduce(state, { type: "startGame" });
  state = reduce(state, { type: "advanceIntro" });
  state = reduce(state, { type: "skipReveal" });
  return state;
}

function run(state: GameState, ...actions: Action[]): GameState {
  return actions.reduce(reduce, state);
}

const OPEN_BUZZERS: Action[] = [
  { type: "openBuzzers" },
  { type: "openBuzzersNow" },
];

/** Everything the server knows that no phone may ever learn. */
function answerKey(game: Game): string[] {
  return [
    ...game.rounds.flatMap((round) =>
      round.categories.flatMap((category) =>
        category.clues.map((clue) => clue.answer),
      ),
    ),
    game.final.answer,
  ];
}

const hostView = (state: GameState, extras: ProjectionExtras = {}) =>
  project(state, "host", null, JOIN_URL, extras);
const boardView = (state: GameState, extras: ProjectionExtras = {}) =>
  project(state, "board", null, JOIN_URL, extras);
const buzzView = (
  state: GameState,
  playerId: string | null,
  extras: ProjectionExtras = {},
) => project(state, "buzz", playerId, JOIN_URL, extras);

/** A state sitting on a normal clue, buzzers open, nobody rung in yet. */
function atClue(players: Player[] = [player("a", 0), player("b", 0)]) {
  return run(
    seated(players),
    { type: "pickClue", clueId: "r0c0q0" },
    ...OPEN_BUZZERS,
  );
}

/** A state waiting on the Daily Double wager, clue chosen but not shown. */
/** Uncovered, bought in, buy-in closed: the field owes its wagers. */
function atDailyDoubleWager() {
  const game = buildGame({ dailyDoubleAt: "c0q3" });
  const state = seated([player("a", 1000)], game);
  return run(
    { ...state, controlPlayerId: "a" },
    { type: "pickClue", clueId: "r0c0q3", at: 1_000 },
    { type: "closeBuyIn" },
  );
}

function atFinalWager(
  players: Player[] = [player("a", 3000), player("b", 1000)],
): GameState {
  const state = seated(players);
  return reduce({ ...state, phase: "roundEnd" }, { type: "startFinal" });
}

function atFinalClue(): GameState {
  return run(
    atFinalWager(),
    { type: "submitWager", playerId: "a", amount: 2000 },
    { type: "submitWager", playerId: "b", amount: 500 },
    { type: "revealWrittenClue" },
    { type: "startWriting" },
  );
}

// --- The board grid ---------------------------------------------------------

describe("board projection", () => {
  const state = seated([player("a", 0)]);
  const firstTile = (view: ReturnType<typeof hostView>) =>
    view.board?.categories[0]?.tiles[0];

  it("gives the host the Daily Double map and every clue and answer", () => {
    // The host's minimap warns where the Daily Doubles are hiding, and the host
    // needs to be able to read a clue before committing the room to it.
    const tile = firstTile(hostView(state));
    expect(tile?.dailyDouble).toBe(false);
    expect(tile?.clue).toBe("A0 clue 0");
    expect(tile?.answer).toBe("A0 answer 0");
  });

  it("gives the board tiles nothing but id, value and played", () => {
    // The big screen renders dollar values, not content. Anything more would
    // sit in the DOM of a screen the whole room can walk up to.
    const tile = firstTile(boardView(state));
    expect(tile).toEqual({ id: "r0c0q0", value: 200, played: false });
    expect(tile).not.toHaveProperty("dailyDouble");
    expect(tile).not.toHaveProperty("clue");
    expect(tile).not.toHaveProperty("answer");
  });

  it("gives a phone tiles nothing but id, value and played", () => {
    const tile = firstTile(buzzView(state, "a"));
    expect(tile).toEqual({ id: "r0c0q0", value: 200, played: false });
    expect(tile).not.toHaveProperty("dailyDouble");
    expect(tile).not.toHaveProperty("clue");
    expect(tile).not.toHaveProperty("answer");
  });

  it("marks played tiles for every surface", () => {
    const played = run(
      state,
      { type: "pickClue", clueId: "r0c0q0" },
      ...OPEN_BUZZERS,
      { type: "buzzWindowExpired" },
      { type: "backToBoard" },
    );
    expect(firstTile(boardView(played))?.played).toBe(true);
    expect(firstTile(hostView(played))?.played).toBe(true);
  });

  it("is null before a game is loaded", () => {
    const lobby = initialState("TEST");
    expect(boardView(lobby).board).toBeNull();
    expect(hostView(lobby).board).toBeNull();
  });
});

// --- The live clue ----------------------------------------------------------

describe("clue projection", () => {
  it("gives the host the text and the answer straight away", () => {
    const view = hostView(atClue());
    expect(view.clue?.text).toBe("A0 clue 0");
    expect(view.clue?.answer).toBe("A0 answer 0");
  });

  it("gives the board the text but withholds the answer until it is revealed", () => {
    // The answer goes up on the big screen only when the host says so - showing
    // it early would hand the clue to whoever is looking at the screen.
    const state = atClue();
    const before = boardView(state);
    expect(before.clue?.text).toBe("A0 clue 0");
    expect(before.clue).not.toHaveProperty("answer");

    const after = boardView(reduce(state, { type: "revealAnswer" }));
    expect(after.clue?.answer).toBe("A0 answer 0");
  });

  it("never gives a phone the clue text, in any clue phase", () => {
    // A phone that knows the clue early is a phone that cheats: the clue lives
    // on the big screen, and the phone is only a button.
    const state = atClue();
    for (const s of [state, reduce(state, { type: "revealAnswer" })]) {
      const view = buzzView(s, "a");
      expect(view.clue?.text).toBe("");
      expect(view.clue).not.toHaveProperty("answer");
    }
  });

  it("withholds the clue text from the board while a wager is owed", () => {
    // The wagering player is sitting in the room looking at the board. Betting
    // on a clue you can already read is not a wager.
    const view = boardView(atDailyDoubleWager());
    expect(view.phase).toBe("dailyDoubleWager");
    expect(view.clue?.dailyDouble).toBe(true);
    expect(view.clue?.text).toBe("");
    expect(view.clue).not.toHaveProperty("answer");
  });

  it("still gives the host the clue while a wager is owed", () => {
    const view = hostView(atDailyDoubleWager());
    expect(view.clue?.text).toBe("A0 clue 3");
    expect(view.clue?.answer).toBe("A0 answer 3");
  });

  it("releases the clue to the board once every wager is in", () => {
    const state = run(
      atDailyDoubleWager(),
      { type: "submitWager", playerId: "a", amount: 500 },
      { type: "revealWrittenClue", at: 0 },
      { type: "startWriting", at: 0 },
    );
    expect(boardView(state).clue?.text).toBe("A0 clue 3");
    // And the written view is what the board actually draws it from.
    expect(boardView(state).written?.text).toBe("A0 clue 3");
    expect(boardView(state).written?.kind).toBe("dailyDouble");
  });

  it("withholds media wherever it withholds the text", () => {
    // An image or an audio cue is the clue. Sending the asset URL to a phone
    // leaks the clue just as surely as sending the sentence.
    const state = atClue();
    const board = boardView(state);
    expect(board.clue?.image).toBe("https://example.test/clue.png");
    expect(board.clue?.audio).toBe("clue.mp3");

    const buzz = buzzView(state, "a");
    expect(buzz.clue).not.toHaveProperty("image");
    expect(buzz.clue).not.toHaveProperty("audio");
  });

  it("carries the grid position and value to every surface", () => {
    const state = atClue();
    for (const view of [
      hostView(state),
      boardView(state),
      buzzView(state, "a"),
    ]) {
      expect(view.clue?.id).toBe("r0c0q0");
      expect(view.clue?.category).toBe("A0");
      expect(view.clue?.value).toBe(200);
      expect(view.clue?.categoryIndex).toBe(0);
      expect(view.clue?.rowIndex).toBe(0);
    }
  });

  it("is null when no clue is up", () => {
    const state = seated([player("a", 0)]);
    expect(hostView(state).clue).toBeNull();
    expect(boardView(state).clue).toBeNull();
  });
});

// --- Final Jeopardy! --------------------------------------------------------

describe("Final Jeopardy! projection", () => {
  it("is null outside the final phases", () => {
    const state = seated([player("a", 0)]);
    expect(hostView(state).written).toBeNull();
    expect(boardView(state).written).toBeNull();
    expect(buzzView(state, "a").written).toBeNull();
  });

  it("withholds the clue from everyone but the host while wagers are open", () => {
    // Wagering is the whole game here. Anyone who can read the clue first is
    // betting on a coin they have already flipped.
    const state = atFinalWager();
    expect(state.phase).toBe("finalWager");

    for (const view of [boardView(state), buzzView(state, "a")]) {
      expect(view.written?.category).toBe("FINALE");
      expect(view.written).not.toHaveProperty("text");
      expect(view.written).not.toHaveProperty("answer");
      expect(view.written).not.toHaveProperty("image");
      expect(view.written).not.toHaveProperty("audio");
    }

    const host = hostView(state);
    expect(host.written?.text).toBe("The final clue");
    expect(host.written?.answer).toBe("The final answer");
  });

  it("sends the clue to phones once it is on screen", () => {
    // Final is the one time the clue belongs on a phone: players type their
    // response there, and 30 seconds of looking up and down is 30 seconds lost.
    const state = atFinalClue();
    for (const view of [boardView(state), buzzView(state, "a")]) {
      expect(view.written?.text).toBe("The final clue");
      expect(view.written?.image).toBe("https://example.test/final.png");
      expect(view.written?.audio).toBe("final.mp3");
    }
  });

  /*
   * The correct response goes up when the reveal starts and stays up, so the
   * room can judge each card as it turns. Never before that: not while the
   * field is still writing, and not while a wager is owed.
   */
  it("keeps the final answer from the board until the reveal begins", () => {
    const clue = atFinalClue();
    expect(boardView(clue).written).not.toHaveProperty("answer");
    expect(boardView(clue).written?.answerShown).toBe(false);
    // The host has it throughout - they are the one ruling on it.
    expect(hostView(clue).written?.answer).toBe("The final answer");

    let state = reduce(clue, { type: "beginWrittenReveal" });
    expect(boardView(state).written?.answer).toBe("The final answer");
    expect(boardView(state).written?.answerShown).toBe(true);

    // And it stays up for every card, rather than arriving after the reaction.
    state = reduce(state, { type: "judgeWritten", correct: true });
    expect(boardView(state).written?.answer).toBe("The final answer");
  });

  it("never sends the final answer to a phone, even at the podium", () => {
    let state = reduce(atFinalClue(), { type: "beginWrittenReveal" });
    expect(buzzView(state, "a").written).not.toHaveProperty("answer");

    state = run(
      state,
      { type: "judgeWritten", correct: true },
      { type: "judgeWritten", correct: true },
      { type: "finishWrittenReveal" },
    );
    expect(state.phase).toBe("podium");
    expect(buzzView(state, "a").written).not.toHaveProperty("answer");
  });

  it("reports the reveal order and who is in the spotlight", () => {
    const state = reduce(atFinalClue(), { type: "beginWrittenReveal" });
    // Lowest score first, so the reveal builds rather than deflates.
    expect(boardView(state).written?.revealOrder).toEqual(["b", "a"]);
    expect(boardView(state).written?.spotlightPlayerId).toBe("b");
    expect(boardView(state).written?.revealCount).toBe(0);

    const next = reduce(state, { type: "judgeWritten", correct: false });
    expect(boardView(next).written?.spotlightPlayerId).toBe("a");
    expect(boardView(next).written?.revealCount).toBe(1);
  });

  it("has no spotlight outside the reveal", () => {
    expect(boardView(atFinalClue()).written?.spotlightPlayerId).toBeNull();
  });
});

// --- The answer key must never reach a phone --------------------------------

describe("the answer key", () => {
  /** One representative state per phase, so no phase escapes the sweep. */
  function everyPhase(): { phase: string; state: GameState }[] {
    const game = buildGame();
    const roster = [player("a", 3000), player("b", 1000)];

    let lobby = reduce(initialState("TEST"), { type: "loadGame", game });
    for (const p of roster)
      lobby = reduce(lobby, { type: "addPlayer", player: p });

    const intro = reduce(lobby, { type: "startGame" });
    const categoryReveal = reduce(intro, { type: "advanceIntro" });
    const board = reduce(categoryReveal, { type: "skipReveal" });
    const clue = run(board, { type: "pickClue", clueId: "r0c0q0" });
    const clueResolved = run(clue, { type: "revealAnswer" });
    const finalWager = atFinalWager(roster);
    const finalClue = run(
      finalWager,
      { type: "submitWager", playerId: "a", amount: 100 },
      { type: "submitWager", playerId: "b", amount: 100 },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
    );
    const finalReveal = reduce(finalClue, { type: "beginWrittenReveal" });
    const podium = run(
      finalReveal,
      { type: "judgeWritten", correct: true },
      { type: "judgeWritten", correct: true },
    );

    return [
      { phase: "lobby", state: lobby },
      { phase: "intro", state: intro },
      { phase: "categoryReveal", state: categoryReveal },
      { phase: "board", state: board },
      { phase: "clue", state: clue },
      { phase: "dailyDoubleWager", state: atDailyDoubleWager() },
      { phase: "clueResolved", state: clueResolved },
      { phase: "roundEnd", state: { ...board, phase: "roundEnd" } },
      { phase: "finalWager", state: finalWager },
      { phase: "finalClue", state: finalClue },
      { phase: "finalReveal", state: finalReveal },
      { phase: "podium", state: podium },
    ];
  }

  it("is all present in the host's payload", () => {
    // The control for the two sweeps below: it proves they can actually see an
    // answer when one is there, rather than passing because the needle is wrong.
    const phases = everyPhase();
    const stateFor = (phase: string) =>
      phases.find((entry) => entry.phase === phase)!.state;

    // Only the current round is ever projected, so that is what the host's
    // board carries: every answer on it, and not one of them redacted.
    const board = stateFor("board");
    const onBoard = JSON.stringify(hostView(board));
    for (const category of board.game!.rounds[0]!.categories) {
      for (const clue of category.clues) expect(onBoard).toContain(clue.answer);
    }

    const final = stateFor("finalWager");
    expect(JSON.stringify(hostView(final))).toContain(final.game!.final.answer);
  });

  it("never appears anywhere in a phone's payload, in any phase", () => {
    // The blunt version of every redaction test above: serialize the whole view
    // a phone receives and confirm no answer string is anywhere inside it. A
    // future field that forgets to redact fails here even if nobody wrote it a
    // test of its own.
    for (const { phase, state } of everyPhase()) {
      const serialized = JSON.stringify(buzzView(state, "a"));
      for (const answer of answerKey(state.game!)) {
        expect(
          serialized,
          `${answer} leaked to a phone during ${phase}`,
        ).not.toContain(answer);
      }
    }
  });

  it("never appears in the board's payload before something is revealed", () => {
    const unrevealed = new Set([
      "lobby",
      "intro",
      "categoryReveal",
      "board",
      "clue",
      "dailyDoubleWager",
      "roundEnd",
      "finalWager",
      "finalClue",
    ]);
    for (const { phase, state } of everyPhase()) {
      if (!unrevealed.has(phase)) continue;
      const serialized = JSON.stringify(boardView(state));
      for (const answer of answerKey(state.game!)) {
        expect(
          serialized,
          `${answer} leaked to the board during ${phase}`,
        ).not.toContain(answer);
      }
    }
  });
});

// --- The phone's own view of itself -----------------------------------------

describe("me", () => {
  it("is null for the board and the host", () => {
    // Neither surface is a player, so neither gets a buzzer or a wager prompt.
    const state = atClue();
    expect(boardView(state).me).toBeNull();
    expect(hostView(state).me).toBeNull();
  });

  it("is null for a phone that has not claimed a player yet", () => {
    expect(buzzView(atClue(), null).me).toBeNull();
  });

  it("is null for a phone claiming a player who has left", () => {
    expect(buzzView(atClue(), "ghost").me).toBeNull();
  });

  it("carries the player's own identity and score", () => {
    const me = buzzView(atClue([player("a", 800), player("b", 0)]), "a").me;
    expect(me?.id).toBe("a");
    expect(me?.name).toBe("A");
    expect(me?.score).toBe(800);
  });

  it("allows a buzz while the buzzers are open and nobody has rung in", () => {
    expect(buzzView(atClue(), "a").me?.canBuzz).toBe(true);
  });

  it("refuses a buzz while the buzzers are shut", () => {
    // Includes the arming three-count: buzzArming is not buzzersOpen.
    const picked = run(seated([player("a", 0)]), {
      type: "pickClue",
      clueId: "r0c0q0",
    });
    expect(buzzView(picked, "a").me?.canBuzz).toBe(false);

    const arming = reduce(picked, { type: "openBuzzers" });
    expect(arming.buzzArming).toBe(true);
    expect(buzzView(arming, "a").me?.canBuzz).toBe(false);
  });

  /*
   * Losing the race does not end the clue for you.
   *
   * The winner is settled and nothing can take the clue off them, but the queue
   * is what the clue falls to if they miss - so a player who has not rung in
   * may still get in line, and the one already answering may not buzz at all.
   */
  it("lets a beaten player queue up behind whoever is answering", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
    );
    expect(buzzView(state, "b").me?.canBuzz).toBe(true);
    expect(buzzView(state, "b").me?.beatenBy).toBe("A");
    expect(buzzView(state, "a").me?.canBuzz).toBe(false);
    expect(buzzView(state, "a").me?.isAnswering).toBe(true);
  });

  it("refuses a second buzz from somebody already in the queue", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "buzz", playerId: "b", offsetMs: 900 },
    );
    expect(buzzView(state, "b").me?.canBuzz).toBe(false);
  });

  it("refuses a buzz from a player who is locked out", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "a", offsetMs: 100 },
      { type: "resolveBuzz" },
      { type: "judge", correct: false },
      { type: "openBuzzersNow" },
    );
    expect(state.lockedOutPlayerIds).toContain("a");
    expect(buzzView(state, "a").me?.lockedOut).toBe(true);
    expect(buzzView(state, "a").me?.canBuzz).toBe(false);
    // Everyone else is still live.
    expect(buzzView(state, "b").me?.canBuzz).toBe(true);
  });

  it("names whoever got in first, and tells the winner nobody beat them", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "b", offsetMs: 300 },
      { type: "buzz", playerId: "a", offsetMs: 220 },
      { type: "resolveBuzz" },
    );
    expect(buzzView(state, "b").me?.beatenBy).toBe("A");
    expect(buzzView(state, "a").me?.beatenBy).toBeNull();
  });

  it("has nobody to blame before the buzz resolves", () => {
    const state = run(atClue(), {
      type: "buzz",
      playerId: "a",
      offsetMs: 220,
    });
    expect(buzzView(state, "b").me?.beatenBy).toBeNull();
  });

  it("prompts the wagering player for a Daily Double wager", () => {
    const state = atDailyDoubleWager();
    const me = buzzView(state, "a").me;
    expect(me?.wagerPrompt?.label).toBe("Daily Double");
    // $1000 score against a $1000 board, so the ceiling is $1000.
    expect(me?.wagerPrompt).toEqual({
      min: 5,
      max: 1000,
      label: "Daily Double",
    });
  });

  it("prompts only fieldPlayers for a Final Jeopardy! wager, and only once", () => {
    const state = atFinalWager([player("a", 3000), player("b", -50)]);
    expect(buzzView(state, "a").me?.wagerPrompt).toEqual({
      min: 0,
      max: 3000,
      label: "Final Jeopardy!",
    });
    expect(buzzView(state, "b").me?.wagerPrompt).toBeUndefined();
    expect(buzzView(state, "b").me?.isFinalist).toBe(false);

    const wagered = reduce(state, {
      type: "submitWager",
      playerId: "a",
      amount: 1000,
    });
    expect(buzzView(wagered, "a").me?.wagerPrompt).toBeUndefined();
    // The player still sees their own wager - it is their money.
    expect(buzzView(wagered, "a").me?.wager).toBe(1000);
  });

  it("flags a finalist who still owes a response", () => {
    const state = atFinalClue();
    expect(buzzView(state, "a").me?.awaitingFinalResponse).toBe(true);

    const answered = reduce(state, {
      type: "submitWrittenResponse",
      playerId: "a",
      response: "what is jeopardy",
    });
    expect(buzzView(answered, "a").me?.awaitingFinalResponse).toBe(false);
    expect(buzzView(answered, "a").me?.finalResponse).toBe("what is jeopardy");
  });

  it("reports who holds control of the board", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
      { type: "judge", correct: true },
    );
    expect(buzzView(state, "a").me?.hasControl).toBe(true);
    expect(buzzView(state, "b").me?.hasControl).toBe(false);
  });
});

// --- The roster -------------------------------------------------------------

describe("players", () => {
  function withWagersAndResponses(): GameState {
    return run(atFinalClue(), {
      type: "submitWrittenResponse",
      playerId: "a",
      response: "who is Marie",
    });
  }

  it("keeps wagers and responses off every surface but the host", () => {
    // A phone that can read the other side of the room's wager can bet against
    // it, and a phone that can read their response can copy it.
    const state = withWagersAndResponses();

    const host = hostView(state).players;
    expect(host[0]?.wager).toBe(2000);
    expect(host[0]?.finalResponse).toBe("who is Marie");

    for (const view of [boardView(state), buzzView(state, "a")]) {
      for (const p of view.players) {
        expect(p).not.toHaveProperty("wager");
        expect(p).not.toHaveProperty("finalResponse");
      }
    }
  });

  it("shares the fact that somebody has submitted with everyone", () => {
    // "Waiting on B" is the signal the room needs; what B wrote is not.
    const state = withWagersAndResponses();
    for (const view of [
      hostView(state),
      boardView(state),
      buzzView(state, "a"),
    ]) {
      expect(view.players.map((p) => p.hasWagered)).toEqual([true, true]);
      expect(view.players.map((p) => p.hasResponded)).toEqual([true, false]);
      expect(view.players.map((p) => p.isFinalist)).toEqual([true, true]);
    }
  });

  it("reports a zero delta for the buzz winner and the gap for the rest", () => {
    const state = run(
      atClue([player("a", 0), player("b", 0), player("c", 0)]),
      { type: "buzz", playerId: "b", offsetMs: 300 },
      { type: "buzz", playerId: "a", offsetMs: 220 },
      { type: "resolveBuzz" },
    );
    const byId = new Map(
      hostView(state).players.map((p) => [p.id, p.buzzDeltaMs]),
    );
    expect(byId.get("a")).toBe(0);
    expect(byId.get("b")).toBe(80);
    // Never rang in at all - that is not a delta of zero.
    expect(byId.get("c")).toBeNull();
  });

  it("reports null deltas when nobody has buzzed", () => {
    const view = hostView(atClue());
    expect(view.players.map((p) => p.buzzDeltaMs)).toEqual([null, null]);
  });

  it("reports control, answering and lockout on every surface", () => {
    const state = run(
      atClue(),
      { type: "buzz", playerId: "a", offsetMs: 10 },
      { type: "resolveBuzz" },
    );
    for (const view of [
      hostView(state),
      boardView(state),
      buzzView(state, "b"),
    ]) {
      expect(view.players[0]?.isAnswering).toBe(true);
      expect(view.players[1]?.isAnswering).toBe(false);
    }

    const judged = reduce(state, { type: "judge", correct: false });
    expect(boardView(judged).players[0]?.lockedOut).toBe(true);
  });

  it("carries the keyboard binding through for seated players", () => {
    const state = seated([player("a", 0, { kind: "keyboard", key: "q" })]);
    expect(boardView(state).players[0]?.kind).toBe("keyboard");
    expect(boardView(state).players[0]?.key).toBe("q");
  });

  it("omits the key entirely for phone players", () => {
    expect(boardView(seated([player("a", 0)])).players[0]).not.toHaveProperty(
      "key",
    );
  });
});

// --- Extras the projection is handed rather than deriving --------------------

describe("projection extras", () => {
  const state = seated([player("a", 0), player("b", 0)]);
  const bank = { gamesLeft: 12, verifiedOnly: true };

  it("reports bank capacity to the host only", () => {
    // It is host-cockpit trivia; there is no reason for it to be on a phone.
    const host = hostView(state, { bank });
    expect(host.bankGamesLeft).toBe(12);
    expect(host.bankVerifiedOnly).toBe(true);

    for (const view of [
      boardView(state, { bank }),
      buzzView(state, "a", { bank }),
    ]) {
      expect(view).not.toHaveProperty("bankGamesLeft");
      expect(view).not.toHaveProperty("bankVerifiedOnly");
    }
  });

  it("omits bank capacity from the host when none was supplied", () => {
    expect(hostView(state)).not.toHaveProperty("bankGamesLeft");
    expect(hostView(state)).not.toHaveProperty("bankVerifiedOnly");
  });

  it("marks exactly the players the server is driving as bots", () => {
    const extras: ProjectionExtras = { botIds: new Set(["b"]) };
    const players = boardView(state, extras).players;
    expect(players[0]).not.toHaveProperty("isBot");
    expect(players[1]?.isBot).toBe(true);
  });

  it("marks nobody as a bot when no ids are supplied", () => {
    for (const p of hostView(state).players)
      expect(p).not.toHaveProperty("isBot");
  });

  it("defaults test mode to off", () => {
    // A room that quietly claims to be a test would be worse than no flag.
    expect(hostView(state).testMode).toBe(false);
    expect(boardView(state).testMode).toBe(false);
    expect(buzzView(state, "a").testMode).toBe(false);
  });

  it("passes test mode through to every surface when set", () => {
    const extras: ProjectionExtras = { testMode: true };
    expect(hostView(state, extras).testMode).toBe(true);
    expect(boardView(state, extras).testMode).toBe(true);
    expect(buzzView(state, "a", extras).testMode).toBe(true);
  });
});

// --- Room-level fields ------------------------------------------------------

describe("room fields", () => {
  it("carries the category showcase index", () => {
    let state = seated([player("a", 0)]);
    state = { ...state, phase: "categoryReveal", categoryRevealIndex: 1 };
    expect(hostView(state).categoryRevealIndex).toBe(1);
    expect(boardView(state).categoryRevealIndex).toBe(1);
    expect(buzzView(state, "a").categoryRevealIndex).toBe(1);
  });

  it("carries the room code, join URL, title and round counts", () => {
    const state = seated([player("a", 0)]);
    const view = boardView(state);
    expect(view.surface).toBe("board");
    expect(view.roomCode).toBe("TEST");
    expect(view.joinUrl).toBe(JOIN_URL);
    expect(view.title).toBe("Test Game");
    expect(view.hasGame).toBe(true);
    expect(view.roundIndex).toBe(0);
    expect(view.roundCount).toBe(2);
  });

  it("reports no game and no rounds in an empty room", () => {
    const view = boardView(initialState("TEST"));
    expect(view.hasGame).toBe(false);
    expect(view.title).toBeNull();
    expect(view.roundCount).toBe(0);
  });

  it("carries the buzzer clocks unchanged to every surface", () => {
    // Clients count these down locally against their own clock offset, so all
    // three surfaces have to be looking at the same instants.
    const state = run(
      seated([player("a", 0)]),
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 10_000 },
      { type: "openBuzzersNow", at: 13_000 },
      { type: "buzz", playerId: "a", offsetMs: 50 },
      { type: "resolveBuzz", at: 15_000 },
    );
    for (const view of [
      hostView(state),
      boardView(state),
      buzzView(state, "a"),
    ]) {
      expect(view.buzzersOpen).toBe(false);
      expect(view.buzzArming).toBe(false);
      expect(view.buzzOpensAt).toBeNull();
      expect(view.buzzClosesAt).toBeNull();
      expect(view.answerDueAt).toBe(15_000 + 25_000);
    }
  });
});

/**
 * Standings, the buzz race, and the Final clock.
 *
 * All three are things the room reads off a screen mid-game, so the thing worth
 * pinning down is the edges: ties, players who never rang in, and the moments a
 * clock should be absent rather than zero.
 */
describe("standings", () => {
  function scored(...scores: number[]): ClientView {
    const state: GameState = {
      ...initialState("TEST"),
      players: scores.map((score, index) => ({
        id: `p${index}`,
        name: `P${index}`,
        score,
        connected: true,
        kind: "phone" as const,
        colorIndex: index,
      })),
    };
    return project(state, "board", null, "http://test.local/buzz");
  }

  it("ranks the leader first", () => {
    const view = scored(100, 900, 500);
    expect(view.players.map((player) => player.rank)).toEqual([3, 1, 2]);
  });

  /**
   * Competition ranking, not dense: two players tied for first are both 1st and
   * the next is 3rd, because that is what a scoreboard means.
   */
  it("gives tied players the same place and skips the one after", () => {
    const view = scored(500, 500, 100);
    expect(view.players.map((player) => player.rank)).toEqual([1, 1, 3]);
  });

  it("ranks players in the red rather than dropping them", () => {
    const view = scored(-400, 200);
    expect(view.players.map((player) => player.rank)).toEqual([2, 1]);
  });

  it("makes everybody first when nobody has scored", () => {
    const view = scored(0, 0, 0);
    expect(view.players.map((player) => player.rank)).toEqual([1, 1, 1]);
  });

  it("tells a phone its own place and the size of the field", () => {
    const state: GameState = {
      ...initialState("TEST"),
      players: [
        {
          id: "p0",
          name: "A",
          score: 100,
          connected: true,
          kind: "phone",
          colorIndex: 0,
        },
        {
          id: "p1",
          name: "B",
          score: 900,
          connected: true,
          kind: "phone",
          colorIndex: 1,
        },
      ],
    };
    const me = project(state, "buzz", "p0", "u").me;
    expect(me?.rank).toBe(2);
    expect(me?.fieldSize).toBe(2);
  });
});

describe("the buzz race", () => {
  function raced(...queue: { playerId: string; offsetMs: number }[]) {
    const state: GameState = {
      ...initialState("TEST"),
      players: ["a", "b", "c"].map((id, index) => ({
        id,
        name: id.toUpperCase(),
        score: 0,
        connected: true,
        kind: "phone" as const,
        colorIndex: index,
      })),
      buzzQueue: queue,
    };
    return state;
  }

  it("is empty between clues", () => {
    const view = project(raced(), "buzz", "a", "u");
    expect(view.buzzRace).toEqual([]);
  });

  it("lists everyone who rang in, fastest first, with their own time", () => {
    const state = raced(
      { playerId: "a", offsetMs: 184 },
      { playerId: "b", offsetMs: 267 },
    );
    const race = project(state, "buzz", "b", "u").buzzRace;
    expect(race.map((entry) => entry.name)).toEqual(["A", "B"]);
    expect(race.map((entry) => entry.offsetMs)).toEqual([184, 267]);
  });

  /** The gap is what the losing player wants: how close was it, exactly. */
  it("measures every gap from the winner, who is at zero", () => {
    const state = raced(
      { playerId: "a", offsetMs: 184 },
      { playerId: "b", offsetMs: 267 },
      { playerId: "c", offsetMs: 500 },
    );
    const race = project(state, "buzz", "c", "u").buzzRace;
    expect(race.map((entry) => entry.deltaMs)).toEqual([0, 83, 316]);
  });

  it("reaches the phone as well as the board - it is not a secret", () => {
    const state = raced({ playerId: "a", offsetMs: 200 });
    for (const surface of ["board", "host", "buzz"] as const) {
      expect(project(state, surface, "a", "u").buzzRace).toHaveLength(1);
    }
  });

  it("carries each player's own reaction time onto their player view", () => {
    const state = raced(
      { playerId: "a", offsetMs: 184 },
      { playerId: "b", offsetMs: 267 },
    );
    const players = project(state, "host", null, "u").players;
    expect(players.find((p) => p.id === "a")?.buzzOffsetMs).toBe(184);
    expect(players.find((p) => p.id === "b")?.buzzOffsetMs).toBe(267);
    // Somebody who never rang in has no time, which is not the same as zero.
    expect(players.find((p) => p.id === "c")?.buzzOffsetMs).toBeNull();
  });
});

describe("the Final Jeopardy! clock", () => {
  it("is absent until the clue is on screen", () => {
    const state: GameState = { ...initialState("TEST"), phase: "finalWager" };
    expect(project(state, "board", null, "u").finalDueAt).toBeNull();
  });

  it("reaches every surface, so they all count the same thirty seconds", () => {
    const state: GameState = {
      ...initialState("TEST"),
      phase: "finalClue",
      finalDueAt: 1_234_567,
    };
    for (const surface of ["board", "host", "buzz"] as const) {
      expect(project(state, surface, null, "u").finalDueAt).toBe(1_234_567);
    }
  });
});

/**
 * The Final Jeopardy! reveal.
 *
 * What a player wrote is private right up until the host turns it over, and
 * public the instant they do - that *is* the reveal. It was gated behind the
 * host-only projection, so the board rendered "-" for everybody during the one
 * moment the whole game builds to.
 */
describe("what the board may see during the Final reveal", () => {
  function finalState(
    revealCount: number,
    phase: "finalReveal" | "podium" | "finalClue" = "finalReveal",
  ): GameState {
    return {
      ...initialState("TEST"),
      phase,
      players: [
        {
          id: "low",
          name: "Low",
          score: 200,
          connected: true,
          kind: "phone",
          colorIndex: 0,
        },
        {
          id: "mid",
          name: "Mid",
          score: 600,
          connected: true,
          kind: "phone",
          colorIndex: 1,
        },
        {
          id: "top",
          name: "Top",
          score: 900,
          connected: true,
          kind: "phone",
          colorIndex: 2,
        },
      ],
      writtenField: ["low", "mid", "top"],
      wagers: { low: 200, mid: 300, top: 400 },
      writtenResponses: {
        low: "Što je Madagaskar?",
        mid: "Što je Borneo?",
        top: "Što je Grenland?",
      },
      revealCount: revealCount,
    };
  }

  const boardPlayer = (state: GameState, id: string) =>
    project(state, "board", null, "u").players.find((p) => p.id === id);

  it("shows the board what the spotlighted player wrote", () => {
    expect(boardPlayer(finalState(0), "low")?.finalResponse).toBe(
      "Što je Madagaskar?",
    );
  });

  it("keeps everyone further down the order hidden", () => {
    const state = finalState(0);
    expect(boardPlayer(state, "mid")?.finalResponse).toBeUndefined();
    expect(boardPlayer(state, "top")?.finalResponse).toBeUndefined();
  });

  it("keeps a response public once it has been turned over", () => {
    const state = finalState(1);
    expect(boardPlayer(state, "low")?.finalResponse).toBe("Što je Madagaskar?");
    expect(boardPlayer(state, "mid")?.finalResponse).toBe("Što je Borneo?");
    expect(boardPlayer(state, "top")?.finalResponse).toBeUndefined();
  });

  it("shows the wager alongside, so the swing makes sense", () => {
    expect(boardPlayer(finalState(0), "low")?.wager).toBe(200);
  });

  it("shows everybody once the game is over", () => {
    const state = finalState(3, "podium");
    for (const id of ["low", "mid", "top"])
      expect(boardPlayer(state, id)?.finalResponse).toBeDefined();
  });

  /** Before the reveal begins, nothing is public - not even to the board. */
  it("reveals nothing while responses are still being written", () => {
    const state = finalState(0, "finalClue");
    for (const id of ["low", "mid", "top"])
      expect(boardPlayer(state, id)?.finalResponse).toBeUndefined();
  });

  /** A phone still learns nothing about anybody else, reveal or not. */
  it("never hands a phone another player's response", () => {
    const state = finalState(3, "podium");
    const others = project(state, "buzz", "low", "u").players.filter(
      (p) => p.id !== "low",
    );
    for (const player of others) expect(player.finalResponse).toBeUndefined();
  });
});
