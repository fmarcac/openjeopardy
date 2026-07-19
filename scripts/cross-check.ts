/**
 * Combines two independent fact-checks into one decision per claim.
 *
 * ReviewerA writes `verdict-NNN.json`, ReviewerB writes `verdict-reviewerB-NNN.json`, and
 * neither sees the other's answer. A claim is marked verified only when BOTH
 * pass it. Where they disagree the claim stays undealable - a disagreement is
 * the strongest available signal that something is shaky, and it costs nothing
 * to drop a question from a bank of thousands.
 *
 * With one checker, a confident mistake is indistinguishable from a fact. With
 * two, it usually isn't.
 *
 *   npx tsx scripts/cross-check.ts [--single]   # --single: trust one checker
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { bankSchema, type BankClue } from "../src/shared/bank.js";

const ROOT = resolve(import.meta.dirname, "..");
const BANK = resolve(ROOT, "questions", "bank.json");
const DIR = resolve(ROOT, "questions", "verify");

const single = process.argv.includes("--single");
/** Report what would change without touching the bank. */
const dryRun = process.argv.includes("--dry-run");
/**
 * Delete every clue either checker rejected, rather than merely leaving it
 * unverified. The bank is large enough that removing a doubtful question costs
 * nothing, and it keeps the file honest: what remains is what survived review.
 */
const drop = process.argv.includes("--drop");

type Call = "correct" | "incorrect" | "outdated" | "unsure";
interface Verdict {
  id: string;
  verdict: Call;
  note?: string;
}

/** Reads every verdict file the predicate accepts. */
function load(match: (file: string) => boolean): Map<string, Verdict> {
  const found = new Map<string, Verdict>();
  if (!existsSync(DIR)) return found;

  for (const file of readdirSync(DIR).filter(
    (name) => name.endsWith(".json") && match(name),
  )) {
    try {
      const parsed = JSON.parse(readFileSync(resolve(DIR, file), "utf8")) as {
        verdicts?: Verdict[];
      };
      for (const verdict of parsed.verdicts ?? []) {
        if (verdict?.id && verdict.verdict) found.set(verdict.id, verdict);
      }
    } catch (error) {
      console.error(
        `  Skipped unreadable ${file}: ${(error as Error).message}`,
      );
    }
  }
  return found;
}

// `verdict-reviewerB-NNN.json` also starts with `verdict-`, so ReviewerA's files are
// everything beginning with `verdict-` that is *not* a ReviewerB one.
const reviewerB = load((file) => file.startsWith("verdict-reviewerB-"));
const reviewerAOnly = load(
  (file) => file.startsWith("verdict-") && !file.startsWith("verdict-reviewerB-"),
);

const bank = bankSchema.parse(JSON.parse(readFileSync(BANK, "utf8")));

const tally = {
  bothPass: 0,
  bothFail: 0,
  disagreed: 0,
  onlyOneChecked: 0,
  unchecked: 0,
};
const disagreements: {
  id: string;
  category: string;
  clue: string;
  reviewerA: string;
  reviewerB: string;
  note?: string;
}[] = [];

const dropped: {
  id: string;
  category: string;
  clue: string;
  answer: string;
  reviewerA: string;
  reviewerB: string;
  note?: string;
}[] = [];

const categories = bank.categories.map((category) => {
  const clues: BankClue[] = [];

  for (const clue of category.clues) {
    const a = reviewerAOnly.get(clue.id);
    const b = reviewerB.get(clue.id);

    if (!a && !b) {
      tally.unchecked += 1;
      clues.push(clue);
      continue;
    }

    if (!a || !b) {
      tally.onlyOneChecked += 1;
      const lone = (a ?? b)!;
      // One checker is enough only if explicitly asked for.
      clues.push({ ...clue, verified: single && lone.verdict === "correct" });
      continue;
    }

    const aPass = a.verdict === "correct";
    const bPass = b.verdict === "correct";

    if (aPass && bPass) {
      tally.bothPass += 1;
      clues.push({ ...clue, verified: true });
      continue;
    }

    if (!aPass && !bPass) tally.bothFail += 1;
    else {
      tally.disagreed += 1;
      disagreements.push({
        id: clue.id,
        category: category.name,
        clue: clue.clue,
        reviewerA: a.verdict,
        reviewerB: b.verdict,
        ...(a.note || b.note ? { note: a.note ?? b.note } : {}),
      });
    }

    // Rejected by at least one checker. With --drop it leaves the bank
    // entirely; otherwise it stays but is never dealt.
    if (drop) {
      dropped.push({
        id: clue.id,
        category: category.name,
        clue: clue.clue,
        answer: clue.answer,
        reviewerA: a.verdict,
        reviewerB: b.verdict,
        ...(a.note || b.note ? { note: a.note ?? b.note } : {}),
      });
    } else {
      clues.push({ ...clue, verified: false });
    }
  }

  return { ...category, clues };
});

// Running this before every checker has reported would mark the unreviewed
// remainder as untrusted, so the dry run exists to inspect the tally safely.
if (!dryRun) {
  writeFileSync(
    BANK,
    `${JSON.stringify({ version: 1 as const, categories }, null, 2)}\n`,
  );
}

const verifiedClues = categories.reduce(
  (n, c) => n + c.clues.filter((q) => q.verified).length,
  0,
);
const dealableCategories = categories.filter(
  (c) => c.clues.filter((q) => q.verified).length >= 5,
).length;

console.log(`\n  Cross-check: ReviewerA vs ReviewerB`);
console.log(`  ${"both passed".padEnd(18)} ${tally.bothPass}`);
console.log(`  ${"both rejected".padEnd(18)} ${tally.bothFail}`);
console.log(`  ${"disagreed".padEnd(18)} ${tally.disagreed}`);
console.log(
  `  ${"only one checked".padEnd(18)} ${tally.onlyOneChecked}${single ? " (trusted)" : " (not trusted)"}`,
);
console.log(`  ${"never checked".padEnd(18)} ${tally.unchecked}`);

const bothChecked = tally.bothPass + tally.bothFail + tally.disagreed;
if (bothChecked > 0) {
  const agreement = ((tally.bothPass + tally.bothFail) / bothChecked) * 100;
  console.log(
    `\n  The two checkers agreed on ${agreement.toFixed(1)}% of the claims they both saw`,
  );
  console.log(
    `  Rejected by at least one: ${tally.bothFail + tally.disagreed} of ${bothChecked}`,
  );
}

if (drop) {
  const remaining = categories.reduce((n, c) => n + c.clues.length, 0);
  console.log(
    `\n  Removed from the bank: ${dropped.length} clues (${bank.categories.reduce((n, c) => n + c.clues.length, 0)} → ${remaining})`,
  );
  const starved = categories.filter((c) => c.clues.length < 5).length;
  if (starved > 0) {
    console.log(
      `  ${starved} categories now hold fewer than 5 clues and cannot be dealt`,
    );
  }
  if (!dryRun && dropped.length > 0) {
    writeFileSync(
      resolve(ROOT, "questions", "dropped.json"),
      `${JSON.stringify(dropped, null, 2)}\n`,
    );
    console.log(`  Their text is preserved in questions/dropped.json`);
  }
}

console.log(`\n  Verified clues: ${verifiedClues}`);
console.log(`  Categories able to field a full column: ${dealableCategories}`);
console.log(
  `  Games dealable from verified questions: ${Math.floor(dealableCategories / 13)}`,
);

if (disagreements.length > 0) {
  writeFileSync(
    resolve(ROOT, "questions", "disagreements.json"),
    `${JSON.stringify(disagreements, null, 2)}\n`,
  );
  console.log(`\n  Disagreements (first 15 of ${disagreements.length}):`);
  for (const row of disagreements.slice(0, 15)) {
    console.log(
      `    reviewerA=${row.reviewerA.padEnd(9)} reviewerB=${row.reviewerB.padEnd(9)} ${row.category} - ${row.clue.slice(0, 60)}`,
    );
    if (row.note) console.log(`        ${row.note.slice(0, 110)}`);
  }
  console.log(`\n  Full list in questions/disagreements.json`);
}

console.log();
