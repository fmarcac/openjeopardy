/**
 * The questions the cockpit keeps asking about the room.
 *
 * These exist so a keyboard shortcut and the button beside it can never
 * disagree about whether an action is available: both go through here, and if
 * one of these predicates is wrong, <kbd>y</kbd> will score a clue at a moment
 * when the ✓ button is greyed out.
 */

import { describe, expect, it } from "vitest";

import type { ClientView, PlayerView } from "../shared/views.js";
import {
  answeringPlayer,
  canJudge,
  canOpenBuzzers,
  stake,
} from "./selectors.js";

function player(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    id: "p1",
    name: "Marc",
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

function view(rest: Partial<ClientView> = {}): ClientView {
  return {
    surface: "host",
    phase: "clue",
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
    me: null,
    ...rest,
  };
}

const clue = (overrides: Partial<NonNullable<ClientView["clue"]>> = {}) =>
  ({
    id: "c1",
    category: "WORLD CAPITALS",
    value: 400,
    dailyDouble: false,
    text: "A tower",
    categoryIndex: 0,
    rowIndex: 1,
    ...overrides,
  }) as NonNullable<ClientView["clue"]>;

describe("answeringPlayer", () => {
  it("finds whoever is on the hook", () => {
    const state = view({
      players: [player(), player({ id: "p2", isAnswering: true })],
    });
    expect(answeringPlayer(state)?.id).toBe("p2");
  });

  it("is null when nobody has rung in", () => {
    expect(answeringPlayer(view({ players: [player()] }))).toBeNull();
  });
});

describe("canJudge", () => {
  it("allows a ruling while somebody is answering a live clue", () => {
    const state = view({
      phase: "clue",
      players: [player({ isAnswering: true })],
    });
    expect(canJudge(state)).toBe(true);
  });

  it("refuses a ruling with nobody in", () => {
    expect(canJudge(view({ phase: "clue", players: [player()] }))).toBe(false);
  });

  /**
   * The clue is already scored. Judging again would double the swing, which is
   * exactly the mistake a stray <kbd>y</kbd> makes on the way to the next clue.
   */
  it("refuses a ruling once the clue is resolved", () => {
    const state = view({
      phase: "clueResolved",
      players: [player({ isAnswering: true })],
    });
    expect(canJudge(state)).toBe(false);
  });
});

describe("canOpenBuzzers", () => {
  it("allows calling for buzzers on a fresh clue", () => {
    expect(canOpenBuzzers(view({ phase: "clue", clue: clue() }))).toBe(true);
  });

  it("refuses while the count-in is already running", () => {
    const state = view({ phase: "clue", clue: clue(), buzzArming: true });
    expect(canOpenBuzzers(state)).toBe(false);
  });

  it("refuses while they are already open", () => {
    const state = view({ phase: "clue", clue: clue(), buzzersOpen: true });
    expect(canOpenBuzzers(state)).toBe(false);
  });

  it("refuses while somebody is answering", () => {
    const state = view({
      phase: "clue",
      clue: clue(),
      players: [player({ isAnswering: true })],
    });
    expect(canOpenBuzzers(state)).toBe(false);
  });

  /** Nobody buzzes on a Daily Double - it belongs to whoever uncovered it. */
  it("refuses on a Daily Double", () => {
    const state = view({ phase: "clue", clue: clue({ dailyDouble: true }) });
    expect(canOpenBuzzers(state)).toBe(false);
  });

  it("refuses off a live clue entirely", () => {
    expect(canOpenBuzzers(view({ phase: "board", clue: clue() }))).toBe(false);
  });
});

describe("stake", () => {
  it("is the clue value on an ordinary clue", () => {
    expect(stake(view({ clue: clue({ value: 800 }) }))).toBe(800);
  });

  /** On a Daily Double the value on the board is irrelevant - the wager rules. */
  it("is the wager on a Daily Double", () => {
    const state = view({
      clue: clue({ dailyDouble: true, value: 400 }),
      players: [player({ isAnswering: true, wager: 2000 })],
    });
    expect(stake(state)).toBe(2000);
  });

  it("is zero on a Daily Double nobody has wagered on yet", () => {
    const state = view({
      clue: clue({ dailyDouble: true }),
      players: [player({ isAnswering: true })],
    });
    expect(stake(state)).toBe(0);
  });

  it("is zero with no clue on screen", () => {
    expect(stake(view())).toBe(0);
  });
});
