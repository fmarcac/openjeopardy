/**
 * @vitest-environment happy-dom
 *
 * Boot smoke tests: does each surface's entry module actually *run* in a
 * browser?
 *
 * This suite exists because of a real bug. `connect()` reports its status
 * synchronously, which triggers a render, which touched a `let` declared
 * further down the module - a temporal dead zone crash that fired on page load
 * and left every phone stuck on "Connecting…" forever. Node-side tests could
 * never have caught it: they exercise the server, and never execute the client.
 *
 * So these tests import each entry point for real, with a fake socket, and
 * assert that it boots, renders, and survives the state pushes it will actually
 * receive in a game.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServerMessage } from "../shared/protocol.js";
import { initialState, type GameState } from "../shared/rules.js";
import { project, type ClientView } from "../shared/views.js";
import { parseGame } from "../shared/schema.js";
import demoGame from "../../games/demo.json" with { type: "json" };

/** Every socket the module under test opened, so tests can drive them. */
let sockets: FakeSocket[] = [];

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(public url: string) {
    sockets.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  /** Push a server message at the client, the way the real server would. */
  deliver(message: ServerMessage): void {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

function installBrowserStubs(): void {
  sockets = [];
  document.body.innerHTML = '<main id="app"></main>';

  vi.stubGlobal("WebSocket", FakeSocket);
  // Reconnect backoff and the ticker must not run wild inside a test process.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });

  // Audio and haptics are unavailable in the test environment; the modules are
  // expected to degrade rather than throw.
  vi.stubGlobal("AudioContext", undefined);
  if (!window.matchMedia) {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
  }
}

const game = (() => {
  const result = parseGame(demoGame);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.game;
})();

type Mutate = (state: GameState) => GameState;

/** A view of the room for one surface, at whatever point in a game we choose. */
function viewFor(
  surface: "board" | "host" | "buzz",
  playerId: string | null,
  mutate: Mutate = (state) => state,
): ClientView {
  const seated: GameState = {
    ...initialState("TEST"),
    game,
    players: [
      {
        id: "p1",
        name: "Marc",
        score: 1200,
        connected: true,
        kind: "phone",
        colorIndex: 0,
      },
      {
        id: "p2",
        name: "Priya",
        score: 900,
        connected: true,
        kind: "phone",
        colorIndex: 1,
      },
    ],
  };
  return project(mutate(seated), surface, playerId, "http://test.local/buzz");
}

beforeEach(() => {
  installBrowserStubs();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  {
    name: "board",
    entry: () => import("../board/main.js"),
    surface: "board" as const,
    playerId: null,
  },
  {
    name: "host",
    entry: () => import("../host/main.js"),
    surface: "host" as const,
    playerId: null,
  },
  {
    name: "buzz",
    entry: () => import("../buzz/main.js"),
    surface: "buzz" as const,
    playerId: "p1",
  },
])("$name entry point", ({ entry, surface, playerId }) => {
  it("boots without throwing and opens a socket", async () => {
    await entry();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toContain("/ws");
  });

  it("survives the connection opening - the temporal dead zone regression", async () => {
    await entry();
    // `open` makes the client report status synchronously, which renders. This
    // is the exact sequence that used to crash before the first paint.
    expect(() => sockets[0]!.emit("open")).not.toThrow();
    expect(sockets[0]!.sent.length).toBeGreaterThan(0);
  });

  it("renders a lobby, a live clue, and a resolved clue without throwing", async () => {
    await entry();
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface,
      playerId,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });

    const app = document.getElementById("app")!;

    // Every screen the surface can be asked to draw during a real game.
    const screens: [string, Mutate][] = [
      ["lobby", (s) => s],
      ["board", (s) => ({ ...s, phase: "board" })],
      [
        "arming",
        (s) => ({
          ...s,
          phase: "clue",
          activeClueId: "r0c0q0",
          buzzArming: true,
          buzzOpensAt: Date.now() + 2000,
        }),
      ],
      [
        "open",
        (s) => ({
          ...s,
          phase: "clue",
          activeClueId: "r0c0q0",
          buzzersOpen: true,
          buzzClosesAt: Date.now() + 5000,
        }),
      ],
      [
        "answering",
        (s) => ({
          ...s,
          phase: "clue",
          activeClueId: "r0c0q0",
          answeringPlayerId: "p1",
          answerDueAt: Date.now() + 5000,
          buzzQueue: [{ playerId: "p1", offsetMs: 10 }],
        }),
      ],
      [
        "resolved",
        (s) => ({
          ...s,
          phase: "clueResolved",
          activeClueId: "r0c0q0",
          answerRevealed: true,
        }),
      ],
      [
        "dailyDouble",
        (s) => ({
          ...s,
          phase: "dailyDoubleWager",
          activeClueId: "r0c2q4",
          answeringPlayerId: "p1",
        }),
      ],
      ["roundEnd", (s) => ({ ...s, phase: "roundEnd" })],
      [
        "finalWager",
        (s) => ({ ...s, phase: "finalWager", writtenField: ["p1"] }),
      ],
      [
        "finalClue",
        (s) => ({
          ...s,
          phase: "finalClue",
          writtenField: ["p1"],
          wagers: { p1: 500 },
        }),
      ],
      [
        "finalReveal",
        (s) => ({
          ...s,
          phase: "finalReveal",
          writtenField: ["p1"],
          wagers: { p1: 500 },
          writtenResponses: { p1: "What is Madagascar?" },
        }),
      ],
      ["podium", (s) => ({ ...s, phase: "podium" })],
    ];

    for (const [label, mutate] of screens) {
      expect(
        () =>
          socket.deliver({
            type: "state",
            view: viewFor(surface, playerId, mutate),
          }),
        label,
      ).not.toThrow();
      expect(
        app.childNodes.length,
        `${label} rendered nothing`,
      ).toBeGreaterThan(0);
    }
  });

  it("handles every game event without throwing", async () => {
    await entry();
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface,
      playerId,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({ type: "state", view: viewFor(surface, playerId) });

    const events = [
      { kind: "buzzArming" },
      { kind: "buzzersOpen" },
      { kind: "buzz", playerId: "p1" },
      { kind: "correct", playerId: "p1", delta: 200 },
      { kind: "wrong", playerId: "p2", delta: -200 },
      { kind: "dailyDouble" },
      { kind: "clueOpened" },
      { kind: "timeUp" },
      { kind: "lockout", playerId: "p1" },
      { kind: "roundEnd" },
      { kind: "finalThink" },
      { kind: "gameOver" },
    ] as const;

    for (const event of events) {
      expect(
        () => socket.deliver({ type: "event", event }),
        event.kind,
      ).not.toThrow();
    }
  });
});

describe("the phone specifically", () => {
  it("shows a join form before a name is set, and the buzzer after", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");

    // No player yet - the phone must offer a way in rather than hanging on
    // "Connecting…", which is what the dead-zone crash did.
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: null,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({ type: "state", view: viewFor("buzz", null) });
    expect(document.querySelector(".join")).not.toBeNull();

    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({ type: "state", view: viewFor("buzz", "p1") });
    expect(document.querySelector(".buzzer")).not.toBeNull();
  });

  it("moves the buzzer through its states as the clue progresses", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });

    const modeNow = () =>
      [...(document.querySelector(".buzzer")?.classList ?? [])].find((c) =>
        c.startsWith("buzzer--"),
      );

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "board",
        // Somebody else holds the board; this phone is only watching. The
        // player who *has* it gets the picker instead - see below.
        controlPlayerId: "p2",
      })),
    });
    expect(modeNow()).toBe("buzzer--standby");

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
      })),
    });
    expect(modeNow()).toBe("buzzer--ready");

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzArming: true,
        buzzOpensAt: Date.now() + 2000,
      })),
    });
    expect(modeNow()).toBe("buzzer--arming");

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzersOpen: true,
        buzzClosesAt: Date.now() + 5000,
      })),
    });
    expect(modeNow()).toBe("buzzer--open");

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        answeringPlayerId: "p1",
      })),
    });
    expect(modeNow()).toBe("buzzer--won");

    // Somebody else got in: the phone names them rather than going quiet.
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        answeringPlayerId: "p2",
      })),
    });
    // Beaten, but the clue is still live - so the button offers a place in the
    // queue rather than going inert. The clue falls to it if Priya misses.
    expect(modeNow()).toBe("buzzer--queue");
    expect(document.querySelector(".buzzer__label")?.textContent).toBe(
      "Get in line",
    );

    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        lockedOutPlayerIds: ["p1"],
      })),
    });
    expect(modeNow()).toBe("buzzer--locked");
  });

  it("acknowledges an early press without sending anything", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    // Mid count-in: the buzzers are not live yet.
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzArming: true,
        buzzOpensAt: Date.now() + 2000,
      })),
    });

    socket.sent = [];
    const button = document.querySelector(".buzzer") as HTMLElement;
    button.dispatchEvent(
      new window.Event("pointerdown", { bubbles: true, cancelable: true }),
    );

    // Nothing goes to the server - an early press must cost nothing...
    expect(
      socket.sent.map((raw) => JSON.parse(raw)).find((m) => m.type === "buzz"),
    ).toBeUndefined();
    // ...but the button must visibly react, or it reads as broken. Making the
    // early press wholly inert was a real regression.
    expect(button.classList.contains("buzzer--too-early")).toBe(true);
  });

  /*
   * One thumb, one press.
   *
   * A phone reports every finger separately, so a hand laid flat on the glass
   * used to fire `pointerdown` once per finger. That is five presses from one
   * gesture - and, before the handicap existed, the single fastest way to buzz.
   */
  /*
   * The pick moved off the host's screen: whoever holds the board chooses from
   * their own phone, and the message is checked against control server-side.
   */
  it("draws the board for the player whose turn it is", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "board",
        controlPlayerId: "p1",
      })),
    });

    const cells = document.querySelectorAll(".pick__cell");
    expect(cells.length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".pick__head").length).toBe(6);

    socket.sent = [];
    (cells[0] as HTMLButtonElement).click();
    const picked = socket.sent
      .map((raw) => JSON.parse(raw) as { type: string; clueId?: string })
      .find((message) => message.type === "pickClue");
    expect(picked?.clueId).toBeTruthy();
  });

  it("shows a player without the board who is picking, not a dead screen", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "board",
        controlPlayerId: "p2",
      })),
    });
    // The resting buzzer stays - it is what this screen looks like when there
    // is nothing to do - but it says who everyone is waiting on.
    expect(document.querySelectorAll(".pick__cell").length).toBe(0);
    expect(document.querySelector(".buzzer")).not.toBeNull();
    expect(document.body.textContent).toContain("Priya is picking");
  });

  /*
   * Every clock a player is subject to has to be visible to them. The buzz
   * window in particular was a draining bar with no number on it - ten seconds
   * is long enough that nobody can tell four from eight by looking.
   */
  it("puts a number on the buzz window, not just a bar", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzersOpen: true,
        buzzClosesAt: Date.now() + 7_000,
      })),
    });

    // The ticker is stubbed out in these tests, so assert the wiring rather
    // than a rendered figure: the sub-label is the element it writes into.
    expect(document.querySelector(".buzzer--open")).not.toBeNull();
    expect(document.querySelector(".buzzer__sub")).not.toBeNull();
  });

  it("gives a player who is out of the round a clock to wait on", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "finalClue",
        // p2 is in the round; p1 is watching.
        writtenField: ["p2"],
        wagers: { p2: 100 },
        finalDueAt: Date.now() + 30_000,
      })),
    });

    expect(document.body.textContent).toContain("out of this one");
    // A bare sentence with no clock is what this replaced.
    expect(document.querySelector(".panel__clock")).not.toBeNull();
    expect(document.querySelector(".panel__meter")).not.toBeNull();
  });

  it("takes one finger at a time, however many are on the glass", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzArming: true,
        buzzOpensAt: Date.now() + 2000,
      })),
    });

    /** A press from a named finger. The button is rebuilt, so re-query it. */
    const finger = (type: string, pointerId: number) => {
      const event = new window.Event(type, {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      document.querySelector(".buzzer")!.dispatchEvent(event);
    };
    const earlyPresses = () =>
      socket.sent
        .map((raw) => JSON.parse(raw) as { type: string })
        .filter((message) => message.type === "earlyBuzz").length;

    socket.sent = [];

    // A whole hand comes down. One press.
    finger("pointerdown", 1);
    finger("pointerdown", 2);
    finger("pointerdown", 3);
    expect(earlyPresses()).toBe(1);

    // The extra fingers lifting must not release the button either - the one
    // holding it has not moved.
    finger("pointerup", 2);
    finger("pointerdown", 4);
    expect(earlyPresses()).toBe(1);

    // Only when the finger that owns the button lifts does the next one count.
    finger("pointerup", 1);
    finger("pointerdown", 5);
    expect(earlyPresses()).toBe(2);
  });

  it("sends a buzz stamped against the server clock when tapped", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (s) => ({
        ...s,
        phase: "clue",
        activeClueId: "r0c0q0",
        buzzersOpen: true,
        buzzClosesAt: Date.now() + 5000,
      })),
    });

    socket.sent = [];
    const button = document.querySelector(".buzzer") as HTMLElement;
    button.dispatchEvent(
      new window.Event("pointerdown", { bubbles: true, cancelable: true }),
    );

    const buzz = socket.sent
      .map((raw) => JSON.parse(raw))
      .find((m) => m.type === "buzz");
    expect(buzz, "no buzz was sent").toBeDefined();
    expect(typeof buzz.pressedAt).toBe("number");
  });
});

/**
 * The cockpit on a handset.
 *
 * Not the laptop layout squeezed - a different one, built around what a host
 * does standing up: read, rule, carry on. The structure is decided in JS rather
 * than by a stylesheet because a closed `<details>` cannot be forced open by
 * CSS, so it is worth asserting that the two shapes are actually different.
 */
describe("the host cockpit on a phone", () => {
  /** Make `matchMedia` say the viewport is a handset. */
  function pretendHandheld(): void {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener() {},
      removeEventListener() {},
    }));
  }

  it("leads with the stage and puts the reference columns away", async () => {
    pretendHandheld();
    await import("../host/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "host",
      playerId: null,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("host", null, (s) => ({ ...s, phase: "board" })),
    });

    const app = document.getElementById("app")!;
    // The scores are in the top bar, so "what is Ana on?" costs no taps.
    expect(app.querySelector(".topbar__scores")).not.toBeNull();
    expect(app.textContent).toContain("Marc");

    // Two collapsed sections, and the stage ahead of both of them.
    const drawers = app.querySelectorAll(".drawer");
    expect(drawers.length).toBe(2);
    for (const drawer of drawers)
      expect(drawer.hasAttribute("open")).toBe(false);

    const children = [...app.children];
    const stage = children.findIndex((node) =>
      node.classList.contains("pane--stage"),
    );
    const firstDrawer = children.findIndex((node) =>
      node.classList.contains("drawer"),
    );
    expect(stage).toBeGreaterThanOrEqual(0);
    expect(stage).toBeLessThan(firstDrawer);
  });

  it("keeps the three-column layout on a laptop", async () => {
    await import("../host/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "host",
      playerId: null,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("host", null, (s) => ({ ...s, phase: "board" })),
    });

    const app = document.getElementById("app")!;
    expect(app.querySelector(".drawer")).toBeNull();
    expect(app.querySelector(".topbar")).toBeNull();
    expect(app.querySelectorAll(".pane").length).toBe(3);
  });

  /*
   * Buying into a Daily Double, on the beat.
   *
   * The buy-in gets the same three-count a clue does, and a phone that taps the
   * instant its own count reaches zero has to get in. The press used to be
   * thrown away: the phone armed itself locally only while `phase === "clue"`,
   * so a buy-in still waited for the "buzzers are open" push to come back over
   * the wifi, and anything landing before it arrived was knocked away as early.
   *
   * From the room that looked like some players being unable to buy in and
   * others managing it - decided by nothing more than who tapped on the beat
   * rather than a moment after it.
   */
  it("takes a buy-in press the instant the count-in ends", async () => {
    await import("../buzz/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "buzz",
      playerId: "p1",
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    // The count-in has just reached zero and the "open" push has not landed.
    socket.deliver({
      type: "state",
      view: viewFor("buzz", "p1", (state) => ({
        ...state,
        phase: "dailyDoubleBuzz",
        activeClueId: "r0c2q4",
        buzzArming: true,
        buzzersOpen: false,
        buzzOpensAt: Date.now() - 5,
      })),
    });

    socket.sent = [];
    const button = document.querySelector(".buzzer") as HTMLElement;
    button.dispatchEvent(
      new window.Event("pointerdown", { bubbles: true, cancelable: true }),
    );

    const buzz = socket.sent
      .map((raw) => JSON.parse(raw))
      .find((message) => message.type === "buzz");
    expect(buzz).toBeDefined();
    expect(button.classList.contains("buzzer--too-early")).toBe(false);
  });

});

describe("the host board picker", () => {
  it("lays every cell out in one grid so the rows line up", async () => {
    await import("../host/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "host",
      playerId: null,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({
      type: "state",
      view: viewFor("host", null, (s) => ({ ...s, phase: "board" })),
    });

    const picker = document.querySelector(".picker");
    expect(picker, "the picker did not render").not.toBeNull();

    // The ragged-table bug was per-column stacks sizing their own headers.
    // A flat grid of 6 headers + 30 cells is what keeps the rows aligned.
    expect(picker!.querySelectorAll(".picker__head")).toHaveLength(6);
    expect(picker!.querySelectorAll(".picker__cell")).toHaveLength(30);
    expect(picker!.querySelectorAll(":scope > *")).toHaveLength(36);
  });
});

/**
 * Sound on the board.
 *
 * The board spends game night on a television that nobody clicks, and a browser
 * will not let a page play audio until somebody has interacted with *that*
 * page. So an entire evening ran in silence with nothing on screen explaining
 * why. The board has to notice it is mute and ask.
 */
describe("the board asking for sound", () => {
  it("asks until a gesture actually produces a running context", async () => {
    // AudioContext is stubbed to undefined in these tests, so unlock can never
    // succeed - which is exactly the "browser said no" case.
    await import("../board/main.js");
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({
      type: "welcome",
      surface: "board",
      playerId: null,
      joinUrl: "http://test.local/buzz",
      roomCode: "TEST",
    });
    socket.deliver({ type: "state", view: viewFor("board", null) });

    expect(document.querySelector(".sound-prompt")).not.toBeNull();

    // A gesture the browser declines must leave the prompt up, not hide it.
    window.dispatchEvent(new window.Event("pointerdown"));
    await Promise.resolve();
    socket.deliver({
      type: "state",
      view: viewFor("board", null, (s) => ({ ...s, phase: "board" })),
    });
    expect(document.querySelector(".sound-prompt")).not.toBeNull();
  });
});
