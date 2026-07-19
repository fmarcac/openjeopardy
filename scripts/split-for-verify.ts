/**
 * Splits the bank into small batches for fact-checking.
 *
 * Each batch is a self-contained file a single agent can read, check and answer
 * without ever loading the whole bank - which matters when the bank is a
 * megabyte and there are a hundred agents.
 *
 *   npx tsx scripts/split-for-verify.ts [--size 20] [--only-unverified]
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

import { bankSchema } from "../src/shared/bank.js";

const ROOT = resolve(import.meta.dirname, "..");
const BANK = resolve(ROOT, "questions", "bank.json");
const OUT_DIR = resolve(ROOT, "questions", "verify");

const sizeArg = process.argv.indexOf("--size");
const BATCH = sizeArg === -1 ? 20 : Number(process.argv[sizeArg + 1] ?? 20);
const onlyUnverified = process.argv.includes("--only-unverified");

if (!existsSync(BANK)) {
  console.error("No questions/bank.json - run scripts/build-bank.ts first.");
  process.exit(1);
}

const bank = bankSchema.parse(JSON.parse(readFileSync(BANK, "utf8")));

// Flatten to individual claims. Each carries its category for context, because
// "Ovaj element..." is unverifiable without knowing the category is chemistry.
const claims = bank.categories.flatMap((category) =>
  category.clues
    .filter((clue) => !onlyUnverified || clue.verified === undefined)
    .map((clue) => ({
      id: clue.id,
      category: category.name,
      clue: clue.clue,
      answer: clue.answer,
    })),
);

mkdirSync(OUT_DIR, { recursive: true });
for (const stale of readdirSync(OUT_DIR).filter((name) =>
  name.startsWith("batch-"),
)) {
  rmSync(resolve(OUT_DIR, stale));
}

const batchCount = Math.ceil(claims.length / BATCH);
for (let i = 0; i < batchCount; i += 1) {
  const slice = claims.slice(i * BATCH, (i + 1) * BATCH);
  writeFileSync(
    resolve(OUT_DIR, `batch-${String(i).padStart(3, "0")}.json`),
    `${JSON.stringify({ batch: i, claims: slice }, null, 2)}\n`,
  );
}

console.log(
  `\n  ${claims.length} claims → ${batchCount} batches of up to ${BATCH}`,
);
console.log(
  `  questions/verify/batch-000.json … batch-${String(batchCount - 1).padStart(3, "0")}.json\n`,
);
