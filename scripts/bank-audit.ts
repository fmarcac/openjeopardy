/**
 * Audit the question bank: duplicates, and questions that give themselves away.
 *
 *   npx tsx scripts/bank-audit.ts                 # report, change nothing
 *   npx tsx scripts/bank-audit.ts --json out.json # machine-readable report
 *   npx tsx scripts/bank-audit.ts --fix           # actually delete the offenders
 *   npx tsx scripts/bank-audit.ts --fix --dupes-only
 *   npx tsx scripts/bank-audit.ts --fix --leaks-only
 *
 * Reports by default. `--fix` is the only thing that writes, and it prints what
 * it removed before doing it - a bank is expensive to rebuild and the detectors
 * are heuristics, so the default has to be "show me".
 */

import { writeFileSync } from "node:fs";

import { BankDatabase } from "../server/bank-db.js";
import {
  findDuplicates,
  type DuplicateCandidate,
} from "../src/shared/duplicates.js";
import { findLeaks } from "../src/shared/leak.js";

const argv = process.argv.slice(2);
const has = (flag: string) => argv.includes(`--${flag}`);
const value = (flag: string) => {
  const index = argv.indexOf(`--${flag}`);
  return index === -1 ? undefined : argv[index + 1];
};

const fix = has("fix");
const dupesOnly = has("dupes-only");
const leaksOnly = has("leaks-only");
/**
 * Answer collisions are reported but not removed by default.
 *
 * The bank legitimately holds different questions with the same answer text -
 * `Mars` the planet and `Mars` the god, `Meduza` the gorgon and the jellyfish.
 * Both are good questions. The problem was never that they exist, it is that
 * they could land on the same board, and that is now prevented by the generator
 * instead. Pass this to delete them anyway.
 */
const dropAnswerDupes = has("drop-answer-dupes");

const db = new BankDatabase();
const clues = db.allClues();
const candidates: DuplicateCandidate[] = clues.map((clue) => ({
  id: clue.id,
  categoryId: clue.categoryId,
  clue: clue.clue,
  answer: clue.answer,
  level: clue.level,
  verified: clue.verified,
}));

const before = db.counts();
console.log(
  `Bank: ${before.categories} categories, ${before.clues} clues ` +
    `(${before.verified} verified, ${before.spent} already played)\n`,
);

// --- Duplicates -------------------------------------------------------------

const duplicates = leaksOnly ? [] : findDuplicates(candidates);
const byKind = new Map<string, number>();
for (const duplicate of duplicates)
  byKind.set(duplicate.kind, (byKind.get(duplicate.kind) ?? 0) + 1);

console.log(`DUPLICATES: ${duplicates.length}`);
for (const [kind, count] of byKind) console.log(`  ${kind.padEnd(7)} ${count}`);
for (const duplicate of duplicates.slice(0, 15)) {
  console.log(
    `\n  [${duplicate.kind} ${duplicate.score.toFixed(2)}]` +
      `\n    keep  ${duplicate.keep.answer}  ::  ${duplicate.keep.clue}` +
      `\n    drop  ${duplicate.drop.answer}  ::  ${duplicate.drop.clue}`,
  );
}
if (duplicates.length > 15)
  console.log(`\n  … and ${duplicates.length - 15} more`);

// --- Leaks ------------------------------------------------------------------

const leaks = dupesOnly ? [] : findLeaks(candidates);
const disqualifying = leaks.filter((leak) => leak.disqualifying);

console.log(
  `\n\nANSWER IN THE QUESTION: ${leaks.length} flagged, ` +
    `${disqualifying.length} disqualifying`,
);
console.log(
  `  (a level 1 clue may hint; nothing at any level may name the answer)`,
);
for (const finding of disqualifying.slice(0, 15)) {
  console.log(
    `\n  [${finding.leak.severity} L${finding.level} cover=${finding.leak.coverage.toFixed(2)}]` +
      `\n    ${finding.answer}` +
      `\n    ${finding.clue}` +
      `\n    gives away: ${finding.leak.words.join(", ")}`,
  );
}
if (disqualifying.length > 15)
  console.log(`\n  … and ${disqualifying.length - 15} more`);

// --- Starved categories -----------------------------------------------------

const starved = db.starvedCategories(5);
if (starved.length > 0) {
  console.log(
    `\n\nTOO SHORT TO DEAL: ${starved.length} categories with fewer than five clues`,
  );
  for (const category of starved.slice(0, 10))
    console.log(`  ${String(category.clues).padStart(2)}  ${category.name}`);
}

// --- Output / fix -----------------------------------------------------------

const jsonPath = value("json");
if (jsonPath) {
  writeFileSync(
    jsonPath,
    `${JSON.stringify({ duplicates, leaks: disqualifying, starved }, null, 2)}\n`,
  );
  console.log(`\nWrote ${jsonPath}`);
}

const toDrop = new Set<string>();
for (const duplicate of duplicates) {
  if (duplicate.kind === "answer" && !dropAnswerDupes) continue;
  toDrop.add(duplicate.drop.id);
}
for (const finding of disqualifying) toDrop.add(finding.clueId);

const answerDupes = duplicates.filter((d) => d.kind === "answer").length;
if (answerDupes > 0 && !dropAnswerDupes) {
  console.log(
    `\n\nNote: ${answerDupes} answer collisions are reported above but will NOT ` +
      `be removed.\nThey are usually distinct questions that happen to share an ` +
      `answer, and the generator\nalready refuses to put two of them on the same ` +
      `board. Pass --drop-answer-dupes to delete them.`,
  );
}

if (!fix) {
  console.log(
    `\n\n${toDrop.size} clues would be removed. Nothing was changed - pass --fix to do it.`,
  );
  db.close();
  process.exit(0);
}

// Never remove a question somebody has already been asked: the ledger is the
// record of what a group has seen, and deleting a played clue would let it come
// back around.
const spent = db.spentClueIds();
const removable = [...toDrop].filter((id) => !spent.has(id));
const protectedCount = toDrop.size - removable.length;

const removed = db.deleteClues(removable);
const after = db.counts();
db.close();

console.log(`\n\nRemoved ${removed} clues.`);
if (protectedCount > 0)
  console.log(
    `Kept ${protectedCount} that have already been played - they are part of ` +
      `the record of what your group has seen.`,
  );
console.log(
  `Bank is now ${after.categories} categories, ${after.clues} clues ` +
    `(${after.verified} verified).`,
);
