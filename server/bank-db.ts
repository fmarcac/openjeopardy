/**
 * The question bank, in SQLite.
 *
 * It outgrew a JSON file. Two and a half thousand clues is fine to parse and
 * hopeless to *query*: every duplicate check, every leak audit and every "what
 * has this group already seen" meant loading the whole bank into memory and
 * scanning it. The interesting questions about a question bank are relational,
 * so it lives in a relational store.
 *
 * Uses `node:sqlite`, which ships with Node - no native module, nothing to
 * compile, nothing to install. That is why the project requires Node 24.
 *
 * The schema keeps two things the JSON could not:
 *
 *   - **Comparison keys** alongside the text, indexed, so duplicate detection
 *     is a query rather than a pass over everything.
 *   - **Usage per part of a game**, so a night that stops after one round only
 *     spends one round's questions. Under the old ledger a game abandoned at
 *     the interval burned its Double Jeopardy! board and its Final without
 *     anybody having seen them.
 */

import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import type { Bank, BankCategory, BankClue } from "../src/shared/bank.js";
import { answerKey, clueKey } from "../src/shared/text.js";

const ROOT = resolve(import.meta.dirname, "..");
export const DB_PATH = resolve(ROOT, "questions", "bank.db");

/**
 * `node:sqlite` is loaded through `createRequire` rather than imported.
 *
 * Vitest bundles its own copy of Vite, whose list of Node builtins predates
 * `node:sqlite` - a static import makes it try to resolve `sqlite` from disk
 * and fail before a single test runs. A runtime require is opaque to that
 * transform. Nothing else about it is special, and it costs the import's types,
 * which are restated below.
 */
interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

/** Which part of a game a clue belonged to. Final Jeopardy! is its own scope. */
export type UsageScope = { round: number } | { final: true };

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clues (
  id          TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  clue        TEXT NOT NULL,
  answer      TEXT NOT NULL,
  level       INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),
  verified    INTEGER NOT NULL DEFAULT 0,
  source      TEXT,
  -- Folded, diacritic-insensitive comparison keys. Written by the app rather
  -- than computed here: the folding is Croatian-aware and SQLite is not.
  clue_key    TEXT NOT NULL,
  answer_key  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS clues_category    ON clues(category_id);
CREATE INDEX IF NOT EXISTS clues_clue_key    ON clues(clue_key);
CREATE INDEX IF NOT EXISTS clues_answer_key  ON clues(answer_key);
CREATE INDEX IF NOT EXISTS clues_verified    ON clues(verified);

-- Games that were actually started, and what each one has spent so far.
CREATE TABLE IF NOT EXISTS games (
  id        TEXT PRIMARY KEY,
  played_at TEXT NOT NULL,
  title     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage (
  game_id     TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  clue_id     TEXT NOT NULL,
  category_id TEXT NOT NULL,
  -- 0 and 1 are the boards; -1 is Final Jeopardy!.
  round       INTEGER NOT NULL,
  spent_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (game_id, clue_id)
);

CREATE INDEX IF NOT EXISTS usage_clue     ON usage(clue_id);
CREATE INDEX IF NOT EXISTS usage_category ON usage(category_id);
`;

/**
 * Tags are stored as a JSON string, and one malformed value must not take the
 * whole bank down with it.
 *
 * This is the same lesson `bankCategorySchema.clues` records: a bank that
 * refuses to load is worse than a bank with a flaw in it, because the flaw
 * costs one category and the refusal costs game night. Tags are decoration -
 * nothing deals a board from them - so a bad one degrades to none.
 */
function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((tag): tag is string => typeof tag === "string");
  } catch {
    return [];
  }
}

export class BankDatabase {
  private readonly db: SqliteDatabase;

  constructor(path: string = DB_PATH) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // --- Reading --------------------------------------------------------------

  /**
   * The whole bank, in the shape the generator expects.
   *
   * The generator is pure and takes a plain object; keeping that boundary means
   * every rule about how a board is dealt stays unit-testable without a
   * database. This is the only place the two representations meet.
   */
  toBank(): Bank {
    const categories = this.db
      .prepare(`SELECT id, name, tags FROM categories ORDER BY id`)
      .all() as { id: string; name: string; tags: string }[];

    const clues = this.db
      .prepare(
        `SELECT id, category_id, clue, answer, level, verified, source
           FROM clues ORDER BY category_id, level, id`,
      )
      .all() as {
      id: string;
      category_id: string;
      clue: string;
      answer: string;
      level: number;
      verified: number;
      source: string | null;
    }[];

    const byCategory = new Map<string, BankClue[]>();
    for (const row of clues) {
      const clue: BankClue = {
        id: row.id,
        clue: row.clue,
        answer: row.answer,
        level: row.level,
        ...(row.verified ? { verified: true } : {}),
        ...(row.source ? { source: row.source } : {}),
      };
      const bucket = byCategory.get(row.category_id);
      if (bucket) bucket.push(clue);
      else byCategory.set(row.category_id, [clue]);
    }

    return {
      version: 1,
      categories: categories.map((row): BankCategory => ({
        id: row.id,
        name: row.name,
        tags: parseTags(row.tags),
        clues: byCategory.get(row.id) ?? [],
      })),
    };
  }

  /** Every clue, flat, for the audit tools. */
  allClues(): {
    id: string;
    categoryId: string;
    categoryName: string;
    clue: string;
    answer: string;
    level: number;
    verified: boolean;
  }[] {
    return (
      this.db
        .prepare(
          `SELECT c.id, c.category_id, cat.name AS category_name,
                  c.clue, c.answer, c.level, c.verified
             FROM clues c JOIN categories cat ON cat.id = c.category_id
            ORDER BY c.category_id, c.level, c.id`,
        )
        .all() as {
        id: string;
        category_id: string;
        category_name: string;
        clue: string;
        answer: string;
        level: number;
        verified: number;
      }[]
    ).map((row) => ({
      id: row.id,
      categoryId: row.category_id,
      categoryName: row.category_name,
      clue: row.clue,
      answer: row.answer,
      level: row.level,
      verified: Boolean(row.verified),
    }));
  }

  counts(): {
    categories: number;
    clues: number;
    verified: number;
    spent: number;
  } {
    const one = (sql: string) =>
      (this.db.prepare(sql).get() as { n: number } | undefined)?.n ?? 0;
    return {
      categories: one(`SELECT COUNT(*) AS n FROM categories`),
      clues: one(`SELECT COUNT(*) AS n FROM clues`),
      verified: one(`SELECT COUNT(*) AS n FROM clues WHERE verified = 1`),
      spent: one(`SELECT COUNT(DISTINCT clue_id) AS n FROM usage`),
    };
  }

  /** Clue ids already spent in a game that was actually played. */
  spentClueIds(): Set<string> {
    const rows = this.db
      .prepare(`SELECT DISTINCT clue_id FROM usage`)
      .all() as { clue_id: string }[];
    return new Set(rows.map((row) => row.clue_id));
  }

  spentCategoryIds(): Set<string> {
    const rows = this.db
      .prepare(`SELECT DISTINCT category_id FROM usage`)
      .all() as { category_id: string }[];
    return new Set(rows.map((row) => row.category_id));
  }

  // --- Writing --------------------------------------------------------------

  upsertCategory(category: {
    id: string;
    name: string;
    tags?: string[];
  }): void {
    this.db
      .prepare(
        `INSERT INTO categories (id, name, tags) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, tags = excluded.tags`,
      )
      .run(category.id, category.name, JSON.stringify(category.tags ?? []));
  }

  upsertClue(categoryId: string, clue: BankClue): void {
    this.db
      .prepare(
        `INSERT INTO clues
           (id, category_id, clue, answer, level, verified, source, clue_key, answer_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           clue = excluded.clue, answer = excluded.answer, level = excluded.level,
           verified = excluded.verified, source = excluded.source,
           clue_key = excluded.clue_key, answer_key = excluded.answer_key`,
      )
      .run(
        clue.id,
        categoryId,
        clue.clue,
        clue.answer,
        clue.level,
        clue.verified ? 1 : 0,
        clue.source ?? null,
        clueKey(clue.clue),
        answerKey(clue.answer),
      );
  }

  deleteClues(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const statement = this.db.prepare(`DELETE FROM clues WHERE id = ?`);
    let removed = 0;
    this.transaction(() => {
      for (const id of ids) removed += statement.run(id).changes as number;
    });
    return removed;
  }

  setVerified(ids: readonly string[], verified: boolean): number {
    if (ids.length === 0) return 0;
    const statement = this.db.prepare(
      `UPDATE clues SET verified = ? WHERE id = ?`,
    );
    let changed = 0;
    this.transaction(() => {
      for (const id of ids)
        changed += statement.run(verified ? 1 : 0, id).changes as number;
    });
    return changed;
  }

  /** Categories left with too few clues to ever be dealt. */
  starvedCategories(
    minimum = 5,
  ): { id: string; name: string; clues: number }[] {
    return this.db
      .prepare(
        `SELECT cat.id, cat.name, COUNT(c.id) AS clues
           FROM categories cat LEFT JOIN clues c ON c.category_id = cat.id
          GROUP BY cat.id HAVING clues < ? ORDER BY clues, cat.id`,
      )
      .all(minimum) as { id: string; name: string; clues: number }[];
  }

  // --- The ledger -----------------------------------------------------------

  /**
   * Open a game. Nothing is spent yet.
   *
   * A generated board is only recorded once the game actually *starts*, and
   * even then only round by round - see `recordUsage`.
   */
  startGame(id: string, title: string): void {
    this.db
      .prepare(
        `INSERT INTO games (id, played_at, title) VALUES (?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(id, new Date().toISOString(), title);
  }

  /**
   * Spend one part of a game.
   *
   * Called when the room *reaches* that part: round one at the off, round two
   * at the interval, Final when it begins. A game that ends early leaves the
   * rest of its board unspent, so those questions come back around instead of
   * being burned by a night that stopped after the first board.
   */
  recordUsage(
    gameId: string,
    scope: UsageScope,
    entries: readonly { clueId: string; categoryId: string }[],
  ): void {
    const round = "final" in scope ? -1 : scope.round;
    const statement = this.db.prepare(
      `INSERT INTO usage (game_id, clue_id, category_id, round)
       VALUES (?, ?, ?, ?) ON CONFLICT(game_id, clue_id) DO NOTHING`,
    );
    this.transaction(() => {
      for (const entry of entries)
        statement.run(gameId, entry.clueId, entry.categoryId, round);
    });
  }

  /** Wipe the play history, so the whole bank is dealable again. */
  clearHistory(): void {
    this.transaction(() => {
      this.db.exec(`DELETE FROM usage`);
      this.db.exec(`DELETE FROM games`);
    });
  }

  /**
   * Run `work` in a transaction, safely nested.
   *
   * The write helpers each wrap themselves, and callers batch them - so a bulk
   * import is a transaction full of transactions. SQLite refuses a nested
   * `BEGIN`, so only the outermost call actually opens one and the inner ones
   * simply join it. That means an inner failure rolls the whole batch back,
   * which is the behaviour a bulk import wants anyway.
   */
  private depth = 0;

  transaction(work: () => void): void {
    if (this.depth > 0) {
      this.depth += 1;
      try {
        work();
      } finally {
        this.depth -= 1;
      }
      return;
    }

    this.depth = 1;
    this.db.exec("BEGIN");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth = 0;
    }
  }
}

/** Whether the database has been built yet. */
export function bankDatabaseExists(path: string = DB_PATH): boolean {
  return existsSync(path);
}
