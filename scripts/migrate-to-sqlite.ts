/**
 * One-way migration: questions/bank.json + ledger.json -> questions/bank.db
 *
 *   npx tsx scripts/migrate-to-sqlite.ts            # build the database
 *   npx tsx scripts/migrate-to-sqlite.ts --force    # rebuild from scratch
 *
 * The JSON files are left alone. They stop being the source of truth the moment
 * this runs, but they are the only copy of the history until somebody is sure
 * the database is right, so nothing here deletes them.
 *
 * The old ledger recorded a whole game at once, so its usage is imported as
 * round 0 - there is no way to recover which parts a past game actually
 * reached, and counting them as spent is the safe direction to be wrong in.
 */

import { existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { bankSchema, ledgerSchema } from "../src/shared/bank.js";
import { BankDatabase, DB_PATH } from "../server/bank-db.js";

const ROOT = resolve(import.meta.dirname, "..");
const BANK_JSON = resolve(ROOT, "questions", "bank.json");
const LEDGER_JSON = resolve(ROOT, "questions", "ledger.json");

const force = process.argv.includes("--force");

if (!existsSync(BANK_JSON)) {
  console.error(`No ${BANK_JSON}. Nothing to migrate.`);
  process.exit(1);
}

if (existsSync(DB_PATH)) {
  if (!force) {
    console.error(
      `${DB_PATH} already exists. Pass --force to rebuild it from the JSON.`,
    );
    process.exit(1);
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const path = `${DB_PATH}${suffix}`;
    if (existsSync(path)) rmSync(path);
  }
}

const bank = bankSchema.parse(JSON.parse(readFileSync(BANK_JSON, "utf8")));
const ledger = existsSync(LEDGER_JSON)
  ? ledgerSchema.parse(JSON.parse(readFileSync(LEDGER_JSON, "utf8")))
  : { version: 1 as const, games: [] };

const db = new BankDatabase();

db.transaction(() => {
  for (const category of bank.categories) {
    db.upsertCategory(category);
    for (const clue of category.clues) db.upsertClue(category.id, clue);
  }
});

// Which category each clue belongs to, so the old flat ledger can be attributed.
const categoryOf = new Map<string, string>();
for (const category of bank.categories)
  for (const clue of category.clues) categoryOf.set(clue.id, category.id);

let importedGames = 0;
let importedClues = 0;
db.transaction(() => {
  for (const game of ledger.games) {
    db.startGame(game.id, game.title);
    const entries = game.clueIds
      .map((clueId) => ({ clueId, categoryId: categoryOf.get(clueId) ?? "" }))
      .filter((entry) => entry.categoryId !== "");
    db.recordUsage(game.id, { round: 0 }, entries);
    importedGames += 1;
    importedClues += entries.length;
  }
});

const counts = db.counts();
db.close();

console.log(`Wrote ${DB_PATH}`);
console.log(`  categories  ${counts.categories}`);
console.log(`  clues       ${counts.clues} (${counts.verified} verified)`);
console.log(`  games       ${importedGames} (${importedClues} clues spent)`);
console.log(
  `\nThe JSON files are untouched. Once you are happy, they are only a backup.`,
);
