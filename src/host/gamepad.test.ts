/**
 * What each controller button means.
 *
 * The mapping is pure, so the part worth pinning down needs neither a browser
 * nor a controller. And it *is* worth pinning down: a button that resolves to
 * an action the current phase does not accept does nothing at all, silently,
 * which from across a room looks exactly like a flat battery.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { actionForButton } from "./gamepad.js";
import { BINDINGS, hint, noteInput } from "./input.js";
import type { ClientView, MeView, PlayerView } from "../shared/views.js";

/** Standard-mapping indices, repeated here so a renumbering breaks a test. */
const A = 0;
const B = 1;
const Y = 3;
const LB = 4;
const RB = 5;

function view(rest: Partial<ClientView> = {}): ClientView {
  return {
    surface: "host",
    phase: "board",
    roomCode: "TEST",
    joinUrl: "http://test.local/buzz",
    title: "Demo",
    hasGame: true,
    roundIndex: 0,
    roundCount: 2,
    categoryRevealIndex: 0,
    testMode: false,
    players: [],
    board: null,
    clue: null,
    buzzersOpen: false,
    buzzArming: false,
    buzzOpensAt: null,
    buzzClosesAt: null,
    answerDueAt: null,
    pickDueAt: null,
    wagerDueAt: null,
    finalDueAt: null,
    buzzRace: [],
    written: null,
    me: null as MeView | null,
    ...rest,
  };
}

function player(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    id: "p1",
    name: "Ana",
    score: 0,
    connected: true,
    kind: "phone",
    colorIndex: 0,
    hasControl: false,
    isAnswering: false,
    lockedOut: false,
    buzzDeltaMs: null,
    buzzOffsetMs: null,
    rank: 1,
    ...overrides,
  };
}

const clue = { id: "c1", value: 200, dailyDouble: false } as ClientView["clue"];

/** A live clue with somebody on the hook, waiting to be ruled on. */
const answering = view({
  phase: "clue",
  clue,
  players: [player({ isAnswering: true })],
});

describe("the shoulder buttons rule", () => {
  it("calls a buzzed-in answer right and wrong", () => {
    expect(actionForButton(LB, answering)).toEqual({
      type: "judge",
      correct: true,
    });
    expect(actionForButton(RB, answering)).toEqual({
      type: "judge",
      correct: false,
    });
  });

  /*
   * A written response is a different action on a different phase. Sending
   * `judge` here would be a silent no-op - the host presses the bumper, the
   * card does not turn, and there is nothing on screen to explain why.
   */
  it("calls a written response with the written ruling, not the clue one", () => {
    const reveal = view({
      phase: "finalReveal",
      written: {
        kind: "final",
        category: "FINALE",
        revealCount: 0,
        revealOrder: ["p1"],
        spotlightPlayerId: "p1",
        answerShown: true,
      },
    });
    expect(actionForButton(LB, reveal)).toEqual({
      type: "judgeWritten",
      correct: true,
    });
    expect(actionForButton(RB, reveal)).toEqual({
      type: "judgeWritten",
      correct: false,
    });
  });

  it("does nothing when there is nobody to rule on", () => {
    expect(actionForButton(LB, view({ phase: "board" }))).toBeNull();
    expect(actionForButton(RB, view({ phase: "clue", clue }))).toBeNull();
  });
});

describe("B and Y", () => {
  it("ends a clue nobody got, with the answer up", () => {
    const live = view({ phase: "clue", clue });
    expect(actionForButton(B, live)).toEqual({ type: "revealAnswer" });
  });

  /*
   * With a player on the hook, "nobody got it right" is not a thing that can be
   * true - the host is being asked for a ruling. Leaving B live there would put
   * a button that skips the ruling next to the two that make it.
   */
  it("refuses to end a clue somebody is answering", () => {
    expect(actionForButton(B, answering)).toBeNull();
  });

  it("reveals the answer whatever else is happening on the clue", () => {
    expect(actionForButton(Y, view({ phase: "clue", clue }))).toEqual({
      type: "revealAnswer",
    });
    // Including while somebody is on the hook, which is the difference from B.
    expect(actionForButton(Y, answering)).toEqual({ type: "revealAnswer" });
  });

  it("does nothing once the clue is over", () => {
    const resolved = view({ phase: "clueResolved", clue });
    expect(actionForButton(B, resolved)).toBeNull();
    expect(actionForButton(Y, resolved)).toBeNull();
  });
});

describe("A carries on", () => {
  it("cuts the count-in short, then opens the buzzers", () => {
    expect(
      actionForButton(A, view({ phase: "clue", clue, buzzArming: true })),
    ).toEqual({ type: "openBuzzersNow" });
    expect(actionForButton(A, view({ phase: "clue", clue }))).toEqual({
      type: "openBuzzers",
    });
  });

  it("returns to the board from a resolved clue", () => {
    expect(actionForButton(A, view({ phase: "clueResolved", clue }))).toEqual({
      type: "backToBoard",
    });
  });

  it("walks the opening", () => {
    expect(actionForButton(A, view({ phase: "intro" }))).toEqual({
      type: "advanceIntro",
    });
    expect(actionForButton(A, view({ phase: "categoryReveal" }))).toEqual({
      type: "advanceIntro",
    });
  });

  it("drives every beat of a written round", () => {
    const written = (
      phase: ClientView["phase"],
      spotlight: string | null = null,
    ) =>
      view({
        phase,
        written: {
          kind: "dailyDouble",
          category: "C",
          revealCount: 0,
          revealOrder: ["p1"],
          spotlightPlayerId: spotlight,
          answerShown: false,
        },
      });

    expect(actionForButton(A, written("dailyDoubleBuzz"))?.type).toBe(
      "closeBuyIn",
    );
    // Only once every wager is in - before that the reducer refuses it, and a
    // control that fires into silence is worse than one that is not offered.
    expect(actionForButton(A, written("dailyDoubleWager"))).toBeNull();
    const wagered = view({
      ...written("dailyDoubleWager"),
      players: [player({ id: "p1", hasWagered: true })],
    });
    expect(actionForButton(A, wagered)?.type).toBe("revealWrittenClue");
    // The clue is up with no clock: the host is reading it out, and A is what
    // starts the writing window.
    expect(actionForButton(A, written("dailyDoubleClue"))?.type).toBe(
      "startWriting",
    );
    expect(
      actionForButton(A, {
        ...written("dailyDoubleClue"),
        finalDueAt: 30_000,
      })?.type,
    ).toBe("beginWrittenReveal");
    // A card is up: the host owes a ruling, so there is nothing to carry on to.
    expect(actionForButton(A, written("dailyDoubleReveal", "p1"))).toBeNull();
    // Field exhausted: this is the way out.
    expect(actionForButton(A, written("dailyDoubleReveal"))?.type).toBe(
      "finishWrittenReveal",
    );
  });

  it("moves between rounds and into Final", () => {
    expect(
      actionForButton(A, view({ phase: "roundEnd", roundIndex: 0 })),
    ).toEqual({ type: "nextRound" });
    expect(
      actionForButton(A, view({ phase: "roundEnd", roundIndex: 1 })),
    ).toEqual({ type: "startFinal" });
  });

  /** On the board, A picks the highlighted square - handled before the mapping. */
  it("has nothing of its own to do on a live board", () => {
    expect(actionForButton(A, view({ phase: "board" }))).toBeNull();
  });
});

/**
 * Which bindings the cockpit prints.
 *
 * A host on a controller is standing at a television and a host on a keyboard
 * is sitting at the laptop; neither should have to read the other's shortcuts
 * to find their own.
 */
describe("the hints follow the last device used", () => {
  beforeEach(() => noteInput("keyboard"));

  it("speaks keyboard until a controller is touched", () => {
    expect(hint(BINDINGS.correct)).toContain("<kbd>y</kbd>");
    noteInput("gamepad");
    expect(hint(BINDINGS.correct)).toContain("<kbd>LB</kbd>");
  });

  it("switches back the moment a key is pressed", () => {
    noteInput("gamepad");
    noteInput("keyboard");
    expect(hint(BINDINGS.reveal)).toContain("<kbd>r</kbd>");
  });

  it("joins several bindings into one line", () => {
    const line = hint(BINDINGS.correct, BINDINGS.wrong);
    expect(line).toBe("<kbd>y</kbd> correct · <kbd>n</kbd> wrong");
  });

  /*
   * Written as pairs so a shortcut added to one device and forgotten on the
   * other is a missing half here rather than a hint that quietly lies.
   */
  it("has both halves of every binding", () => {
    for (const binding of Object.values(BINDINGS)) {
      expect(binding.keyboard).toBeTruthy();
      expect(binding.gamepad).toBeTruthy();
      expect(binding.label).toBeTruthy();
    }
  });
});
