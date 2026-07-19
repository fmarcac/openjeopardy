/**
 * Folds fact-check verdicts back into the bank.
 *
 * A clue is marked `verified: true` only on an explicit `correct` verdict.
 * Anything refused, doubted, or simply never checked stays unverified and is
 * not dealt when the game is running in verified-only mode - silence is
 * treated as failure, which is the safe direction for a question bank.
 *
 *   npx tsx scripts/apply-verdicts.ts [--drop]
 *
 * `--drop` deletes refuted clues outright instead of leaving them unverified.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { bankSchema, type BankClue } from "../src/shared/bank.js";

const ROOT = resolve(import.meta.dirname, "..");
const BANK = resolve(ROOT, "questions", "bank.json");
const VERDICT_DIR = resolve(ROOT, "questions", "verify");

const drop = process.argv.includes("--drop");

interface Verdict {
  id: string;
  verdict: "correct" | "incorrect" | "outdated" | "unsure";
  note?: string;
  correction?: string;
}

if (!existsSync(BANK)) {
  console.error("No questions/bank.json.");
  process.exit(1);
}

const verdicts = new Map<string, Verdict>();
const files = existsSync(VERDICT_DIR)
  ? readdirSync(VERDICT_DIR).filter(
      (name) => name.startsWith("verdict-") && name.endsWith(".json"),
    )
  : [];

for (const file of files) {
  try {
    const parsed = JSON.parse(
      readFileSync(resolve(VERDICT_DIR, file), "utf8"),
    ) as { verdicts?: Verdict[] };
    for (const verdict of parsed.verdicts ?? []) {
      if (verdict?.id) verdicts.set(verdict.id, verdict);
    }
  } catch (error) {
    console.error(`  Skipped unreadable ${file}: ${(error as Error).message}`);
  }
}

const bank = bankSchema.parse(JSON.parse(readFileSync(BANK, "utf8")));

const tally = {
  correct: 0,
  incorrect: 0,
  outdated: 0,
  unsure: 0,
  unchecked: 0,
};
const problems: {
  id: string;
  category: string;
  clue: string;
  verdict: string;
  note?: string;
}[] = [];

const categories = bank.categories.map((category) => {
  const clues: BankClue[] = [];
  for (const clue of category.clues) {
    const verdict = verdicts.get(clue.id);

    if (!verdict) {
      tally.unchecked += 1;
      // Left exactly as found. Stamping `false` here would erase the
      // difference between "checked and failed" and "not yet looked at",
      // and the second one is the queue for the next verification run.
      clues.push(clue);
      continue;
    }

    tally[verdict.verdict] += 1;

    if (verdict.verdict === "correct") {
      clues.push({ ...clue, verified: true });
      continue;
    }

    problems.push({
      id: clue.id,
      category: category.name,
      clue: clue.clue,
      verdict: verdict.verdict,
      ...(verdict.note ? { note: verdict.note } : {}),
    });

    if (!drop) clues.push({ ...clue, verified: false });
  }
  return { ...category, clues };
});

writeFileSync(
  BANK,
  `${JSON.stringify({ version: 1 as const, categories }, null, 2)}\n`,
);

const checked = tally.correct + tally.incorrect + tally.outdated + tally.unsure;
const total = checked + tally.unchecked;
const rate =
  checked > 0 ? ((tally.incorrect + tally.outdated) / checked) * 100 : 0;

console.log(`\n  Fact-check results`);
console.log(`  ${"checked".padEnd(12)} ${checked} of ${total}`);
console.log(`  ${"correct".padEnd(12)} ${tally.correct}`);
console.log(`  ${"incorrect".padEnd(12)} ${tally.incorrect}`);
console.log(`  ${"outdated".padEnd(12)} ${tally.outdated}`);
console.log(`  ${"unsure".padEnd(12)} ${tally.unsure}`);
console.log(`  ${"never checked".padEnd(12)} ${tally.unchecked}`);
console.log(`\n  Error rate among checked claims: ${rate.toFixed(1)}%`);
console.log(
  `  Dealable (verified) clues: ${categories.reduce((n, c) => n + c.clues.filter((q) => q.verified).length, 0)}`,
);

if (problems.length > 0) {
  console.log(`\n  Rejected claims (first 20 of ${problems.length}):`);
  for (const problem of problems.slice(0, 20)) {
    console.log(
      `    [${problem.verdict}] ${problem.category} - ${problem.clue.slice(0, 76)}`,
    );
    if (problem.note) console.log(`        ${problem.note.slice(0, 110)}`);
  }
  writeFileSync(
    resolve(ROOT, "questions", "rejected.json"),
    `${JSON.stringify(problems, null, 2)}\n`,
  );
  console.log(`\n  Full list written to questions/rejected.json`);
}

console.log();
