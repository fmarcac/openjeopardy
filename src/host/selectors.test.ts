/**
 * The questions the cockpit keeps asking about the room.
 *
 * These exist so a keyboard shortcut and the button beside it can never
 * disagree about whether an action is available: both go through here, and if
 * one of these predicates is wrong, <kbd>y</kbd> will score a clue at a moment
 * when the ✓ button is greyed out.
 */

import { describe, expect, it } from "vitest";

import { byStanding } from "../client/format.js";
import type { ClientView, PlayerView } from "../shared/views.js";
import {
  answeringPlayer,
  canJudge,
  canOpenBuzzers,
  nextBeat,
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

/**
 * Carrying on through a count-in means cutting it short - never ending the
 * thing it is counting down to.
 *
 * A Daily Double's buy-in arms with the same three-count an ordinary clue gets.
 * `nextBeat` used to test `phase === "clue"` there, so during those three
 * seconds space and the gamepad's A both sent `closeBuyIn` - which the reducer
 * accepts while arming, freezing the field to whoever picked the square. One
 * press of the button that means "yes, carry on" locked the whole room out of a
 * buy-in window that had not opened yet.
 */
describe("the count-in on a Daily Double", () => {
  const arming = (): ClientView => ({
    ...view(),
    phase: "dailyDoubleBuzz",
    buzzArming: true,
    buzzersOpen: false,
  });

  it("carries on by opening the buy-in, not by closing it", () => {
    expect(nextBeat(arming())?.type).toBe("openBuzzersNow");
  });

  it("closes the buy-in only once it is actually open", () => {
    expect(
      nextBeat({ ...arming(), buzzArming: false, buzzersOpen: true })?.type,
    ).toBe("closeBuyIn");
  });
});

/**
 * A wager that is still outstanding is not a beat to carry on to.
 *
 * The button was correctly greyed out while the reducer would refuse it, but
 * `nextBeat` offered it anyway - so the key and the gamepad fired into silence
 * beside a control that was visibly disabled.
 */
describe("revealing a written clue", () => {
  const wagering = (hasWagered: boolean): ClientView => {
    return {
      ...view(),
      phase: "finalWager",
      players: [
        player({ id: "p1", hasWagered }),
        player({ id: "p2", hasWagered: true }),
      ],
      written: {
        kind: "final",
        category: "FINALE",
        revealCount: 0,
        revealOrder: ["p1", "p2"],
        spotlightPlayerId: null,
        answerShown: false,
      },
    };
  };

  it("is not the next beat while somebody still owes a wager", () => {
    expect(nextBeat(wagering(false))).toBeNull();
  });

  it("becomes the next beat once every wager is in", () => {
    expect(nextBeat(wagering(true))?.type).toBe("revealWrittenClue");
  });
});

/**
 * The rail is read as a leaderboard far more often than as a roster.
 *
 * Ties break by name, the same way every other standing in the game does - three
 * surfaces used to sort on score alone, which left tied players in whatever
 * order `Array.sort` produced and could show one tie three different ways on
 * the one screen where the room is comparing them.
 */
describe("standings order", () => {
  it("puts the most money first", () => {
    const ordered = byStanding([
      player({ id: "a", name: "Ana", score: 400 }),
      player({ id: "b", name: "Bartol", score: 4200 }),
      player({ id: "c", name: "Petra", score: -200 }),
    ]);
    expect(ordered.map((p) => p.name)).toEqual(["Bartol", "Ana", "Petra"]);
  });

  it("breaks a tie by name rather than by luck", () => {
    const ordered = byStanding([
      player({ id: "z", name: "Zoran", score: 800 }),
      player({ id: "a", name: "Ana", score: 800 }),
    ]);
    expect(ordered.map((p) => p.name)).toEqual(["Ana", "Zoran"]);
  });

  it("does not disturb the caller's array", () => {
    const players = [
      player({ id: "a", name: "Ana", score: 0 }),
      player({ id: "b", name: "Bartol", score: 900 }),
    ];
    byStanding(players);
    expect(players.map((p) => p.name)).toEqual(["Ana", "Bartol"]);
  });
});
