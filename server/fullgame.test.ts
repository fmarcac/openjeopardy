/**
 * A whole night, over real sockets, start to finish.
 *
 * Every other suite tests one rule, one timer or one screen. This one asks the
 * only question that matters on the evening: can a game actually be played from
 * the lobby to the podium without getting stuck? It drives the host the way a
 * person does - through `{type: "host", action}` messages, the same door the
 * cockpit's buttons use - and the players through the same messages a phone
 * sends, so nothing here can pass by reaching into the reducer directly.
 *
 * It plays both boards to exhaustion, takes a clue on the buzzer, gets one
 * wrong so the queue has to hand it on, plays a real Daily Double as a written
 * round, and finishes Final Jeopardy! card by card. If a control stops working
 * or a phase stops having a way out, this is where it shows up.
 */

import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { attachGameServer } from "./attach.js";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol.js";
import type { ClientView } from "../src/shared/views.js";
import type { HostAction } from "../src/shared/protocol.js";
import demoGame from "../games/demo.json" with { type: "json" };

let server: Server;
let port: number;
const open: Client[] = [];

class Client {
  private socket!: WebSocket;
  views: ClientView[] = [];
  events: string[] = [];
  errors: string[] = [];

  async connect(): Promise<void> {
    open.push(this);
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if (message.type === "state") this.views.push(message.view);
      if (message.type === "event") this.events.push(message.event.kind);
      if (message.type === "error") this.errors.push(message.message);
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
    if (!latest) throw new Error("no state received");
    return latest;
  }

  close(): void {
    this.socket.close();
  }
}

const settle = (ms = 25): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until every client has actually been sent a view.
 *
 * A fixed `settle()` is enough once a game is running, but the very first push
 * races the handshake - and this file shares a machine with a suite that drives
 * real sockets and real timers for twenty seconds, so the first one can arrive
 * well outside any sensible fixed wait.
 */
async function ready(clients: Client[]): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (clients.every((client) => client.views.length > 0)) return;
    await settle(20);
  }
  throw new Error("clients never received a view");
}

beforeEach(async () => {
  server = createServer();
  attachGameServer(server, 0);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});

afterEach(async () => {
  for (const client of open.splice(0)) client.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("a whole game", () => {
  it("plays from the lobby to the podium without getting stuck", async () => {
    const board = new Client();
    const host = new Client();
    const phones = [new Client(), new Client(), new Client()];
    await Promise.all(
      [board, host, ...phones].map((client) => client.connect()),
    );

    const act = (action: HostAction) => host.send({ type: "host", action });

    board.send({ type: "hello", surface: "board" });
    host.send({ type: "hello", surface: "host" });
    const names = ["Ana", "Bartol", "Petra"];
    phones.forEach((phone, index) =>
      phone.send({ type: "hello", surface: "buzz", name: names[index]! }),
    );
    await ready([board, host, ...phones]);

    expect(host.view.players).toHaveLength(3);
    expect(board.view.phase).toBe("lobby");

    // --- The opening -------------------------------------------------------
    act({ type: "loadGame", file: demoGame as never });
    await settle();
    act({ type: "startGame" });
    await settle();
    expect(host.view.phase).toBe("intro");

    act({ type: "advanceIntro" });
    await settle();
    expect(host.view.phase).toBe("categoryReveal");

    // Walk the showcase one category at a time, the way the host reads them.
    for (let i = 0; i < 6; i += 1) {
      act({ type: "advanceIntro" });
      await settle();
    }
    expect(host.view.phase).toBe("board");
    expect(host.view.players.some((player) => player.hasControl)).toBe(true);

    /** Whoever holds the board, as a phone that can pick from it. */
    const holder = (): Client => {
      const id = host.view.players.find((player) => player.hasControl)?.id;
      const index = host.view.players.findIndex((player) => player.id === id);
      return phones[index]!;
    };

    /** Every square left on the board this round, host-side so it sees DDs. */
    const remaining = () =>
      (host.view.board?.categories ?? []).flatMap((category) =>
        category.tiles.filter((tile) => !tile.played),
      );

    // --- Clue one, taken on the buzzer -------------------------------------
    const first = remaining().find((tile) => !tile.dailyDouble)!;
    holder().send({ type: "pickClue", clueId: first.id });
    await settle();
    expect(host.view.phase).toBe("clue");

    act({ type: "openBuzzers" });
    act({ type: "openBuzzersNow" });
    await settle();
    expect(board.view.buzzersOpen).toBe(true);

    phones[0]!.send({ type: "buzz", pressedAt: Date.now() });
    await settle(400);
    const answering = host.view.players.find((player) => player.isAnswering);
    expect(answering?.name).toBe("Ana");

    act({ type: "judge", correct: true });
    await settle();
    expect(host.view.players[0]!.score).toBeGreaterThan(0);
    expect(host.view.phase).toBe("clueResolved");
    act({ type: "backToBoard" });
    await settle();
    expect(host.view.phase).toBe("board");

    // --- Clue two: wrong, then the queue hands it on -----------------------
    const second = remaining().find((tile) => !tile.dailyDouble)!;
    holder().send({ type: "pickClue", clueId: second.id });
    await settle();
    act({ type: "openBuzzers" });
    act({ type: "openBuzzersNow" });
    await settle();

    phones[1]!.send({ type: "buzz", pressedAt: Date.now() });
    await settle(60);
    // Petra rings in behind Bartol - late, but the clue falls to her if he misses.
    phones[2]!.send({ type: "buzz", pressedAt: Date.now() });
    await settle(400);

    expect(host.view.players.find((p) => p.isAnswering)?.name).toBe("Bartol");
    act({ type: "judge", correct: false });
    await settle();
    expect(host.view.phase).toBe("clue");
    expect(host.view.players.find((p) => p.isAnswering)?.name).toBe("Petra");

    act({ type: "judge", correct: true });
    await settle();
    act({ type: "backToBoard" });
    await settle();

    /** Play a written round through, from the buy-in to the last ruling. */
    const playWritten = async (kind: "dailyDouble" | "final") => {
      if (kind === "dailyDouble") {
        expect(host.view.phase).toBe("dailyDoubleBuzz");
        // Everybody buys in, including whoever is seeded by the pick.
        for (const phone of phones)
          phone.send({ type: "buzz", pressedAt: Date.now() });
        await settle(200);
        act({ type: "closeBuyIn" });
        await settle();
      }
      expect(host.view.phase).toBe(
        kind === "final" ? "finalWager" : "dailyDoubleWager",
      );
      expect(host.view.wagerDueAt).not.toBeNull();

      // Everybody in the field wagers from their own phone.
      const field = host.view.written!.revealOrder;
      for (const id of field) {
        const index = host.view.players.findIndex((p) => p.id === id);
        phones[index]!.send({ type: "submitWager", amount: 100 });
      }
      await settle();
      expect(host.view.players.filter((p) => p.hasWagered).length).toBe(
        field.length,
      );

      act({ type: "revealWrittenClue" });
      await settle();
      // The clue is up and no clock is running: the host is reading it out.
      expect(host.view.finalDueAt).toBeNull();
      expect(board.view.written?.text).toBeTruthy();

      act({ type: "startWriting" });
      await settle();
      expect(host.view.finalDueAt).not.toBeNull();

      for (const id of field) {
        const index = host.view.players.findIndex((p) => p.id === id);
        phones[index]!.send({
          type: "submitWrittenResponse",
          response: `answer from ${names[index]}`,
        });
      }
      await settle(200);
      // The last response starts the reveal by itself, in both modes.
      expect(host.view.phase).toBe(
        kind === "final" ? "finalReveal" : "dailyDoubleReveal",
      );

      for (let i = 0; i < field.length; i += 1) {
        expect(host.view.written?.spotlightPlayerId).toBeTruthy();
        act({ type: "judgeWritten", correct: i === 0 });
        await settle();
      }
      // Everybody ruled on, correct response on the board, nobody spotlit.
      expect(host.view.written?.spotlightPlayerId).toBeNull();
      expect(board.view.written?.answer).toBeTruthy();

      act({ type: "finishWrittenReveal" });
      await settle();
    };

    // --- Clear the first board, playing the Daily Double properly ----------
    // A function call rather than a property read: TypeScript narrows
    // `host.view.phase` from the loop condition and then refuses to compare it
    // with anything else, even though the getter returns fresh state each time.
    const phaseNow = (): string => host.view.phase;

    const clearBoard = async () => {
      let guard = 0;
      while (phaseNow() === "board") {
        if ((guard += 1) > 40) throw new Error("board never cleared");
        const tile = remaining()[0];
        if (!tile) break;
        holder().send({ type: "pickClue", clueId: tile.id });
        await settle();

        if (phaseNow() === "dailyDoubleBuzz") {
          await playWritten("dailyDouble");
          continue;
        }

        expect(host.view.phase).toBe("clue");
        act({ type: "revealAnswer" });
        await settle();
        expect(host.view.phase).toBe("clueResolved");
        act({ type: "backToBoard" });
        await settle();
      }
    };

    await clearBoard();
    expect(host.view.phase).toBe("roundEnd");

    // --- The interval ------------------------------------------------------
    act({ type: "nextRound" });
    await settle();
    expect(host.view.phase).toBe("categoryReveal");
    act({ type: "skipReveal" });
    await settle();
    expect(host.view.phase).toBe("board");
    expect(host.view.roundIndex).toBe(1);

    await clearBoard();
    expect(host.view.phase).toBe("roundEnd");

    // --- Final Jeopardy! ---------------------------------------------------
    act({ type: "startFinal" });
    await settle();
    await playWritten("final");

    expect(host.view.phase).toBe("podium");
    expect(board.view.phase).toBe("podium");

    // Nothing anywhere went wrong on the way, and the phones agree with the
    // room about the final standings.
    for (const client of [board, host, ...phones])
      expect(client.errors).toEqual([]);
    for (const phone of phones) expect(phone.view.phase).toBe("podium");
    expect(host.view.players.map((p) => p.score)).toEqual(
      phones[0]!.view.players.map((p) => p.score),
    );

    // And a phone never saw an answer it should not have.
    for (const phone of phones)
      for (const view of phone.views)
        expect(view.clue?.answer).toBeUndefined();
  }, 120_000);

  /**
   * The same night with the room pacing itself.
   *
   * Auto mode's contract is that the host is asked for exactly three things:
   * pick a square, open the buzzers, rule on what they hear. Everything between
   * those happens on a clock. So this drives only those three and checks the
   * room gets itself from a live board to the next live board unaided - which
   * is the thing that silently stopped working twice before it had a test.
   */
  it("carries itself between beats in auto mode", async () => {
    const host = new Client();
    const phone = new Client();
    await Promise.all([host.connect(), phone.connect()]);
    host.send({ type: "hello", surface: "host" });
    phone.send({ type: "hello", surface: "buzz", name: "Ana" });
    await ready([host, phone]);

    const act = (action: HostAction) => host.send({ type: "host", action });
    act({ type: "loadGame", file: demoGame as never });
    await settle();
    act({ type: "setAutoMode", on: true });
    act({ type: "startGame" });
    await settle();

    // The opening card and the whole category showcase, unattended.
    await settle(9 * 5_000 + 1_500);
    expect(host.view.phase).toBe("board");
    expect(host.view.autoDueAt ?? null).toBeNull();

    const tile = host.view
      .board!.categories.flatMap((category) => category.tiles)
      .find((candidate) => !candidate.played && !candidate.dailyDouble)!;
    phone.send({ type: "pickClue", clueId: tile.id });
    await settle();
    expect(host.view.phase).toBe("clue");

    /*
     * A live clue waits for a human, and must keep waiting. Opening the buzzers
     * used to be on a timer scaled to the length of the clue, which is a guess
     * at reading pace - being wrong either talks over the host or leaves the
     * room sitting there.
     */
    await settle(6_000);
    expect(host.view.phase).toBe("clue");
    expect(host.view.buzzersOpen).toBe(false);

    act({ type: "openBuzzers" });
    act({ type: "openBuzzersNow" });
    await settle();
    phone.send({ type: "buzz", pressedAt: Date.now() });
    await settle(400);
    expect(host.view.players[0]!.isAnswering).toBe(true);

    // A ruling is the host's too. After it, the room takes itself back to the
    // board without anybody pressing Continue.
    act({ type: "judge", correct: true });
    await settle();
    expect(host.view.phase).toBe("clueResolved");

    await settle(6_500);
    expect(host.view.phase).toBe("board");
    expect(host.view.pickDueAt).not.toBeNull();
    expect(host.errors).toEqual([]);
  }, 120_000);

  /** Nobody rings in. The clue has to end by itself and the board come back. */
  it("survives a clue nobody buzzes on", async () => {
    const host = new Client();
    const phone = new Client();
    await Promise.all([host.connect(), phone.connect()]);
    host.send({ type: "hello", surface: "host" });
    phone.send({ type: "hello", surface: "buzz", name: "Ana" });
    await ready([host, phone]);

    const act = (action: HostAction) => host.send({ type: "host", action });
    act({ type: "loadGame", file: demoGame as never });
    await settle();
    act({ type: "startGame" });
    act({ type: "advanceIntro" });
    act({ type: "skipReveal" });
    await settle();

    const tile = host.view
      .board!.categories.flatMap((category) => category.tiles)
      .find((candidate) => !candidate.played && !candidate.dailyDouble)!;
    phone.send({ type: "pickClue", clueId: tile.id });
    await settle();
    act({ type: "openBuzzers" });
    act({ type: "openBuzzersNow" });
    await settle();

    // Ten seconds of silence.
    await settle(10_500);
    expect(host.view.phase).toBe("clueResolved");
    expect(host.view.players[0]!.score).toBe(0);

    act({ type: "backToBoard" });
    await settle();
    expect(host.view.phase).toBe("board");
    expect(host.errors).toEqual([]);
  }, 60_000);
});
