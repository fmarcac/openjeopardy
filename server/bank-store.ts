/**
 * Disk access for the question bank and the usage ledger.
 *
 * The bank is read once and cached; the ledger is written every time a
 * generated game is actually started, so a crash mid-game can at worst re-deal
 * a board nobody finished - which is the harmless direction to fail in.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  bankSchema,
  emptyLedger,
  ledgerSchema,
  remainingGames,
  type Bank,
  type Ledger,
} from "../src/shared/bank.js";

const ROOT = resolve(import.meta.dirname, "..");
export const BANK_PATH = resolve(ROOT, "questions", "bank.json");
export const LEDGER_PATH = resolve(ROOT, "questions", "ledger.json");

let cached: Bank | null = null;

/** The bank, or an empty one if it hasn't been built yet. */
export function loadBank(): Bank {
  if (cached) return cached;
  if (!existsSync(BANK_PATH)) {
    cached = { version: 1, categories: [] };
    return cached;
  }

  const parsed = bankSchema.safeParse(
    JSON.parse(readFileSync(BANK_PATH, "utf8")),
  );
  if (!parsed.success) {
    throw new Error(
      `questions/bank.json is malformed: ${parsed.error.issues[0]?.message ?? "unknown error"}`,
    );
  }
  cached = parsed.data;
  return cached;
}

export function reloadBank(): Bank {
  cached = null;
  return loadBank();
}

export function loadLedger(): Ledger {
  if (!existsSync(LEDGER_PATH)) return emptyLedger();
  const parsed = ledgerSchema.safeParse(
    JSON.parse(readFileSync(LEDGER_PATH, "utf8")),
  );
  // A corrupt ledger must not block a game night - worst case a board repeats.
  return parsed.success ? parsed.data : emptyLedger();
}

export function saveLedger(ledger: Ledger): void {
  mkdirSync(dirname(LEDGER_PATH), { recursive: true });
  writeFileSync(LEDGER_PATH, `${JSON.stringify(ledger, null, 2)}\n`);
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

/** Record that a generated game was played, so its content is not dealt again. */
export function recordPlayed(entry: {
  title: string;
  categoryIds: readonly string[];
  clueIds: readonly string[];
}): void {
  const ledger = loadLedger();
  ledger.games.push({
    id: `g${Date.now().toString(36)}`,
    playedAt: new Date().toISOString(),
    title: entry.title,
    categoryIds: [...entry.categoryIds],
    clueIds: [...entry.clueIds],
  });
  saveLedger(ledger);
}
