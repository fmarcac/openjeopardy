/**
 * Export the bank's unchecked clues into fact-check batches.
 *
 *   npx tsx scripts/verify-export.ts            # every unverified clue
 *   npx tsx scripts/verify-export.ts --size 40  # clues per batch
 *
 * Writes `questions/verify/batch-NNN.json`, the input both checkers read:
 * `scripts/verify-reviewerB.sh` for the ReviewerB pass and the ReviewerA pass for the
 * other. Two models checking the same claims separately is worth far more than
 * one checking twice - where they disagree is exactly where a claim is shaky,
 * and only a claim both of them pass gets marked verified.
 */

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { BankDatabase } from "../server/bank-db.js";

const ROOT = resolve(import.meta.dirname, "..");
const VERIFY_DIR = resolve(ROOT, "questions", "verify");

const argv = process.argv.slice(2);
const sizeArg = argv.indexOf("--size");
const SIZE = sizeArg === -1 ? 32 : Number(argv[sizeArg + 1] ?? 32);

const db = new BankDatabase();
const unverified = db.allClues().filter((clue) => !clue.verified);
db.close();

if (unverified.length === 0) {
  console.log("Nothing to check - every clue in the bank is verified.");
  process.exit(0);
}

mkdirSync(VERIFY_DIR, { recursive: true });
// Old batches would be re-checked and their stale verdicts folded back in.
for (const file of readdirSync(VERIFY_DIR)) {
  if (/^(batch|verdict)-.*\.json$/.test(file) || file.endsWith(".log"))
    rmSync(resolve(VERIFY_DIR, file));
}

let batch = 0;
for (let i = 0; i < unverified.length; i += SIZE) {
  batch += 1;
  const claims = unverified.slice(i, i + SIZE).map((clue) => ({
    id: clue.id,
    category: clue.categoryName,
    clue: clue.clue,
    answer: clue.answer,
  }));
  writeFileSync(
    resolve(VERIFY_DIR, `batch-${String(batch).padStart(3, "0")}.json`),
    `${JSON.stringify({ batch, claims }, null, 2)}\n`,
  );
}

console.log(
  `Wrote ${batch} batches (${unverified.length} unchecked clues, ${SIZE} per batch) to questions/verify/`,
);
