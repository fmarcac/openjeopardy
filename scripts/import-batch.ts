/**
 * Import generated categories into the SQLite bank, through the detectors.
 *
 *   npx tsx scripts/import-batch.ts batch.json            # dry run: report only
 *   npx tsx scripts/import-batch.ts batch.json --write     # actually import
 *
 * The input is whatever a generation run produced:
 *
 *   { "writers":  [ { "categories": [...] }, ... ],
 *     "checkers": [ { "verdicts": [ { "clue": "...", "ok": true }, ... ] }, ... ] }
 *
 * or simply `{ "categories": [...] }`.
 *
 * Nothing is trusted on the way in. Every incoming clue is checked against the
 * bank *and against the rest of the batch* for duplicates, run past the
 * answer-leak detector, and marked `verified` only if a fact-checker actually
 * confirmed it. A clue nobody checked is imported unverified rather than
 * thrown away - it is worth keeping until someone can check it, and the
 * generator will not deal it in the meantime.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { BankDatabase } from "../server/bank-db.js";
import {
  findDuplicates,
  type DuplicateCandidate,
} from "../src/shared/duplicates.js";
import { findLeaks } from "../src/shared/leak.js";
import { fold } from "../src/shared/text.js";
import type { BankClue } from "../src/shared/bank.js";

const [inputPath] = process.argv
  .slice(2)
  .filter((arg) => !arg.startsWith("--"));
const write = process.argv.includes("--write");

if (!inputPath) {
  console.error("Usage: tsx scripts/import-batch.ts <batch.json> [--write]");
  process.exit(1);
}

/** `VLADARI STAROG EGIPTA` → `vladari-starog-egipta` */
function slug(text: string): string {
  return fold(text)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * A clue's identity is its text, not its position - so re-importing the same
 * question lands on the same row and keeps whatever fact-check it already had.
 */
function clueId(categoryId: string, clue: string): string {
  const digest = createHash("sha1")
    .update(clue.trim())
    .digest("hex")
    .slice(0, 8);
  return `${categoryId}-${digest}`;
}

interface IncomingClue {
  clue: string;
  answer: string;
  level: number;
}
interface IncomingCategory {
  name: string;
  tags?: string[];
  clues: IncomingClue[];
}

const raw: unknown = JSON.parse(readFileSync(inputPath, "utf8"));
const payload = raw as {
  writers?: { categories: IncomingCategory[] }[];
  checkers?: { verdicts: { clue: string; ok: boolean }[] }[];
  categories?: IncomingCategory[];
};

const incoming: IncomingCategory[] = [
  ...(payload.categories ?? []),
  ...(payload.writers ?? []).flatMap((batch) => batch.categories ?? []),
];

/** Clue texts a fact-checker actually confirmed. */
const confirmed = new Set<string>();
let checked = 0;
for (const batch of payload.checkers ?? []) {
  for (const verdict of batch.verdicts ?? []) {
    checked += 1;
    if (verdict.ok) confirmed.add(verdict.clue.trim());
  }
}

console.log(
  `Incoming: ${incoming.length} categories, ` +
    `${incoming.reduce((n, c) => n + (c.clues?.length ?? 0), 0)} clues`,
);
console.log(
  `Fact-check verdicts available: ${checked} (${confirmed.size} passed)\n`,
);

// --- Shape the batch --------------------------------------------------------

const db = new BankDatabase();
const existingIds = new Set(db.allClues().map((clue) => clue.id));
const takenCategoryIds = new Set(db.toBank().categories.map((c) => c.id));

interface Staged {
  categoryId: string;
  categoryName: string;
  tags: string[];
  clue: BankClue;
}

const staged: Staged[] = [];
const seenCategoryIds = new Set<string>();

for (const category of incoming) {
  if (!category?.name || !Array.isArray(category.clues)) continue;

  // A category name may legitimately repeat - that is allowed and even good -
  // but two *different* categories must not collide on an id, or the ledger
  // cannot tell them apart.
  let categoryId = slug(category.name);
  if (!categoryId) continue;
  if (seenCategoryIds.has(categoryId) || takenCategoryIds.has(categoryId)) {
    let n = 2;
    while (
      seenCategoryIds.has(`${categoryId}-${n}`) ||
      takenCategoryIds.has(`${categoryId}-${n}`)
    )
      n += 1;
    categoryId = `${categoryId}-${n}`;
  }
  seenCategoryIds.add(categoryId);

  for (const clue of category.clues) {
    if (!clue?.clue || !clue.answer) continue;
    const level = Math.min(5, Math.max(1, Math.round(clue.level ?? 1)));
    staged.push({
      categoryId,
      categoryName: category.name.trim(),
      tags: category.tags ?? [],
      clue: {
        id: clueId(categoryId, clue.clue),
        clue: clue.clue.trim(),
        answer: clue.answer.trim(),
        level,
        ...(confirmed.has(clue.clue.trim()) ? { verified: true } : {}),
      },
    });
  }
}

// --- Vet against the bank and against itself --------------------------------

const bankCandidates: DuplicateCandidate[] = db.allClues().map((clue) => ({
  id: clue.id,
  categoryId: clue.categoryId,
  clue: clue.clue,
  answer: clue.answer,
  level: clue.level,
  verified: clue.verified,
}));

const newCandidates: DuplicateCandidate[] = staged.map((entry) => ({
  id: entry.clue.id,
  categoryId: entry.categoryId,
  clue: entry.clue.clue,
  answer: entry.clue.answer,
  level: entry.clue.level,
  verified: entry.clue.verified ?? false,
}));

const newIds = new Set(newCandidates.map((c) => c.id));

// The bank goes in first, so `preferred` keeps what is already there when an
// incoming clue duplicates it.
const duplicates = findDuplicates([...bankCandidates, ...newCandidates]);
/*
 * Answer collisions are rejected on the way *in*, which is the opposite of the
 * policy `bank-audit.ts` applies to clues already in the bank - and the
 * difference is deliberate.
 *
 * In the bank, two clues sharing an answer are usually distinct questions that
 * happen to collide: `Mars` the planet and `Mars` the god. Deleting one of
 * those destroys work.
 *
 * In an incoming batch they are almost always redundancy. Writers working in
 * parallel cannot see each other's output, so several of them independently
 * wrote a Marco Polo clue, a Kublai Khan clue, a Mehmed II clue. Rejecting
 * those costs nothing: the bank already asks for that answer, and a second way
 * of asking adds no new question to a night. `--keep-answer-dupes` overrides
 * it if a batch really is full of homonyms.
 */
const keepAnswerDupes = process.argv.includes("--keep-answer-dupes");

const droppedByDuplicate = new Set(
  duplicates
    .filter((duplicate) => newIds.has(duplicate.drop.id))
    .filter((duplicate) => !(keepAnswerDupes && duplicate.kind === "answer"))
    .map((duplicate) => duplicate.drop.id),
);

const leaks = findLeaks([...bankCandidates, ...newCandidates]);
const droppedByLeak = new Set(
  leaks
    .filter((finding) => finding.disqualifying && newIds.has(finding.clueId))
    .map((finding) => finding.clueId),
);

const alreadyPresent = newCandidates.filter((c) =>
  existingIds.has(c.id),
).length;

const kept = staged.filter(
  (entry) =>
    !droppedByDuplicate.has(entry.clue.id) && !droppedByLeak.has(entry.clue.id),
);

const byKind = new Map<string, number>();
for (const duplicate of duplicates) {
  if (!droppedByDuplicate.has(duplicate.drop.id)) continue;
  byKind.set(duplicate.kind, (byKind.get(duplicate.kind) ?? 0) + 1);
}

console.log(`Rejected before import:`);
console.log(`  same clue text                   ${byKind.get("clue") ?? 0}`);
console.log(`  answer already in the bank       ${byKind.get("answer") ?? 0}`);
console.log(`  near-duplicate wording           ${byKind.get("near") ?? 0}`);
console.log(`  answer in the question           ${droppedByLeak.size}`);
console.log(`  already in the bank verbatim     ${alreadyPresent}`);

const byCategory = new Map<string, Staged[]>();
for (const entry of kept) {
  const bucket = byCategory.get(entry.categoryId);
  if (bucket) bucket.push(entry);
  else byCategory.set(entry.categoryId, [entry]);
}

/*
 * Short categories are imported, not discarded.
 *
 * A category needs five clues to be *dealt*, and vetting routinely leaves one
 * with three or four. Throwing those away would be the same mistake
 * `bankCategorySchema.clues` records not making: a short category is not
 * corrupt data, it is a category waiting to be topped up. The generator skips
 * it, `bank-audit` lists it, and the next generation run can fill it in.
 */
const all = [...byCategory.entries()];
const dealable = all.filter(([, entries]) => entries.length >= 5);
const short = all.length - dealable.length;

const keptClues = kept.length;
const keptVerified = kept.filter((entry) => entry.clue.verified).length;

console.log(
  `\nImportable: ${all.length} categories, ${keptClues} clues ` +
    `(${keptVerified} fact-checked, ${keptClues - keptVerified} awaiting a check)`,
);
console.log(
  `  ${dealable.length} are dealable now; ${short} are short of five clues ` +
    `and will be skipped until topped up.`,
);

if (!write) {
  console.log(`\nDry run. Nothing was written - pass --write to import.`);
  db.close();
  process.exit(0);
}

db.transaction(() => {
  for (const [categoryId, entries] of all) {
    const first = entries[0]!;
    db.upsertCategory({
      id: categoryId,
      name: first.categoryName,
      tags: first.tags,
    });
    for (const entry of entries) db.upsertClue(categoryId, entry.clue);
  }
});

const counts = db.counts();
db.close();

console.log(
  `\nImported. Bank is now ${counts.categories} categories, ${counts.clues} clues ` +
    `(${counts.verified} verified).`,
);
