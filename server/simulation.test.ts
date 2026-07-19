/**
 * Test mode: the simulated players.
 *
 * The bots exist so the whole game can be walked through alone, which means the
 * thing worth testing is not that they *act* but that they act like players:
 * only through the doors a phone uses, only when it is actually their turn, and
 * never after the room has moved on beneath them.
 *
 * Timers are faked throughout - a suite that waited out real reaction delays
 * would be slower than the game.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseGame } from "../src/shared/schema.js";
import {
  initialState,
  PICK_WINDOW_MS,
  reduce,
  type Action,
  type GameState,
  type Player,
} from "../src/shared/rules.js";
import { Simulation, type SimulationRoom } from "./simulation.js";
import demoGame from "../games/demo.json" with { type: "json" };

const game = (() => {
  const result = parseGame(demoGame);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.game;
})();

/**
 * A stand-in for the room that records what the bots did to it, and applies
 * those actions to a real reducer so the state they see stays coherent.
 */
class FakeRoom implements SimulationRoom {
  state: GameState = reduce(initialState("TEST"), { type: "loadGame", game });
  buzzes: { playerId: string; pressedAt: number }[] = [];
  wagers: { playerId: string; amount: number }[] = [];
  responses: { playerId: string; response: string }[] = [];
  picks: { playerId: string; clueId: string }[] = [];
  removed: string[] = [];
  private counter = 0;

  addBot(name: string): string {
    this.counter += 1;
    const player: Player = {
      id: `bot${this.counter}`,
      name,
      score: 0,
      connected: true,
      kind: "phone",
      colorIndex: this.counter,
    };
    this.apply({ type: "addPlayer", player });
    return player.id;
  }

  removePlayer(playerId: string): void {
    this.removed.push(playerId);
    this.apply({ type: "removePlayer", playerId });
  }

  buzz(playerId: string, pressedAt: number): void {
    this.buzzes.push({ playerId, pressedAt });
    this.apply({ type: "buzz", playerId, offsetMs: pressedAt });
  }

  wager(playerId: string, amount: number): void {
    this.wagers.push({ playerId, amount });
    this.apply({ type: "submitWager", playerId, amount });
  }

  finalResponse(playerId: string, response: string): void {
    this.responses.push({ playerId, response });
    this.apply({ type: "submitWrittenResponse", playerId, response });
  }

  pickClue(playerId: string, clueId: string): void {
    this.picks.push({ playerId, clueId });
    this.apply({ type: "pickClue", clueId, at: Date.now() });
  }

  /** Drive the room the way the host would, reporting the transition on. */
  drive(simulation: Simulation, ...actions: Action[]): void {
    for (const action of actions) this.applyThrough(simulation, action);
  }

  private applyThrough(simulation: Simulation, action: Action): void {
    const before = this.state;
    this.state = reduce(before, action);
    simulation.react(before, this.state);
  }

  private apply(action: Action): void {
    this.state = reduce(this.state, action);
  }

  set(patch: Partial<GameState>): void {
    this.state = { ...this.state, ...patch };
  }
}

/** Walk a fresh room to a live board with `count` bots seated. */
function seatBots(count = 4): { room: FakeRoom; simulation: Simulation } {
  const room = new FakeRoom();
  const simulation = new Simulation(room);
  simulation.start(count);
  room.drive(
    simulation,
    { type: "startGame" },
    { type: "advanceIntro" },
    { type: "skipReveal" },
  );
  return { room, simulation };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("seating", () => {
  it("puts the requested number of bots in the room", () => {
    const { room, simulation } = seatBots(4);
    expect(simulation.size).toBe(4);
    expect(room.state.players).toHaveLength(4);
  });

  it("gives every bot a distinct name and id", () => {
    const { room } = seatBots(4);
    expect(new Set(room.state.players.map((p) => p.name)).size).toBe(4);
    expect(new Set(room.state.players.map((p) => p.id)).size).toBe(4);
  });

  it("reports its bots so the host screen can mark them", () => {
    const { room, simulation } = seatBots(3);
    const ids = simulation.playerIds;
    expect(ids.size).toBe(3);
    for (const player of room.state.players)
      expect(ids.has(player.id)).toBe(true);
  });

  it("never seats more bots than it has names for", () => {
    const { simulation } = seatBots(50);
    expect(simulation.size).toBeLessThanOrEqual(8);
  });

  it("takes every bot back out again on stop", () => {
    const { room, simulation } = seatBots(4);
    simulation.stop();
    expect(simulation.size).toBe(0);
    expect(room.state.players).toHaveLength(0);
  });
});

describe("the buzz race", () => {
  /** A live clue with the buzzers open, the way the host would leave it. */
  function openBuzzers(room: FakeRoom, simulation: Simulation): void {
    room.drive(
      simulation,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
    );
  }

  it("rings in once the buzzers open", () => {
    const { room, simulation } = seatBots(4);
    openBuzzers(room, simulation);
    expect(room.buzzes).toHaveLength(0); // nothing is instant

    vi.advanceTimersByTime(2_000);
    expect(room.buzzes.length).toBeGreaterThan(0);
  });

  it("does not ring in before the buzzers open", () => {
    const { room, simulation } = seatBots(4);
    room.drive(simulation, { type: "pickClue", clueId: "r0c0q0" });
    vi.advanceTimersByTime(5_000);
    expect(room.buzzes).toHaveLength(0);
  });

  /**
   * The presses have to land at *different* times or the arbitration this whole
   * feature exists to exercise never gets anything to arbitrate.
   */
  it("spreads the presses out rather than firing them together", () => {
    const { room, simulation } = seatBots(4);
    openBuzzers(room, simulation);
    vi.advanceTimersByTime(2_000);

    const times = room.buzzes.map((buzz) => buzz.pressedAt);
    if (times.length > 1) {
      expect(new Set(times).size).toBeGreaterThan(1);
    }
    // And every press is inside the window it claims to be in.
    for (const time of times) expect(time).toBeGreaterThan(0);
  });

  it("races a clue only once, however many times the state is pushed", () => {
    const { room, simulation } = seatBots(4);
    openBuzzers(room, simulation);
    // Another transition on the same open clue must not start a second race.
    room.drive(simulation, { type: "adjustScore", playerId: "bot1", delta: 0 });
    vi.advanceTimersByTime(2_000);

    const ids = room.buzzes.map((buzz) => buzz.playerId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  /** The room moved on while a bot was mid-reaction. It must not still buzz. */
  it("abandons a press if somebody is already in by the time it lands", () => {
    const { room, simulation } = seatBots(4);
    openBuzzers(room, simulation);
    room.set({ answeringPlayerId: "someone-else", buzzersOpen: false });

    vi.advanceTimersByTime(2_000);
    expect(room.buzzes).toHaveLength(0);
  });

  it("abandons a press from a player locked out in the meantime", () => {
    const { room, simulation } = seatBots(4);
    openBuzzers(room, simulation);
    const everyone = room.state.players.map((player) => player.id);
    room.set({ lockedOutPlayerIds: everyone });

    vi.advanceTimersByTime(2_000);
    expect(room.buzzes).toHaveLength(0);
  });
});

describe("wagering", () => {
  it("wagers on a Daily Double it bought into, within the legal bounds", () => {
    const { room, simulation } = seatBots(4);
    const bot = room.state.players[0]!.id;
    room.set({ controlPlayerId: bot });
    room.drive(simulation, { type: "pickClue", clueId: "r0c2q4", at: 1_000 });
    // A Daily Double opens for buy-ins now; whoever picked it is already in.
    expect(room.state.phase).toBe("dailyDoubleBuzz");
    expect(room.state.writtenField).toEqual([bot]);

    room.drive(simulation, { type: "closeBuyIn" });
    expect(room.state.phase).toBe("dailyDoubleWager");

    vi.advanceTimersByTime(3_000);
    expect(room.wagers).toHaveLength(1);
    const wager = room.wagers[0]!;
    expect(wager.playerId).toBe(bot);
    expect(wager.amount).toBeGreaterThanOrEqual(5);
  });

  /** Everyone who bought in owes a wager, not just whoever picked the square. */
  it("wagers for every bot that bought into a Daily Double", () => {
    const { room, simulation } = seatBots(3);
    const [first, second] = room.state.players.map((player) => player.id);
    room.set({ controlPlayerId: first });
    room.drive(simulation, { type: "pickClue", clueId: "r0c2q4", at: 1_000 });
    // Uncovering arms the buy-in; the count-in runs before anybody can ring in.
    room.drive(simulation, { type: "openBuzzersNow", at: 3_000 });
    room.drive(simulation, {
      type: "buzz",
      playerId: second!,
      offsetMs: 200,
    });
    room.drive(simulation, { type: "closeBuyIn" });

    vi.advanceTimersByTime(3_000);
    expect(room.wagers.map((wager) => wager.playerId).sort()).toEqual(
      [first, second].sort(),
    );
  });

  it("leaves a human's Daily Double alone", () => {
    const { room, simulation } = seatBots(2);
    const human: Player = {
      id: "human",
      name: "Marc",
      score: 400,
      connected: true,
      kind: "phone",
      colorIndex: 9,
    };
    room.drive(simulation, { type: "addPlayer", player: human });
    room.set({ controlPlayerId: "human" });
    room.drive(simulation, { type: "pickClue", clueId: "r0c2q4", at: 1_000 });
    room.drive(simulation, { type: "closeBuyIn" });

    vi.advanceTimersByTime(3_000);
    expect(room.wagers).toHaveLength(0);
  });

  it("wagers in Final Jeopardy!, never more than it has", () => {
    const { room, simulation } = seatBots(3);
    const scored = room.state.players.map((player) => ({
      ...player,
      score: 1000,
    }));
    room.set({ players: scored, phase: "roundEnd" });
    room.drive(simulation, { type: "startFinal" });

    vi.advanceTimersByTime(4_000);
    expect(room.wagers).toHaveLength(3);
    for (const wager of room.wagers) {
      expect(wager.amount).toBeGreaterThanOrEqual(0);
      expect(wager.amount).toBeLessThanOrEqual(1000);
    }
  });

  /** Only players in the black play Final Jeopardy!. */
  it("keeps a bot in the red out of the Final wager", () => {
    const { room, simulation } = seatBots(2);
    const [first, second] = room.state.players;
    room.set({
      players: [
        { ...first!, score: 800 },
        { ...second!, score: -200 },
      ],
      phase: "roundEnd",
    });
    room.drive(simulation, { type: "startFinal" });

    vi.advanceTimersByTime(4_000);
    expect(room.wagers.map((wager) => wager.playerId)).toEqual([first!.id]);
  });
});

describe("the Final response", () => {
  function toFinalClue(): { room: FakeRoom; simulation: Simulation } {
    const { room, simulation } = seatBots(3);
    const scored = room.state.players.map((player) => ({
      ...player,
      score: 1000,
    }));
    room.set({ players: scored, phase: "roundEnd" });
    room.drive(simulation, { type: "startFinal" });
    vi.advanceTimersByTime(4_000);
    room.drive(simulation, { type: "revealWrittenClue" });
    // The clue goes up with no clock while the host reads it out; the bots do
    // not write until the writing window actually opens, exactly as a phone
    // does not.
    room.drive(simulation, { type: "startWriting", at: Date.now() });
    return { room, simulation };
  }

  it("writes something for every finalist", () => {
    const { room } = toFinalClue();
    vi.advanceTimersByTime(8_000);
    expect(room.responses).toHaveLength(3);
  });

  it("does not answer twice for the same player", () => {
    const { room } = toFinalClue();
    vi.advanceTimersByTime(8_000);
    const ids = room.responses.map((response) => response.playerId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("cleaning up", () => {
  it("drops pending actions when the room resets under them", () => {
    const { room, simulation } = seatBots(4);
    room.drive(
      simulation,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
    );

    simulation.resetRound();
    vi.advanceTimersByTime(5_000);
    expect(room.buzzes).toHaveLength(0);
  });

  it("fires nothing at all after it is stopped", () => {
    const { room, simulation } = seatBots(4);
    room.drive(
      simulation,
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
    );

    simulation.stop();
    vi.advanceTimersByTime(10_000);
    expect(room.buzzes).toHaveLength(0);
    expect(room.wagers).toHaveLength(0);
  });

  it("does nothing at all with no bots seated", () => {
    const room = new FakeRoom();
    const simulation = new Simulation(room);
    room.drive(
      simulation,
      { type: "startGame" },
      { type: "skipReveal" },
      { type: "pickClue", clueId: "r0c0q0" },
      { type: "openBuzzers", at: 0 },
      { type: "openBuzzersNow", at: 0 },
    );
    vi.advanceTimersByTime(10_000);
    expect(room.buzzes).toHaveLength(0);
  });

  /** A second match with the same bots must not reuse last match's wagers. */
  it("lets the bots wager again after a reset", () => {
    const { room, simulation } = seatBots(2);
    const scored = room.state.players.map((player) => ({
      ...player,
      score: 600,
    }));
    room.set({ players: scored, phase: "roundEnd" });
    room.drive(simulation, { type: "startFinal" });
    vi.advanceTimersByTime(4_000);
    expect(room.wagers).toHaveLength(2);

    simulation.resetRound();
    room.set({ players: scored, phase: "roundEnd", wagers: {} });
    room.drive(simulation, { type: "startFinal" });
    vi.advanceTimersByTime(4_000);
    expect(room.wagers).toHaveLength(4);
  });
});

/**
 * Picking, which is new work for a bot.
 *
 * The board moved onto the players' own phones, so a bot holding it has to
 * choose a square or nothing happens at all - the pick clock rolls the board
 * from bot to bot forever and test mode never plays a clue. This is the one
 * capability that, when it went missing, broke the whole of test mode silently.
 */
describe("choosing a square", () => {
  it("picks when it is given the board", () => {
    const { room, simulation } = seatBots(3);
    const bot = room.state.players[0]!.id;
    room.drive(simulation, { type: "passPick", nextPickerId: bot, at: 1_000 });

    expect(room.picks).toHaveLength(0); // nothing is instant
    vi.advanceTimersByTime(5_000);

    expect(room.picks).toHaveLength(1);
    expect(room.picks[0]!.playerId).toBe(bot);
    /*
     * The board is no longer live, whatever was behind the square.
     *
     * Not `toBe("clue")`: the bot draws an unplayed tile at random and the
     * demo board has Daily Doubles on it, so roughly one run in five landed on
     * one and got `dailyDoubleBuzz` instead. That failed on `main` about 20% of
     * the time - the worst kind of test, because it trains everyone to re-run
     * CI rather than read it. What this test is actually about is that a bot
     * handed the board chooses something.
     */
    expect(room.state.phase).not.toBe("board");
  });

  it("picks well inside the clock, not on the buzzer", () => {
    const { room, simulation } = seatBots(3);
    const bot = room.state.players[0]!.id;
    room.drive(simulation, { type: "passPick", nextPickerId: bot, at: 1_000 });

    // A bot that let the clock run out would be testing the timeout rather
    // than the game.
    vi.advanceTimersByTime(PICK_WINDOW_MS - 1_000);
    expect(room.picks).toHaveLength(1);
  });

  it("never picks a square that has already been played", () => {
    const { room, simulation } = seatBots(2);
    const bot = room.state.players[0]!.id;
    const round = room.state.game!.rounds[0]!;
    const all = round.categories.flatMap((category) => category.clues);
    // Everything but one square is gone.
    const last = all[all.length - 1]!;
    room.set({
      playedClueIds: all.filter((clue) => clue.id !== last.id).map((c) => c.id),
    });

    room.drive(simulation, { type: "passPick", nextPickerId: bot, at: 1_000 });
    vi.advanceTimersByTime(5_000);
    expect(room.picks[0]?.clueId).toBe(last.id);
  });

  /** The board changing hands is a new turn, not the same one continuing. */
  it("picks again when the board is rolled on to a different bot", () => {
    const { room, simulation } = seatBots(3);
    const [first, second] = room.state.players.map((player) => player.id);
    room.drive(simulation, {
      type: "passPick",
      nextPickerId: first!,
      at: 1_000,
    });
    room.drive(simulation, {
      type: "passPick",
      nextPickerId: second!,
      at: 2_000,
    });

    vi.advanceTimersByTime(5_000);
    // The first bot no longer holds it, so its scheduled pick is abandoned.
    expect(room.picks.map((pick) => pick.playerId)).toEqual([second]);
  });

  it("leaves a human's turn alone", () => {
    const { room, simulation } = seatBots(2);
    room.drive(simulation, {
      type: "addPlayer",
      player: {
        id: "human",
        name: "Marc",
        score: 0,
        connected: true,
        kind: "phone",
        colorIndex: 9,
      },
    });
    room.drive(simulation, {
      type: "passPick",
      nextPickerId: "human",
      at: 1_000,
    });

    vi.advanceTimersByTime(PICK_WINDOW_MS);
    expect(room.picks).toHaveLength(0);
  });
});
