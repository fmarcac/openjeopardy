/**
 * The question bank's storage layer, against a real SQLite database.
 *
 * Every test builds its own `:memory:` database. Nothing here may touch
 * `questions/bank.db` - that file is the actual bank, and a test that wrote to
 * it would quietly spend real questions or delete them.
 *
 * The tests that matter most are the ledger ones at the bottom. The schema
 * exists to record usage *per part of a game*, so a night that stops at the
 * interval does not burn a Double Jeopardy! board nobody ever saw.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BankDatabase } from "./bank-db.js";
import type { BankClue } from "../src/shared/bank.js";

let db: BankDatabase;

beforeEach(() => {
  db = new BankDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

function clue(
  id: string,
  level: number,
  options: { verified?: boolean; source?: string } = {},
): BankClue {
  return {
    id,
    clue: `Pitanje ${id}`,
    answer: `Odgovor ${id}`,
    level,
    ...options,
  };
}

/** A category with five clues, which is the smallest dealable unit. */
function seedCategory(categoryId: string, name = `Kategorija ${categoryId}`) {
  db.upsertCategory({ id: categoryId, name, tags: ["opće"] });
  for (let level = 1; level <= 5; level += 1)
    db.upsertClue(categoryId, clue(`${categoryId}-${level}`, level));
}

describe("round-tripping the bank", () => {
  it("returns an empty bank when nothing has been written", () => {
    expect(db.toBank()).toEqual({ version: 1, categories: [] });
  });

  it("keeps a category's name and tags", () => {
    db.upsertCategory({
      id: "geo",
      name: "Zemljopis",
      tags: ["svijet", "mape"],
    });

    const [category] = db.toBank().categories;
    expect(category?.name).toBe("Zemljopis");
    expect(category?.tags).toEqual(["svijet", "mape"]);
    expect(category?.clues).toEqual([]);
  });

  it("defaults tags to an empty list rather than null", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    expect(db.toBank().categories[0]?.tags).toEqual([]);
  });

  it("carries level, verified and source back out", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    db.upsertClue(
      "geo",
      clue("geo-1", 3, { verified: true, source: "Hrvatska enciklopedija" }),
    );

    const [stored] = db.toBank().categories[0]?.clues ?? [];
    expect(stored).toEqual({
      id: "geo-1",
      clue: "Pitanje geo-1",
      answer: "Odgovor geo-1",
      level: 3,
      verified: true,
      source: "Hrvatska enciklopedija",
    });
  });

  /**
   * `verified` and `source` are optional in the bank schema, and the generator
   * treats a missing `verified` as unverified. Writing them back as `false` and
   * `null` would be a different, noisier document.
   */
  it("omits verified and source when they were never set", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    db.upsertClue("geo", clue("geo-1", 1));

    const [stored] = db.toBank().categories[0]?.clues ?? [];
    expect(stored).not.toHaveProperty("verified");
    expect(stored).not.toHaveProperty("source");
  });

  it("files each clue under its own category", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    db.upsertCategory({ id: "film", name: "Film" });
    db.upsertClue("geo", clue("geo-1", 1));
    db.upsertClue("film", clue("film-1", 1));
    db.upsertClue("film", clue("film-2", 2));

    const bank = db.toBank();
    const byId = new Map(bank.categories.map((c) => [c.id, c]));
    expect(byId.get("geo")?.clues.map((c) => c.id)).toEqual(["geo-1"]);
    expect(byId.get("film")?.clues.map((c) => c.id)).toEqual([
      "film-1",
      "film-2",
    ]);
  });

  /** The board reads levels as rows, cheap to dear, so order is load-bearing. */
  it("orders a category's clues by level regardless of insertion order", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    for (const level of [4, 1, 5, 2, 3])
      db.upsertClue("geo", clue(`geo-${level}`, level));

    expect(db.toBank().categories[0]?.clues.map((c) => c.level)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });
});

describe("upserting", () => {
  it("updates a category in place instead of duplicating it", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis", tags: ["stari"] });
    db.upsertCategory({ id: "geo", name: "Zemljopis svijeta", tags: ["novi"] });

    const bank = db.toBank();
    expect(bank.categories).toHaveLength(1);
    expect(bank.categories[0]?.name).toBe("Zemljopis svijeta");
    expect(bank.categories[0]?.tags).toEqual(["novi"]);
  });

  /**
   * The importer re-runs over the whole bank whenever a question is edited, so
   * writing the same id twice has to be an edit and not a second copy - a
   * duplicated clue would let the same question be dealt to the same group.
   */
  it("updates a clue in place instead of duplicating it", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    db.upsertClue("geo", clue("geo-1", 1));
    db.upsertClue("geo", {
      id: "geo-1",
      clue: "Ispravljeno pitanje",
      answer: "Ispravljeni odgovor",
      level: 4,
      verified: true,
    });

    const clues = db.toBank().categories[0]?.clues ?? [];
    expect(clues).toHaveLength(1);
    expect(clues[0]?.clue).toBe("Ispravljeno pitanje");
    expect(clues[0]?.level).toBe(4);
    expect(clues[0]?.verified).toBe(true);
    expect(db.counts().clues).toBe(1);
  });
});

describe("allClues", () => {
  it("flattens every clue with its category name joined in", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    db.upsertClue("geo", clue("geo-2", 2, { verified: true }));
    db.upsertClue("geo", clue("geo-1", 1));

    expect(db.allClues()).toEqual([
      {
        id: "geo-1",
        categoryId: "geo",
        categoryName: "Zemljopis",
        clue: "Pitanje geo-1",
        answer: "Odgovor geo-1",
        level: 1,
        verified: false,
      },
      {
        id: "geo-2",
        categoryId: "geo",
        categoryName: "Zemljopis",
        clue: "Pitanje geo-2",
        answer: "Odgovor geo-2",
        level: 2,
        verified: true,
      },
    ]);
  });

  it("is empty on a fresh database", () => {
    expect(db.allClues()).toEqual([]);
  });
});

describe("counts", () => {
  it("is all zeroes on a fresh database", () => {
    expect(db.counts()).toEqual({
      categories: 0,
      clues: 0,
      verified: 0,
      spent: 0,
    });
  });

  it("reports categories, clues, verified and spent", () => {
    seedCategory("geo");
    seedCategory("film");
    db.setVerified(["geo-1", "geo-2", "film-1"], true);

    db.startGame("game-1", "Utorak");
    db.recordUsage("game-1", { round: 0 }, [
      { clueId: "geo-1", categoryId: "geo" },
      { clueId: "geo-2", categoryId: "geo" },
    ]);

    expect(db.counts()).toEqual({
      categories: 2,
      clues: 10,
      verified: 3,
      spent: 2,
    });
  });
});

describe("editing clues in bulk", () => {
  it("deletes the named clues and reports how many went", () => {
    seedCategory("geo");

    expect(db.deleteClues(["geo-1", "geo-2"])).toBe(2);
    expect(db.toBank().categories[0]?.clues.map((c) => c.id)).toEqual([
      "geo-3",
      "geo-4",
      "geo-5",
    ]);
  });

  /** The audit tools pass ids they merely suspect, so misses must not throw. */
  it("counts only the rows that actually existed", () => {
    seedCategory("geo");
    expect(db.deleteClues(["geo-1", "nema-me"])).toBe(1);
    expect(db.counts().clues).toBe(4);
  });

  it("does nothing for an empty list", () => {
    seedCategory("geo");
    expect(db.deleteClues([])).toBe(0);
    expect(db.counts().clues).toBe(5);
  });

  it("marks clues verified and reports how many changed", () => {
    seedCategory("geo");

    expect(db.setVerified(["geo-1", "geo-2"], true)).toBe(2);
    expect(db.counts().verified).toBe(2);

    const verified = db.allClues().filter((c) => c.verified);
    expect(verified.map((c) => c.id)).toEqual(["geo-1", "geo-2"]);
  });

  it("unmarks them again", () => {
    seedCategory("geo");
    db.setVerified(["geo-1", "geo-2"], true);

    expect(db.setVerified(["geo-1"], false)).toBe(1);
    expect(db.counts().verified).toBe(1);
  });

  it("changes nothing for an empty list", () => {
    seedCategory("geo");
    expect(db.setVerified([], true)).toBe(0);
    expect(db.counts().verified).toBe(0);
  });
});

describe("starved categories", () => {
  /**
   * Fact-checking drops individual questions, which can leave a category with
   * fewer than the five it needs to be dealt. Those categories are not corrupt,
   * they are a to-do list - this is how the maintainer finds them.
   */
  it("finds categories short of the minimum and skips the full ones", () => {
    seedCategory("geo"); // five - dealable
    db.upsertCategory({ id: "film", name: "Film" });
    db.upsertClue("film", clue("film-1", 1));
    db.upsertClue("film", clue("film-2", 2));
    db.upsertCategory({ id: "prazna", name: "Prazna" }); // no clues at all

    expect(db.starvedCategories(5)).toEqual([
      { id: "prazna", name: "Prazna", clues: 0 },
      { id: "film", name: "Film", clues: 2 },
    ]);
  });

  it("counts a category with exactly the minimum as healthy", () => {
    seedCategory("geo");
    expect(db.starvedCategories(5)).toEqual([]);
  });
});

describe("the progressive usage ledger", () => {
  /**
   * Three categories: one per round, plus one for Final Jeopardy!. Enough to
   * tell apart "spent the first board" from "spent the whole night".
   */
  function dealtGame(): void {
    seedCategory("geo");
    seedCategory("film");
    seedCategory("glazba");
    db.startGame("game-1", "Utorak navečer");
  }

  const roundOne = [
    { clueId: "geo-1", categoryId: "geo" },
    { clueId: "geo-2", categoryId: "geo" },
  ];
  const roundTwo = [
    { clueId: "film-1", categoryId: "film" },
    { clueId: "film-2", categoryId: "film" },
  ];
  const final = [{ clueId: "glazba-5", categoryId: "glazba" }];

  /**
   * A board is dealt long before it is played. If opening the game spent it,
   * a host who generated a game and then went to bed would have burned it.
   */
  it("spends nothing when a game is merely started", () => {
    dealtGame();

    expect(db.spentClueIds()).toEqual(new Set());
    expect(db.spentCategoryIds()).toEqual(new Set());
    expect(db.counts().spent).toBe(0);
  });

  /**
   * The whole reason the ledger is per-part. A night that stops at the interval
   * must leave its Double Jeopardy! board and its Final untouched, so those
   * questions come back around instead of being lost to a game nobody finished.
   */
  it("spends only the round that was actually reached", () => {
    dealtGame();
    db.recordUsage("game-1", { round: 0 }, roundOne);

    expect(db.spentClueIds()).toEqual(new Set(["geo-1", "geo-2"]));
    expect(db.spentCategoryIds()).toEqual(new Set(["geo"]));

    // Round two and Final are still on the shelf, ready to be dealt again.
    for (const id of ["film-1", "film-2", "glazba-5"])
      expect(db.spentClueIds().has(id)).toBe(false);
  });

  it("adds each later part as the room reaches it", () => {
    dealtGame();
    db.recordUsage("game-1", { round: 0 }, roundOne);
    db.recordUsage("game-1", { round: 1 }, roundTwo);

    expect(db.spentClueIds()).toEqual(
      new Set(["geo-1", "geo-2", "film-1", "film-2"]),
    );
    expect(db.spentCategoryIds()).toEqual(new Set(["geo", "film"]));
    // Final still unspent: a game can end after Double Jeopardy! too.
    expect(db.spentClueIds().has("glazba-5")).toBe(false);

    db.recordUsage("game-1", { final: true }, final);

    expect(db.spentClueIds()).toEqual(
      new Set(["geo-1", "geo-2", "film-1", "film-2", "glazba-5"]),
    );
    expect(db.spentCategoryIds()).toEqual(new Set(["geo", "film", "glazba"]));
    expect(db.counts().spent).toBe(5);
  });

  /**
   * The room can re-announce a part it has already entered - a reconnect, or a
   * host stepping back a screen. Spending it twice must not double-count.
   */
  it("records the same game and clue only once", () => {
    dealtGame();
    db.recordUsage("game-1", { round: 0 }, roundOne);
    db.recordUsage("game-1", { round: 0 }, roundOne);

    expect(db.counts().spent).toBe(2);
    expect(db.spentClueIds()).toEqual(new Set(["geo-1", "geo-2"]));
  });

  it("keeps a second game's spending separate but pooled", () => {
    dealtGame();
    db.recordUsage("game-1", { round: 0 }, roundOne);
    db.startGame("game-2", "Srijeda");
    db.recordUsage("game-2", { round: 0 }, roundTwo);

    expect(db.spentClueIds()).toEqual(
      new Set(["geo-1", "geo-2", "film-1", "film-2"]),
    );
  });

  it("ignores a second start of the same game", () => {
    dealtGame();
    db.startGame("game-1", "Preimenovana");
    db.recordUsage("game-1", { round: 0 }, roundOne);

    expect(db.counts().spent).toBe(2);
  });

  /** Clearing the history makes the bank dealable again - without losing it. */
  it("clears usage and games while leaving the questions alone", () => {
    dealtGame();
    db.recordUsage("game-1", { round: 0 }, roundOne);
    db.recordUsage("game-1", { final: true }, final);

    db.clearHistory();

    expect(db.spentClueIds()).toEqual(new Set());
    expect(db.spentCategoryIds()).toEqual(new Set());
    expect(db.counts()).toEqual({
      categories: 3,
      clues: 15,
      verified: 0,
      spent: 0,
    });

    // And the game id is free again, so recording after a clear still works.
    db.startGame("game-1", "Utorak navečer");
    db.recordUsage("game-1", { round: 0 }, roundOne);
    expect(db.counts().spent).toBe(2);
  });
});

describe("transactions", () => {
  /**
   * A bulk import is a transaction full of transactions: the write helpers each
   * wrap themselves and the importer wraps the batch. SQLite refuses a nested
   * `BEGIN`, so the helper has to join the outer one instead of opening its own.
   */
  it("nests without throwing, and commits the outermost", () => {
    expect(() => {
      db.transaction(() => {
        db.upsertCategory({ id: "geo", name: "Zemljopis" });
        db.transaction(() => {
          db.upsertClue("geo", clue("geo-1", 1));
          // Three deep, via a helper that wraps itself.
          db.setVerified(["geo-1"], true);
        });
      });
    }).not.toThrow();

    expect(db.counts()).toEqual({
      categories: 1,
      clues: 1,
      verified: 1,
      spent: 0,
    });
  });

  /**
   * An inner failure rolls the *whole* batch back, not just the inner slice.
   * A half-imported bank is worse than a failed import: it looks fine.
   */
  it("rolls the whole batch back when nested work throws", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });

    expect(() => {
      db.transaction(() => {
        db.upsertClue("geo", clue("geo-1", 1));
        db.transaction(() => {
          db.upsertClue("geo", clue("geo-2", 2));
          throw new Error("import failed halfway");
        });
      });
    }).toThrow("import failed halfway");

    expect(db.counts().clues).toBe(0);
  });

  it("can start a fresh transaction after one rolled back", () => {
    db.upsertCategory({ id: "geo", name: "Zemljopis" });
    expect(() => {
      db.transaction(() => {
        throw new Error("nope");
      });
    }).toThrow("nope");

    db.transaction(() => {
      db.upsertClue("geo", clue("geo-1", 1));
    });
    expect(db.counts().clues).toBe(1);
  });
});
