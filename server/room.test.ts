/**
 * End-to-end over real sockets: a real HTTP server, a real room, and three real
 * WebSocket clients standing in for the board, the host, and a phone.
 *
 * The unit tests in `src/shared/rules.test.ts` prove the rules are right. This
 * proves the wiring around them is: that host-only intents are actually refused
 * from a phone, and - the one that matters most - that clue answers never reach
 * a player's device, where the whole game would be sitting in view-source.
 */

import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { attachGameServer } from "./attach.js";
import {
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  MAX_EARLY_PENALTY_MS,
  PICK_WINDOW_MS,
  type ClientMessage,
  type ServerMessage,
} from "../src/shared/protocol.js";
import type { ClientView } from "../src/shared/views.js";
import demoGame from "../games/demo.json" with { type: "json" };

let server: Server;
let port: number;
/** Every client opened during a test, so teardown can't leave a socket behind. */
let openClients: TestClient[] = [];

beforeEach(async () => {
  server = createServer();
  attachGameServer(server, 0);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
  openClients = [];
});

afterEach(async () => {
  for (const client of openClients) client.close();
  openClients = [];
  // `close()` alone waits on live connections forever; drop them explicitly.
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A test client that records every view and event the server pushes it. */
class TestClient {
  private socket!: WebSocket;
  views: ClientView[] = [];
  events: string[] = [];
  errors: string[] = [];
  playerId: string | null = null;

  async open(): Promise<void> {
    openClients.push(this);
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if (message.type === "state") this.views.push(message.view);
      if (message.type === "event") this.events.push(message.event.kind);
      if (message.type === "error") this.errors.push(message.message);
      if (message.type === "welcome") this.playerId = message.playerId;
    });
    await new Promise<void>((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", reject);
    });
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  get view(): ClientView {
    const latest = this.views.at(-1);
    if (!latest) throw new Error("client has received no state yet");
    return latest;
  }

  close(): void {
    this.socket.close();
  }
}

/** Let the server work through its queue (and, where asked, a timer). */
const settle = (ms = 30): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calling for buzzers now runs a short three-count first, so tests skip it
 * rather than sleeping through it.
 */
function openBuzzers(host: TestClient): void {
  host.send({ type: "host", action: { type: "openBuzzers" } });
  host.send({ type: "host", action: { type: "openBuzzersNow" } });
}

async function setUpGame(): Promise<{
  board: TestClient;
  host: TestClient;
  phone: TestClient;
}> {
  const board = new TestClient();
  const host = new TestClient();
  const phone = new TestClient();

  await Promise.all([board.open(), host.open(), phone.open()]);
  board.send({ type: "hello", surface: "board" });
  host.send({ type: "hello", surface: "host" });
  phone.send({ type: "hello", surface: "buzz", name: "Priya" });
  await settle();

  host.send({
    type: "host",
    action: { type: "loadGame", file: demoGame as never },
  });
  await settle();
  host.send({ type: "host", action: { type: "startGame" } });
  host.send({ type: "host", action: { type: "advanceIntro" } });
  host.send({ type: "host", action: { type: "skipReveal" } });
  await settle();

  return { board, host, phone };
}

describe("connecting", () => {
  it("gives every surface a view of the room", async () => {
    const { board, host, phone } = await setUpGame();
    expect(board.view.phase).toBe("board");
    expect(host.view.phase).toBe("board");
    expect(phone.view.phase).toBe("board");
    expect(phone.view.me?.name).toBe("Priya");
  });

  it("hands a phone a stable id it can rejoin with", async () => {
    const { phone } = await setUpGame();
    const originalId = phone.playerId;
    expect(originalId).toBeTruthy();

    phone.close();
    await settle();

    const returning = new TestClient();
    await returning.open();
    returning.send({ type: "hello", surface: "buzz", playerId: originalId! });
    await settle();

    expect(returning.view.me?.id).toBe(originalId);
    expect(returning.view.me?.name).toBe("Priya");
  });
});

describe("what each surface is allowed to see", () => {
  it("never sends a clue answer to a phone", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();

    expect(phone.view.clue?.answer).toBeUndefined();
    // Not even the clue text - the clue is on the big screen for a reason.
    expect(phone.view.clue?.text).toBe("");
  });

  it("keeps the entire answer key off the wire for players", async () => {
    const { board, phone } = await setUpGame();
    // The blunt version of the check: the demo's answers must not appear
    // anywhere in anything a player's device has ever been sent.
    const everythingPhoneSaw = JSON.stringify(phone.views);
    const everythingBoardSaw = JSON.stringify(board.views);
    for (const answer of ["Madagascar", "What is Paris?", "Who is Juliet?"]) {
      expect(everythingPhoneSaw).not.toContain(answer);
      expect(everythingBoardSaw).not.toContain(answer);
    }
  });

  it("gives the host the answer immediately", async () => {
    const { host } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();

    expect(host.view.clue?.answer).toBe("What is Paris?");
    // And the whole board, so the minimap can flag the Daily Doubles.
    expect(host.view.board?.categories[2]?.tiles[4]?.dailyDouble).toBe(true);
  });

  it("shows the board the answer only once it is revealed", async () => {
    const { board, host } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();
    expect(board.view.clue?.answer).toBeUndefined();

    host.send({ type: "host", action: { type: "revealAnswer" } });
    await settle();
    expect(board.view.clue?.answer).toBe("What is Paris?");
  });

  it("hides the Daily Double clue from the players who have to wager on it", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();
    host.send({ type: "host", action: { type: "closeBuyIn" } });
    await settle();

    expect(host.view.phase).toBe("dailyDoubleWager");
    expect(phone.view.me?.wagerPrompt).toBeDefined();
    expect(phone.view.clue?.text).toBe("");
    // The board is in the same room as the field, so it is held back too.
    expect(phone.view.written?.text).toBeUndefined();
  });
});

describe("who may pick a clue", () => {
  /*
   * The pick moved off the host's screen and onto the phone of whoever holds
   * the board, which makes this the one client message worth being strict
   * about: it steals a turn rather than merely misreporting one.
   */
  it("takes a pick from the phone that holds the board", async () => {
    const { host, phone } = await setUpGame();
    host.send({
      type: "host",
      action: { type: "adjustScore", playerId: phone.playerId!, delta: 0 },
    });
    // Give this phone the board, the way winning a clue would.
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(250);
    host.send({ type: "host", action: { type: "judge", correct: true } });
    host.send({ type: "host", action: { type: "backToBoard" } });
    await settle();

    expect(phone.view.me?.hasControl).toBe(true);
    expect(phone.view.phase).toBe("board");
    // And the board is on the phone to pick from - names and values, never a
    // clue or an answer.
    expect(phone.view.board?.categories.length).toBeGreaterThan(0);
    expect(phone.view.board?.categories[0]?.tiles[0]).not.toHaveProperty(
      "clue",
    );

    phone.send({ type: "pickClue", clueId: "r0c0q1" });
    await settle();
    expect(host.view.phase).toBe("clue");
    expect(host.view.clue?.id).toBe("r0c0q1");
  });

  it("refuses a pick from a phone that does not hold the board", async () => {
    const { host, phone } = await setUpGame();
    const other = new TestClient();
    await other.open();
    other.send({ type: "hello", surface: "buzz", name: "Ivan" });
    await settle();

    host.send({
      type: "host",
      action: {
        type: "renamePlayer",
        playerId: phone.playerId!,
        name: "Priya",
      },
    });
    await settle();
    expect(host.view.phase).toBe("board");
    expect(other.view.me?.hasControl).toBe(false);

    other.send({ type: "pickClue", clueId: "r0c0q0" });
    await settle();
    // Nothing happened, and nothing was said - a stray tap is not an error.
    expect(host.view.phase).toBe("board");
    expect(other.errors).toEqual([]);
  });
});

describe("the clock on choosing a square", () => {
  /*
   * The pick sits on a player's phone, so the night can stop because somebody
   * put theirs down. Running out picks for them - a nudge, not a forfeit.
   */
  it("rolls the board on when a player runs out of time", async () => {
    const { host, phone } = await setUpGame();
    // A second phone, so there is somebody to roll on to.
    const other = new TestClient();
    await other.open();
    other.send({ type: "hello", surface: "buzz", name: "Ivan" });
    await settle();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(250);
    host.send({ type: "host", action: { type: "judge", correct: true } });
    host.send({ type: "host", action: { type: "backToBoard" } });
    await settle();

    expect(host.view.phase).toBe("board");
    expect(phone.view.me?.hasControl).toBe(true);
    // Every surface counts down against the same instant.
    const due = host.view.pickDueAt;
    expect(due).not.toBeNull();
    expect(phone.view.pickDueAt).toBe(due);
    expect(due! - Date.now()).toBeGreaterThan(8_000);

    // Sit on their hands for the whole window.
    const heldIt = phone.playerId;
    await settle(PICK_WINDOW_MS + 400);

    // Rolled on to somebody else rather than a square being chosen for them.
    expect(host.view.phase).toBe("board");
    const holder = host.view.players.find((player) => player.hasControl);
    expect(holder?.id).not.toBe(heldIt);
    // With a clock of their own, not the remains of the last one.
    expect(host.view.pickDueAt! - Date.now()).toBeGreaterThan(8_000);
    // Comfortably past the window itself: this test sits out a whole one.
  }, PICK_WINDOW_MS + 10_000);

  /*
   * The room draws a first picker when the game starts, so the clock is running
   * from the very first square rather than only after somebody has won one.
   */
  it("is already running on the opening pick", async () => {
    const { host } = await setUpGame();
    expect(host.view.players.some((player) => player.hasControl)).toBe(true);
    expect(host.view.pickDueAt).not.toBeNull();
  });
});

describe("the writing clock's sting", () => {
  /*
   * The reveal starts by itself when the last response lands, which is not the
   * route that used to clear this timer - so it outlived the writing phase and
   * fired "time up" over the top of the reveal. The room got told it had run
   * out of time after everybody had already answered.
   */
  it("starts the reveal on the last answer without a sting", async () => {
    const { board, host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();
    host.send({ type: "host", action: { type: "openBuzzersNow" } });
    await settle();
    host.send({ type: "host", action: { type: "closeBuyIn" } });
    await settle();
    phone.send({ type: "submitWager", amount: 100 });
    await settle();
    host.send({ type: "host", action: { type: "revealWrittenClue" } });
    host.send({ type: "host", action: { type: "startWriting" } });
    await settle();

    board.events.length = 0;
    // The only player writes, which starts the reveal on its own.
    phone.send({ type: "submitWrittenResponse", response: "What is Zagreb?" });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleReveal");

    // Nothing fires as the reveal begins. This does *not* reach the original
    // deadline - that is twenty-five seconds away, and waiting it out would put
    // half a minute on every CI run - so it catches an immediate sting but not
    // a stale timer. The clear itself is one line in `afterTransition`, keyed
    // on leaving the writing phase rather than on the route taken out of it.
    await settle(1_500);
    expect(board.events).not.toContain("timeUp");
  }, 20_000);
});

describe("permissions", () => {
  it("refuses host intents from a phone", async () => {
    const { host, phone } = await setUpGame();
    phone.send({ type: "host", action: { type: "resetGame" } });
    await settle();

    expect(phone.errors.join()).toMatch(/Only the host/);
    expect(host.view.phase).toBe("board"); // nothing happened
  });

  it("rejects a malformed game file with a message naming the problem", async () => {
    const host = new TestClient();
    await host.open();
    host.send({ type: "hello", surface: "host" });
    await settle();

    host.send({
      type: "host",
      action: { type: "loadGame", file: { title: "Broken" } as never },
    });
    await settle();

    expect(host.errors.join()).toMatch(/rounds/);
    expect(host.view.hasGame).toBe(false);
  });

  it("survives a garbage message without dropping the room", async () => {
    const { host } = await setUpGame();
    host.send("not json" as never);
    await settle();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();
    expect(host.view.phase).toBe("clue");
  });
});

describe("buzzing over the wire", () => {
  it("runs a clue from pick to score", async () => {
    const { board, host, phone } = await setUpGame();

    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();
    expect(phone.view.me?.canBuzz).toBe(true);

    phone.send({ type: "buzz", pressedAt: Date.now() });
    // Past the grace window, so the server has picked a winner.
    await settle(220);

    expect(host.view.players[0]?.isAnswering).toBe(true);
    expect(phone.view.me?.isAnswering).toBe(true);
    expect(board.events).toContain("buzz");

    host.send({ type: "host", action: { type: "judge", correct: true } });
    await settle();

    expect(phone.view.me?.score).toBe(200);
    expect(board.view.players[0]?.score).toBe(200);
  });

  it("ignores an early buzz silently, making no sound over the host", async () => {
    const { board, host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();

    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle();

    // The button i- inert before the buzzers are live: no penalty and, above
    // all, no cue - an early press used to buzz aloud while the host was still
    // reading the clue.
    expect(phone.events).not.toContain("lockout");
    expect(board.events).not.toContain("lockout");
    expect(phone.view.me?.isAnswering).toBe(false);
    expect(phone.view.me?.lockedOut).toBe(false);

    // And it costs the player nothing: once the buzzers open they win it.
    openBuzzers(host);
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(220);
    expect(phone.view.me?.isAnswering).toBe(true);
  });

  it("stays silent for a buzz during the count-in", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    // Call for buzzers but let the count-in run rather than skipping it.
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();

    expect(phone.view.buzzArming).toBe(true);
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle();

    expect(phone.events).not.toContain("lockout");
    expect(phone.view.me?.isAnswering).toBe(false);
  });

  /*
   * The handicap, enforced at the wire.
   *
   * The phone holds itself to the same rule and shows the player the count, so
   * in a real game this branch never fires. It is here for the client that has
   * been edited to skip that part.
   */
  it("holds back a buzz from a phone that spent the count-in pressing", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();
    expect(phone.view.buzzArming).toBe(true);

    // Hammer the button through the count-in. Six presses inside the forgive
    // window is a quarter second each, capped.
    for (let i = 0; i < 8; i += 1) phone.send({ type: "earlyBuzz", pressedAt: Date.now() });
    await settle();

    host.send({ type: "host", action: { type: "openBuzzersNow" } });
    await settle();

    // A press the instant the buzzers go live no longer counts for anything.
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(220);
    expect(phone.view.me?.isAnswering).toBe(false);

    // But the clue is not lost - once the handicap is served, the buzzer works
    // exactly as it always did. Nobody is ever removed from the clue.
    await settle(MAX_EARLY_PENALTY_MS);
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(220);
    expect(phone.view.me?.isAnswering).toBe(true);
  });

  it("charges nothing to a phone that pressed early just once", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();

    // One press during the count-in is eagerness, and costs nothing.
    phone.send({ type: "earlyBuzz", pressedAt: Date.now() });
    await settle();

    host.send({ type: "host", action: { type: "openBuzzersNow" } });
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(220);
    expect(phone.view.me?.isAnswering).toBe(true);
  });

  it("will not accept a buzz claiming to predate the buzzers opening", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();

    // A phone with a skewed (or doctored) clock claiming an impossible time.
    phone.send({ type: "buzz", pressedAt: Date.now() - 60_000 });
    await settle(220);

    const me = host.view.players.find((player) => player.name === "Priya");
    expect(me?.isAnswering).toBe(true);
    // Clamped to the window that has actually elapsed, not 60 seconds early.
    expect(me?.buzzDeltaMs).toBe(0);
  });

  it("times out a clue nobody rings in on", async () => {
    const { board, host } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    // Wait out the full buzz window.
    await settle(BUZZ_WINDOW_MS + 500);

    expect(host.view.phase).toBe("clueResolved");
    expect(board.view.clue?.answer).toBe("What is Paris?");
  }, 20_000);
});

describe("a phone dropping out", () => {
  it("keeps the seat and the score", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(220);
    host.send({ type: "host", action: { type: "judge", correct: true } });
    await settle();

    phone.close();
    await settle(60);

    const seat = host.view.players.find((player) => player.name === "Priya");
    expect(seat).toBeDefined();
    expect(seat?.score).toBe(200);
    expect(seat?.connected).toBe(false);
  });
});

describe("the category showcase", () => {
  it("walks the categories one at a time before opening the board", async () => {
    const host = new TestClient();
    const board = new TestClient();
    await Promise.all([host.open(), board.open()]);
    host.send({ type: "hello", surface: "host" });
    board.send({ type: "hello", surface: "board" });
    await settle();

    host.send({
      type: "host",
      action: { type: "loadGame", file: demoGame as never },
    });
    await settle();
    host.send({ type: "host", action: { type: "startGame" } });
    await settle();
    expect(host.view.phase).toBe("intro");

    host.send({ type: "host", action: { type: "advanceIntro" } });
    await settle();
    expect(host.view.phase).toBe("categoryReveal");
    expect(host.view.categoryRevealIndex).toBe(0);

    // The board is shown the same position, so it can light the right column.
    expect(board.view.categoryRevealIndex).toBe(0);

    const categories = host.view.board?.categories.length ?? 0;
    expect(categories).toBe(6);

    for (let i = 1; i < categories; i += 1) {
      host.send({ type: "host", action: { type: "advanceIntro" } });
      await settle();
      expect(host.view.phase, `after ${i} advances`).toBe("categoryReveal");
      expect(host.view.categoryRevealIndex).toBe(i);
    }

    host.send({ type: "host", action: { type: "advanceIntro" } });
    await settle();
    expect(host.view.phase).toBe("board");
  });

  it("lets the host skip the showcase entirely", async () => {
    const host = new TestClient();
    await host.open();
    host.send({ type: "hello", surface: "host" });
    await settle();
    host.send({
      type: "host",
      action: { type: "loadGame", file: demoGame as never },
    });
    await settle();
    host.send({ type: "host", action: { type: "startGame" } });
    host.send({ type: "host", action: { type: "skipReveal" } });
    await settle();

    expect(host.view.phase).toBe("board");
  });
});

describe("test mode", () => {
  async function startTestMode(): Promise<{
    host: TestClient;
    board: TestClient;
  }> {
    const host = new TestClient();
    const board = new TestClient();
    await Promise.all([host.open(), board.open()]);
    host.send({ type: "hello", surface: "host" });
    board.send({ type: "hello", surface: "board" });
    await settle();

    host.send({
      type: "host",
      action: { type: "startTestMode", players: 4 },
    });
    await settle();
    return { host, board };
  }

  it("fills the room with simulated players and the demo board", async () => {
    const { host } = await startTestMode();
    expect(host.view.testMode).toBe(true);
    expect(host.view.players).toHaveLength(4);
    expect(host.view.hasGame).toBe(true);
    expect(host.view.players.every((player) => player.isBot)).toBe(true);
  });

  /** Everyone can see it is a test - a bot room must never look like a game. */
  it("tells the board it is a test", async () => {
    const { board } = await startTestMode();
    expect(board.view.testMode).toBe(true);
  });

  it("takes the bots back out again", async () => {
    const { host } = await startTestMode();
    host.send({ type: "host", action: { type: "stopTestMode" } });
    await settle();

    expect(host.view.testMode).toBe(false);
    expect(host.view.players).toHaveLength(0);
  });

  /**
   * The point of the whole feature: a host alone can get to a resolved clue.
   * The bots go through the same buzz arbitration a phone does, so this also
   * proves the race still works end to end.
   */
  it("lets a host alone run a clue from pick to ruling", async () => {
    const { host } = await startTestMode();
    host.send({ type: "host", action: { type: "startGame" } });
    host.send({ type: "host", action: { type: "skipReveal" } });
    await settle();
    expect(host.view.phase).toBe("board");

    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    openBuzzers(host);
    // Long enough for the slowest bot reaction plus the grace window.
    await settle(1_600);

    const answering = host.view.players.find((player) => player.isAnswering);
    expect(answering, "no simulated player rang in").toBeDefined();

    host.send({ type: "host", action: { type: "judge", correct: true } });
    await settle();

    const scored = host.view.players.find(
      (player) => player.id === answering?.id,
    );
    expect(scored?.score).toBe(200);
    expect(host.view.phase).toBe("clueResolved");
  }, 15_000);

  it("wagers on a Daily Double without a human touching a phone", async () => {
    const { host } = await startTestMode();
    host.send({ type: "host", action: { type: "startGame" } });
    host.send({ type: "host", action: { type: "skipReveal" } });
    await settle();

    // r0c2q4 is the demo's first-round Daily Double, which opens for buy-ins.
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleBuzz");

    // Give the bots a moment to ring in, then take the field as it stands.
    await settle(1_500);
    host.send({ type: "host", action: { type: "closeBuyIn" } });
    await settle(2_500);

    expect(host.view.phase).toBe("dailyDoubleWager");
    const wagered = host.view.players.filter((player) => player.hasWagered);
    expect(wagered.length, "no simulated wager arrived").toBeGreaterThan(0);

    // Everybody who bought in wagered, so the clue can go out.
    host.send({ type: "host", action: { type: "revealWrittenClue" } });
    host.send({ type: "host", action: { type: "startWriting" } });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleClue");
  }, 15_000);
});

describe("a Daily Double, over the wire", () => {
  /*
   * The whole round, on real sockets: buy in, wager blind, write, reveal.
   *
   * Worth driving end to end rather than through the reducer alone, because the
   * beats are split across the reducer, the room's timers and three different
   * projections - and the thing that broke before was never the rule, it was a
   * clock that never started or an answer that reached a screen too early.
   */
  it("runs from buy-in to the correct response", async () => {
    const { board, host, phone } = await setUpGame();

    // r0c2q4 is the demo's first-round Daily Double.
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();

    // Uncovered, and counting the room in before the buy-in opens. Whoever
    // picked the square is already in without pressing anything.
    expect(host.view.phase).toBe("dailyDoubleBuzz");
    expect(host.view.buzzArming).toBe(true);
    expect(phone.view.me?.inWrittenRound).toBe(true);

    // Skip the three-count rather than sleeping through it.
    host.send({ type: "host", action: { type: "openBuzzersNow" } });
    await settle();
    expect(host.view.buzzersOpen).toBe(true);

    host.send({ type: "host", action: { type: "closeBuyIn" } });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleWager");
    expect(phone.view.me?.wagerPrompt?.label).toBe("Daily Double");

    phone.send({ type: "submitWager", amount: 400 });
    await settle();
    // Still nothing to answer: the clue is not out until every wager is in.
    expect(host.view.phase).toBe("dailyDoubleWager");

    const before = Date.now();
    host.send({ type: "host", action: { type: "revealWrittenClue" } });
    host.send({ type: "host", action: { type: "startWriting" } });
    await settle();

    expect(host.view.phase).toBe("dailyDoubleClue");
    // The phone gets the clue here - the player has to type against it, and
    // looking up at a television for thirty seconds to read it is worse.
    expect(phone.view.written?.text).toBeTruthy();
    const due = host.view.finalDueAt;
    expect(due, "no writing clock was started").not.toBeNull();
    // The window any other clue gets, not Final's thirty seconds.
    expect(due! - before).toBeGreaterThan(20_000);
    expect(due! - before).toBeLessThanOrEqual(26_000);
    // Every surface counts down against the same instant.
    expect(board.view.finalDueAt).toBe(due);
    expect(phone.view.finalDueAt).toBe(due);

    phone.send({ type: "submitWrittenResponse", response: "What is Zagreb?" });
    await settle();
    expect(host.view.players[0]?.hasResponded).toBe(true);

    host.send({ type: "host", action: { type: "beginWrittenReveal" } });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleReveal");
    // The correct response is up so the room can judge along, and so is what
    // the player actually wrote.
    expect(board.view.written?.answer).toBeTruthy();
    expect(
      board.view.players.find((player) => player.name === "Priya")
        ?.finalResponse,
    ).toBe("What is Zagreb?");

    host.send({
      type: "host",
      action: { type: "judgeWritten", correct: true },
    });
    await settle();

    expect(board.view.written?.answerShown).toBe(true);
    expect(host.view.players[0]?.score).toBe(400);

    // One click back to the board: the answer was just on screen, so there is
    // no second screen showing it again to click past.
    host.send({ type: "host", action: { type: "finishWrittenReveal" } });
    await settle();
    expect(host.view.phase).toBe("board");
    expect(host.view.board?.categories[2]?.tiles[4]?.played).toBe(true);
  });

  it("never sends the answer to a phone, at any point in the round", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();

    const seen: string[] = [];
    let answerSeen = "";
    const record = () => {
      seen.push(JSON.stringify(phone.view));
      answerSeen =
        host.view.written?.answer ?? host.view.clue?.answer ?? answerSeen;
    };

    for (const action of [
      { type: "closeBuyIn" },
      { type: "revealWrittenClue" },
      { type: "startWriting" },
      { type: "beginWrittenReveal" },
      { type: "judgeWritten", correct: false },
      { type: "finishWrittenReveal" },
    ] as const) {
      record();
      if (host.view.phase === "dailyDoubleWager")
        phone.send({ type: "submitWager", amount: 100 });
      await settle();
      host.send({ type: "host", action });
      await settle();
    }
    record();

    // Grab it from the host before the round ends and the clue goes away.
    const answer = answerSeen;
    expect(answer, "the host never had an answer to leak").toBeTruthy();
    for (const payload of seen) expect(payload).not.toContain(answer);
  });
});

/**
 * Auto mode, over the wire.
 *
 * `server/auto.test.ts` pins down the pacing policy; this proves the room
 * actually runs it - that the timers fire, that a step reaches the reducer, and
 * that the two things auto mode must never do to a host still hold.
 */
describe("auto mode", () => {
  /*
   * The three things auto mode never does for the host: pick a square, open
   * the buzzers, rule on an answer. This is the middle one - it waits, however
   * long the host takes over the sentence.
   */
  it("leaves opening the buzzers to the host, however long they read for", async () => {
    const { host } = await setUpGame();
    host.send({ type: "host", action: { type: "setAutoMode", on: true } });
    await settle();
    expect(host.view.autoMode).toBe(true);

    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle(6_000);
    expect(host.view.buzzArming).toBe(false);
    expect(host.view.buzzersOpen).toBe(false);

    // And when they do, the rest of the clue runs itself.
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle(BUZZ_ARM_MS + 300);
    expect(host.view.buzzersOpen).toBe(true);
  }, 20_000);

  /** The one thing it must never do: click past the host's ruling. */
  it("stops and waits when somebody is on the hook", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "setAutoMode", on: true } });
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();
    openBuzzers(host);
    await settle();

    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(300);
    expect(host.view.players[0]?.isAnswering).toBe(true);

    // Well past every beat in the file. Still waiting on a human.
    await settle(9_000);
    expect(host.view.phase).toBe("clue");
    expect(host.view.players[0]?.isAnswering).toBe(true);
  }, 20_000);

  it("returns to the board on its own once the host has ruled", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "setAutoMode", on: true } });
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();
    openBuzzers(host);
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(300);

    host.send({ type: "host", action: { type: "judge", correct: true } });
    await settle();
    expect(host.view.phase).toBe("clueResolved");

    await settle(5_400);
    expect(host.view.phase).toBe("board");
  }, 20_000);

  it("gives the pacing straight back when it is switched off", async () => {
    const { host } = await setUpGame();
    host.send({ type: "host", action: { type: "setAutoMode", on: true } });
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c0q0" } });
    await settle();
    host.send({ type: "host", action: { type: "setAutoMode", on: false } });
    await settle();
    expect(host.view.autoMode).toBe(false);

    // Long past the reading time: without auto mode nothing moves by itself.
    await settle(6_000);
    expect(host.view.buzzArming).toBe(false);
    expect(host.view.buzzersOpen).toBe(false);
  }, 20_000);
});

/**
 * A socket is whichever surface it first said it was.
 *
 * `hello` repeats on every reconnect, so it has to be idempotent - but it was
 * also the only thing that set the surface, unchecked. A phone that had already
 * joined as a player could send a second `hello` claiming `host`, keep its
 * seat, and start receiving the host projection: the text and the correct
 * response for every clue on the board. That is precisely what `views.ts`
 * exists to withhold from the device in a player's hand.
 */
describe("a surface cannot promote itself", () => {
  it("refuses a seated phone that asks to become the host", async () => {
    const { host, phone } = await setUpGame();
    host.send({
      type: "host",
      action: { type: "pickClue", clueId: "r0c0q0" },
    });
    await settle();
    // A phone sees that a clue exists; it never sees the answer to it.
    expect(phone.view.clue?.answer).toBeUndefined();
    expect(host.view.clue?.answer).toBeTruthy();
    const secret = host.view.clue!.answer!;

    phone.send({ type: "hello", surface: "host" });
    await settle();

    expect(phone.view.surface).toBe("buzz");
    expect(phone.view.clue?.answer).toBeUndefined();
    // Nothing anywhere in what that socket was sent carries the answer key.
    expect(JSON.stringify(phone.view)).not.toContain(secret);
  });

  it("still lets a phone re-announce itself on a reconnect", async () => {
    const { phone } = await setUpGame();
    const id = phone.view.me?.id;
    expect(id).toBeTruthy();

    phone.send({ type: "hello", surface: "buzz", playerId: id! });
    await settle();
    expect(phone.view.me?.id).toBe(id);
    expect(phone.view.me?.name).toBe("Priya");
  });
});

/**
 * A double-click must not disarm the room.
 *
 * The host actions that reach for a fresh board used to clear every timer and
 * then dispatch. The second of two quick clicks is rejected by the reducer as
 * out of phase, so nothing re-armed - and the pick clock counted down on every
 * screen with no timer behind it. It reached zero, the board never passed, and
 * the night stopped on the exact failure the pick clock exists to prevent.
 */
describe("clicking a control twice", () => {
  it("leaves the pick clock still able to pass the board", async () => {
    const { host, phone } = await setUpGame();
    // A second player, so there is somebody for the board to be rolled on to.
    const other = new TestClient();
    await other.open();
    other.send({ type: "hello", surface: "buzz", name: "Marko" });
    await settle();

    host.send({
      type: "host",
      action: { type: "pickClue", clueId: "r0c0q0" },
    });
    openBuzzers(host);
    await settle(400);
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(400);
    host.send({ type: "host", action: { type: "judge", correct: true } });
    await settle();

    host.send({ type: "host", action: { type: "backToBoard" } });
    host.send({ type: "host", action: { type: "backToBoard" } });
    await settle();

    expect(host.view.phase).toBe("board");
    expect(host.view.pickDueAt).not.toBeNull();

    // The clock is real, not decorative: run it out and the board moves on.
    const before = host.view.players.find((p) => p.hasControl)?.id;
    await settle(PICK_WINDOW_MS + 400);
    const after = host.view.players.find((p) => p.hasControl)?.id;
    expect(after).not.toBe(before);
  }, 30_000);
});

/**
 * The buzz path, where latency is not allowed to decide anything.
 *
 * The whole clock-sync apparatus exists so that a press is scored by when the
 * thumb moved rather than by how close the phone is to the router. Two things
 * were quietly undoing it: the go-signal was delivered by broadcast, so a phone
 * could not even send a press until permission arrived over the same wifi being
 * measured; and the count-in timer trusted a raw delay rather than the absolute
 * instant every screen was counting down to, so the server flipped late and
 * every fast reaction clamped to zero, where a stable sort broke the tie by
 * packet arrival order.
 */
describe("the instant the buzzers open", () => {
  it("measures the press from that instant, not from the late flip", async () => {
    const { host, phone } = await setUpGame();
    host.send({
      type: "host",
      action: { type: "pickClue", clueId: "r0c0q0" },
    });
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();
    const opensAt = phone.view.buzzOpensAt!;

    // Wait out the count-in and comfortably past the offset being claimed -
    // a press "from the future" is clamped to however much time has actually
    // elapsed, which is correct and would mask what this is measuring.
    await settle(BUZZ_ARM_MS + 700);
    phone.send({ type: "buzz", pressedAt: opensAt + 300 });
    await settle(600);

    const me = phone.view.buzzRace.find(
      (entry) => entry.playerId === phone.view.me?.id,
    );
    expect(me).toBeTruthy();
    /*
     * The offset is the press measured from the scheduled open. Timer lateness
     * used to be subtracted from it, which is how genuinely fast reactions all
     * ended up clamped to a shared zero.
     */
    expect(me!.offsetMs).toBeGreaterThan(250);
    expect(me!.offsetMs).toBeLessThan(360);
  }, 15_000);
});

/**
 * Wifi latency must not decide a race. This is the property the whole design
 * exists for, so it is asserted directly rather than inferred.
 *
 * The setup is the unfair one: the player with the *worse* connection has the
 * *better* reaction. Their press is stamped earlier on the shared clock but
 * their packet arrives second. They must still win.
 */
describe("latency does not decide the race", () => {
  it("gives the clue to the earlier press, not the earlier packet", async () => {
    const { host, phone } = await setUpGame();
    const slow = new TestClient();
    await slow.open();
    slow.send({ type: "hello", surface: "buzz", name: "Marko" });
    await settle();

    host.send({
      type: "host",
      action: { type: "pickClue", clueId: "r0c0q0" },
    });
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();
    const opensAt = phone.view.buzzOpensAt!;
    await settle(BUZZ_ARM_MS + 700);

    // Marko's thumb moved at +180ms; Priya's at +260ms. Marko's packet is the
    // one that arrives second, which is the whole point.
    phone.send({ type: "buzz", pressedAt: opensAt + 260 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    slow.send({ type: "buzz", pressedAt: opensAt + 180 });
    await settle(600);

    const answering = host.view.players.find((p) => p.isAnswering);
    expect(answering?.name).toBe("Marko");

    // And the room is shown the true order, fastest thumb first.
    expect(host.view.buzzRace.map((entry) => entry.name)).toEqual([
      "Marko",
      "Priya",
    ]);
  }, 15_000);

  /*
   * The count-in is the other half of it. A phone arms itself against
   * `buzzOpensAt` rather than waiting to be told the buzzers are open - so a
   * press landing before the "open" broadcast could possibly have reached it
   * is still a legitimate press, not an early one.
   */
  it("does not require the open broadcast to have arrived first", async () => {
    const { host, phone } = await setUpGame();
    host.send({
      type: "host",
      action: { type: "pickClue", clueId: "r0c0q0" },
    });
    host.send({ type: "host", action: { type: "openBuzzers" } });
    await settle();

    const opensAt = phone.view.buzzOpensAt!;
    // Still counting in as far as this phone has been told.
    expect(phone.view.buzzersOpen).toBe(false);
    expect(phone.view.me?.canBuzz).toBe(false);

    // A press claimed from the future must not end the count-in for the room.
    phone.send({ type: "buzz", pressedAt: opensAt + 1 });
    await settle(200);
    expect(phone.view.buzzersOpen).toBe(false);
    expect(phone.view.me?.isAnswering).toBe(false);

    // Once the instant genuinely arrives, a press stamped on it is credited as
    // a reaction of nearly nothing rather than rejected as early.
    await settle(BUZZ_ARM_MS + 400);
    phone.send({ type: "buzz", pressedAt: opensAt });
    await settle(600);

    expect(phone.view.me?.isAnswering).toBe(true);
    expect(phone.view.buzzRace[0]?.offsetMs).toBeLessThan(30);
  }, 20_000);
});

/**
 * Buying into a Daily Double, at the instant the count-in ends.
 *
 * The buy-in arms with the same three-count a clue gets, and a phone that taps
 * the moment its own count reaches zero must get in. The press used to be
 * thrown away: the phone only armed itself locally on `phase === "clue"`, so a
 * buy-in still waited for the "buzzers are open" broadcast to arrive, and
 * anything that landed before it came back was knocked away as early.
 *
 * That is what "some players cannot buzz in on Daily Doubles" was. Not who they
 * were and not what they had - just whoever happened to tap on the beat rather
 * than a moment after it.
 */
describe("buying into a Daily Double", () => {
  it("takes a press that lands on the instant the count-in ends", async () => {
    const { host, phone } = await setUpGame();
    const other = new TestClient();
    await other.open();
    other.send({ type: "hello", surface: "buzz", name: "Marko" });
    await settle();

    // r0c2q4 is the demo board's Daily Double.
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();
    expect(host.view.phase).toBe("dailyDoubleBuzz");

    const opensAt = phone.view.buzzOpensAt;
    expect(opensAt).not.toBeNull();
    // Still counting in as far as this phone has been told.
    expect(phone.view.buzzersOpen).toBe(false);

    // Wait out the count-in and press on the beat.
    await settle(BUZZ_ARM_MS + 300);
    other.send({ type: "buzz", pressedAt: opensAt! });
    await settle(300);

    const marko = host.view.players.find((player) => player.name === "Marko");
    expect(marko).toBeTruthy();
    expect(host.view.written?.revealOrder).toContain(marko!.id);
  }, 20_000);

  /* And the player who uncovered it is in without pressing anything. */
  it("seeds whoever found the square", async () => {
    const { host, phone } = await setUpGame();
    host.send({ type: "host", action: { type: "pickClue", clueId: "r0c2q4" } });
    await settle();
    expect(host.view.written?.revealOrder).toContain(phone.view.me!.id);
    expect(phone.view.me?.canBuzz).toBe(false);
  });
});
