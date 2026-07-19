import { describe, expect, it } from "vitest";

import {
  emptyLedger,
  generateGame,
  NotEnoughQuestions,
  remainingGames,
  usedClueIds,
  type Bank,
  type Ledger,
} from "./bank.js";
import { allClues, parseGame } from "./schema.js";
import { answerKey } from "./text.js";

// --- Fixtures ---------------------------------------------------------------

/** A bank of `count` categories, each holding `cluesEach` verified clues. */
function buildBank(count: number, cluesEach = 5, verified = true): Bank {
  return {
    version: 1,
    categories: Array.from({ length: count }, (_, c) => ({
      id: `kat-${c}`,
      name: `KATEGORIJA ${c}`,
      tags: ["test"],
      clues: Array.from({ length: cluesEach }, (_, i) => ({
        id: `kat-${c}-l${i + 1}`,
        clue: `Natuknica ${c}-${i}`,
        answer: `Što je odgovor ${c}-${i}?`,
        level: Math.min(5, i + 1),
        verified,
      })),
    })),
  };
}

function ledgerWith(
  games: { categoryIds: string[]; clueIds: string[] }[],
): Ledger {
  return {
    version: 1,
    games: games.map((game, i) => ({
      id: `g${i}`,
      playedAt: new Date(2026, 0, i + 1).toISOString(),
      title: `Igra ${i}`,
      ...game,
    })),
  };
}

// --- Dealing a game ---------------------------------------------------------

describe("generating a game", () => {
  it("produces a game the main schema accepts", () => {
    const { game } = generateGame(buildBank(20), emptyLedger(), { seed: 1 });
    const parsed = parseGame(game);
    expect(parsed.ok, parsed.ok ? "" : parsed.errors.join("; ")).toBe(true);
  });

  it("deals a full two-round board plus a final", () => {
    const { game } = generateGame(buildBank(20), emptyLedger(), { seed: 1 });
    expect(game.rounds).toHaveLength(2);
    for (const round of game.rounds) {
      expect(round.categories).toHaveLength(6);
      for (const category of round.categories)
        expect(category.clues).toHaveLength(5);
    }
    expect(game.final.answer).toBeTruthy();
  });

  it("doubles the values in the second round", () => {
    const { game } = generateGame(buildBank(20), emptyLedger(), { seed: 1 });
    expect(game.rounds[0]!.categories[0]!.clues.map((c) => c.value)).toEqual([
      200, 400, 600, 800, 1000,
    ]);
    expect(game.rounds[1]!.categories[0]!.clues.map((c) => c.value)).toEqual([
      400, 800, 1200, 1600, 2000,
    ]);
  });

  it("is deterministic for a given seed, and different across seeds", () => {
    const bank = buildBank(40);
    const a = generateGame(bank, emptyLedger(), { seed: 7 });
    const b = generateGame(bank, emptyLedger(), { seed: 7 });
    const c = generateGame(bank, emptyLedger(), { seed: 8 });
    expect(a.clueIds).toEqual(b.clueIds);
    expect(c.clueIds).not.toEqual(a.clueIds);
  });

  it("never uses the same category twice within one game", () => {
    const { categoryIds } = generateGame(buildBank(20), emptyLedger(), {
      seed: 3,
    });
    expect(new Set(categoryIds).size).toBe(categoryIds.length);
  });

  it("refuses rather than repeating itself when the bank is too small", () => {
    expect(() =>
      generateGame(buildBank(5), emptyLedger(), { seed: 1 }),
    ).toThrow(NotEnoughQuestions);
  });
});

// --- The rule that matters: questions never repeat ---------------------------

describe("never repeating a question", () => {
  it("skips clues already played", () => {
    const bank = buildBank(40);
    const first = generateGame(bank, emptyLedger(), { seed: 1 });
    const ledger = ledgerWith([
      { categoryIds: [...first.categoryIds], clueIds: [...first.clueIds] },
    ]);

    const second = generateGame(bank, ledger, { seed: 2 });
    const overlap = second.clueIds.filter((id) => first.clueIds.includes(id));
    expect(overlap).toEqual([]);
  });

  it("holds up across many consecutive games", () => {
    const bank = buildBank(120, 5);
    const ledger = emptyLedger();
    const everySeen = new Set<string>();

    for (let round = 0; round < 8; round += 1) {
      const dealt = generateGame(bank, ledger, { seed: round + 1 });
      for (const id of dealt.clueIds) {
        expect(everySeen.has(id), `clue ${id} was dealt twice`).toBe(false);
        everySeen.add(id);
      }
      ledger.games.push({
        id: `g${round}`,
        playedAt: new Date().toISOString(),
        title: `Igra ${round}`,
        categoryIds: [...dealt.categoryIds],
        clueIds: [...dealt.clueIds],
      });
    }

    expect(everySeen.size).toBe(8 * 61);
  });

  it("lets a category come back with a completely fresh set of questions", () => {
    // One category, ten clues: enough for two outings of five.
    const bank = buildBank(13, 10);
    const first = generateGame(bank, emptyLedger(), { seed: 1 });
    const ledger = ledgerWith([
      { categoryIds: [...first.categoryIds], clueIds: [...first.clueIds] },
    ]);

    const second = generateGame(bank, ledger, { seed: 2 });

    // Same categories are allowed to reappear...
    expect(
      second.categoryIds.some((id) => first.categoryIds.includes(id)),
    ).toBe(true);
    // ...but not one single repeated question.
    expect(second.clueIds.filter((id) => first.clueIds.includes(id))).toEqual(
      [],
    );
  });

  it("prefers categories the group has not seen before", () => {
    const bank = buildBank(40, 10);
    const first = generateGame(bank, emptyLedger(), { seed: 1 });
    const ledger = ledgerWith([
      { categoryIds: [...first.categoryIds], clueIds: [...first.clueIds] },
    ]);

    const second = generateGame(bank, ledger, { seed: 2 });
    // 40 categories available, 13 already seen - a fresh board should be found.
    expect(
      second.categoryIds.filter((id) => first.categoryIds.includes(id)),
    ).toEqual([]);
  });
});

// --- Daily Doubles ----------------------------------------------------------

describe("Daily Doubles", () => {
  it("places one in the first round and two in the second", () => {
    const { game } = generateGame(buildBank(20), emptyLedger(), { seed: 5 });
    const count = (round: number) =>
      game.rounds[round]!.categories.flatMap((c) => c.clues).filter(
        (c) => c.dailyDouble,
      ).length;
    expect(count(0)).toBe(1);
    expect(count(1)).toBe(2);
  });

  it("never hides one in the cheapest row", () => {
    // A $200 Daily Double is not worth the fanfare, so row 0 is excluded.
    for (let seed = 1; seed <= 25; seed += 1) {
      const { game } = generateGame(buildBank(20), emptyLedger(), { seed });
      for (const round of game.rounds) {
        for (const category of round.categories) {
          expect(category.clues[0]?.dailyDouble ?? false).toBe(false);
        }
      }
    }
  });
});

// --- Verification gate ------------------------------------------------------

describe("fact-checking gate", () => {
  it("deals only verified clues when asked to", () => {
    const bank = buildBank(20, 5, false);
    expect(() =>
      generateGame(bank, emptyLedger(), { seed: 1, verifiedOnly: true }),
    ).toThrow(NotEnoughQuestions);
  });

  it("deals unverified clues when explicitly allowed", () => {
    const bank = buildBank(20, 5, false);
    expect(() =>
      generateGame(bank, emptyLedger(), { seed: 1, verifiedOnly: false }),
    ).not.toThrow();
  });

  it("ignores a category whose verified clues have run out", () => {
    const bank = buildBank(20, 5);
    // Strip verification from one category: it can no longer field five.
    bank.categories[0]!.clues = bank.categories[0]!.clues.map((clue) => ({
      ...clue,
      verified: false,
    }));
    const { categoryIds } = generateGame(bank, emptyLedger(), {
      seed: 1,
      verifiedOnly: true,
    });
    expect(categoryIds).not.toContain("kat-0");
  });
});

// --- Categories left short by fact-checking ---------------------------------

describe("a category the fact-check has thinned out", () => {
  it("still parses  -  a short category is not corrupt data", async () => {
    const { bankSchema } = await import("./bank.js");
    const bank = buildBank(2);
    bank.categories[0]!.clues = bank.categories[0]!.clues.slice(0, 2);
    // Requiring five clues here once made a routine drop unparse the whole
    // bank, taking the game down with it.
    expect(() => bankSchema.parse(bank)).not.toThrow();
  });

  it("is skipped by the generator rather than dealt short", () => {
    const bank = buildBank(14);
    bank.categories[0]!.clues = bank.categories[0]!.clues.slice(0, 4);
    const { categoryIds } = generateGame(bank, emptyLedger(), { seed: 1 });
    expect(categoryIds).not.toContain("kat-0");
    expect(categoryIds).toHaveLength(13);
  });

  it("does not count toward remaining capacity", () => {
    const bank = buildBank(13);
    expect(remainingGames(bank, emptyLedger())).toBe(1);
    bank.categories[0]!.clues = bank.categories[0]!.clues.slice(0, 4);
    expect(remainingGames(bank, emptyLedger())).toBe(0);
  });
});

// --- Capacity ---------------------------------------------------------------

describe("remaining capacity", () => {
  it("counts how many more games can be dealt", () => {
    expect(remainingGames(buildBank(13), emptyLedger())).toBe(1);
    expect(remainingGames(buildBank(26), emptyLedger())).toBe(2);
    expect(remainingGames(buildBank(12), emptyLedger())).toBe(0);
  });

  it("counts a ten-clue category as two dealable outings", () => {
    expect(remainingGames(buildBank(13, 10), emptyLedger())).toBe(2);
  });

  it("falls as games are played", () => {
    const bank = buildBank(26);
    const first = generateGame(bank, emptyLedger(), { seed: 1 });
    const ledger = ledgerWith([
      { categoryIds: [...first.categoryIds], clueIds: [...first.clueIds] },
    ]);
    expect(remainingGames(bank, ledger)).toBe(1);
  });
});

// --- The ledger -------------------------------------------------------------

describe("the usage ledger", () => {
  it("gathers every clue across every recorded game", () => {
    const ledger = ledgerWith([
      { categoryIds: ["a"], clueIds: ["a-1", "a-2"] },
      { categoryIds: ["b"], clueIds: ["b-1"] },
    ]);
    expect(usedClueIds(ledger)).toEqual(new Set(["a-1", "a-2", "b-1"]));
  });
});

// --- Against the real bank --------------------------------------------------

describe("the shipped bank", () => {
  it("deals a valid game with no repeated answers on the board", async () => {
    const { bankSchema } = await import("./bank.js");
    const { readFileSync, existsSync } = await import("node:fs");
    const path = new URL("../../questions/bank.json", import.meta.url);
    if (!existsSync(path)) return; // bank not built yet in this checkout

    const bank = bankSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const { game } = generateGame(bank, emptyLedger(), {
      seed: 99,
      verifiedOnly: false,
    });

    const parsed = parseGame(game);
    expect(parsed.ok, parsed.ok ? "" : parsed.errors.join("; ")).toBe(true);
    if (!parsed.ok) return;

    // A board that asks the same thing twice is the specific failure the bank
    // exists to prevent, so assert it against real content rather than fixtures.
    const answers = parsed.game.rounds
      .flatMap(allClues)
      .map((clue) => clue.answer.toLowerCase());
    expect(new Set(answers).size).toBe(answers.length);
  });
});

/**
 * No board may use the same answer twice.
 *
 * The bank legitimately holds different questions with identical answers -
 * `Mars` the planet and `Mars` the god of war. Both are good questions and
 * deleting either would be vandalism. What must never happen is both landing
 * in one game, where the second is dead the moment the first is answered.
 */
describe("answer collisions within a game", () => {
  /** A bank where every category offers the same five answers. */
  function collidingBank(categories: number): Bank {
    return {
      version: 1,
      categories: Array.from({ length: categories }, (_, c) => ({
        id: `c${c}`,
        name: `CATEGORY ${c}`,
        tags: [],
        clues: Array.from({ length: 5 }, (_, level) => ({
          id: `c${c}q${level}`,
          // Different wording, deliberately identical answers across categories.
          clue: `Category ${c} asking about thing ${level}`,
          answer: `Što je stvar ${level}?`,
          level: level + 1,
          verified: true,
        })),
      })),
    };
  }

  it("refuses to deal two clues with the same answer", () => {
    // Far more categories than a game needs, but only five distinct answers
    // between all of them - so at most one category is dealable.
    expect(() =>
      generateGame(collidingBank(40), emptyLedger(), { seed: 7 }),
    ).toThrow(NotEnoughQuestions);
  });

  it("deals a board whose answers are all distinct", () => {
    const bank = buildBank(20);
    const dealt = generateGame(bank, emptyLedger(), { seed: 3 });

    const answers = [
      ...dealt.game.rounds.flatMap((round) =>
        round.categories.flatMap((category) =>
          category.clues.map((clue) => answerKey(clue.answer)),
        ),
      ),
      answerKey(dealt.game.final.answer),
    ];

    expect(new Set(answers).size).toBe(answers.length);
  });

  /** Skipping a colliding category must not cost the game its board. */
  it("fills the board from other categories when one collides", () => {
    const clean = buildBank(20);
    const bank: Bank = {
      version: 1,
      categories: [
        // Two categories that duplicate each other's answers exactly.
        ...collidingBank(2).categories,
        ...clean.categories,
      ],
    };

    const dealt = generateGame(bank, emptyLedger(), { seed: 11 });
    expect(dealt.game.rounds[0]?.categories).toHaveLength(6);
    expect(dealt.game.rounds[1]?.categories).toHaveLength(6);
  });
});

/**
 * A game that ends early must not burn what nobody saw.
 *
 * The result is broken down by part so the room can spend round one at the off,
 * round two at the interval and Final when it begins - rather than writing the
 * whole board off the moment the game starts.
 */
describe("what a dealt game is made of", () => {
  it("reports each round and the final separately", () => {
    const bank = buildBank(20);
    const dealt = generateGame(bank, emptyLedger(), { seed: 5 });

    expect(dealt.rounds).toHaveLength(2);
    expect(dealt.rounds[0]?.categoryIds).toHaveLength(6);
    expect(dealt.rounds[0]?.clueIds).toHaveLength(30);
    expect(dealt.rounds[1]?.clueIds).toHaveLength(30);
    expect(dealt.final.clueIds).toHaveLength(1);
    expect(dealt.final.categoryIds).toHaveLength(1);
  });

  it("keeps the parts disjoint, so spending one spends nothing else", () => {
    const bank = buildBank(20);
    const dealt = generateGame(bank, emptyLedger(), { seed: 5 });

    const first = new Set(dealt.rounds[0]!.clueIds);
    const second = new Set(dealt.rounds[1]!.clueIds);
    for (const id of second) expect(first.has(id)).toBe(false);
    for (const id of dealt.final.clueIds) {
      expect(first.has(id)).toBe(false);
      expect(second.has(id)).toBe(false);
    }
  });

  it("still reports the flat lists, for callers that spend it all at once", () => {
    const bank = buildBank(20);
    const dealt = generateGame(bank, emptyLedger(), { seed: 5 });
    expect(dealt.clueIds).toHaveLength(61);
    expect(dealt.categoryIds).toHaveLength(13);
  });
});
