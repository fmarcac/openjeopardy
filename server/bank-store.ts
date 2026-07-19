/**
 * The room's view of the question bank.
 *
 * A thin layer over `bank-db.ts` that hands the pure generator a plain object
 * and records what a game has actually spent. It keeps the database connection
 * for the life of the process - opening SQLite per request would be silly, and
 * the bank only changes when a script rewrites it.
 */

import { BankDatabase, bankDatabaseExists, DB_PATH } from "./bank-db.js";
import {
  emptyLedger,
  remainingGames,
  type Bank,
  type DealtPart,
  type Ledger,
} from "../src/shared/bank.js";

let database: BankDatabase | null = null;
let cached: Bank | null = null;

function db(): BankDatabase {
  database ??= new BankDatabase();
  return database;
}

/** The bank, or an empty one if it hasn't been built yet. */
export function loadBank(): Bank {
  if (cached) return cached;
  if (!bankDatabaseExists()) {
    cached = { version: 1, categories: [] };
    return cached;
  }
  cached = db().toBank();
  return cached;
}

export function reloadBank(): Bank {
  cached = null;
  return loadBank();
}

/**
 * The play history, in the shape the generator wants.
 *
 * The generator only ever asks "has this been used?", so the whole history
 * collapses into one synthetic entry rather than being rebuilt game by game.
 * Which game spent what is a question for the database, not for the dealer.
 */
export function loadLedger(): Ledger {
  if (!bankDatabaseExists()) return emptyLedger();
  const store = db();
  return {
    version: 1,
    games: [
      {
        id: "history",
        playedAt: new Date(0).toISOString(),
        title: "Everything already played",
        categoryIds: [...store.spentCategoryIds()],
        clueIds: [...store.spentClueIds()],
      },
    ],
  };
}

/**
 * What the bank can currently deal, and whether it can do so from fact-checked
 * questions alone.
 *
 * Fact-checking arrives a batch at a time, so for most of its life the bank is
 * partly verified. Insisting on verified-only the moment the first clue is
 * confirmed would cut the available games by an order of magnitude and then
 * fail outright - so it prefers verified, and falls back to the whole bank when
 * verified can no longer fill a board. The host is told which it is, because an
 * unchecked question is better than no game only as long as nobody is told it
 * was checked.
 */
export function bankCapacity(): { gamesLeft: number; verifiedOnly: boolean } {
  const bank = loadBank();
  const ledger = loadLedger();
  const verified = remainingGames(bank, ledger, { verifiedOnly: true });
  if (verified > 0) return { gamesLeft: verified, verifiedOnly: true };
  return {
    gamesLeft: remainingGames(bank, ledger, { verifiedOnly: false }),
    verifiedOnly: false,
  };
}

/** Open a game in the ledger. Nothing is spent until a part is reached. */
export function startGame(id: string, title: string): void {
  db().startGame(id, title);
}

/**
 * Spend one part of a game - a board, or Final Jeopardy!.
 *
 * Called when the room *reaches* it, never when the game is dealt. A night that
 * stops after the first board leaves the rest unspent, so those questions come
 * back around instead of being burned by a game nobody finished.
 */
export function recordPart(
  gameId: string,
  scope: { round: number } | { final: true },
  part: DealtPart,
): void {
  const entries = part.clueIds.map((clueId, index) => ({
    clueId,
    // Five clues to a category, laid out category by category.
    categoryId:
      part.categoryIds[Math.floor(index / 5)] ?? part.categoryIds[0] ?? "",
  }));
  db().recordUsage(gameId, scope, entries);
}

export { DB_PATH };
