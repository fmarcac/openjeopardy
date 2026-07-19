/**
 * Fold two models' verdicts back into the bank.
 *
 *   npx tsx scripts/verify-apply.ts            # report, change nothing
 *   npx tsx scripts/verify-apply.ts --write    # mark the survivors verified
 *   npx tsx scripts/verify-apply.ts --write --drop   # …and delete the rejects
 *
 * Reads `verdict-NNN.json` (ReviewerA) and `verdict-reviewerB-NNN.json` (ReviewerB) from
 * questions/verify/ and applies this rule:
 *
 *   both say correct                → verified
 *   either says incorrect/outdated  → rejected
 *   anything else                   → left unverified, kept in the bank
 *
 * **Only agreement counts as verification.** One model checking twice tells you
 * almost nothing; two models checking separately disagree precisely where a
 * claim is shaky. A previous run of this on an earlier bank found one checker
 * alone rejecting 0.2% of claims and the pair rejecting 4.6% - a twelvefold
 * difference, all of it real errors the single checker had waved through.
 *
 * Silence is not assent: a claim only one model reached stays unverified, and
 * unverified clues are never dealt.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { BankDatabase } from "../server/bank-db.js";

const ROOT = resolve(import.meta.dirname, "..");
/**
 * ReviewerB works inside `questions/verify/`, so nothing it must not see may live
 * there.
 *
 * This is not hypothetical. On the first run ReviewerB was found doing
 * `sed -n '1,240p' questions/verify/verdict-002.json` - reading ReviewerA's
 * completed verdicts for the very batch it was checking - and grepping an
 * `archive/` directory of verdicts from an earlier session. Two models that can
 * read each other's homework are one model with extra steps, and the agreement
 * rate they produce is worthless.
 *
 * So ReviewerA's verdicts land outside the ReviewerB working directory, and
 * `verify-reviewerB.sh` refuses to start if anything strays back into it.
 */
const REVIEWER_B_DIR = resolve(ROOT, "questions", "verify");
const REVIEWER_A_DIR = resolve(ROOT, "questions", "verdicts-reviewerA");

const write = process.argv.includes("--write");
const drop = process.argv.includes("--drop");

type Verdict = "correct" | "incorrect" | "outdated" | "unsure";
interface VerdictFile {
  verdicts?: { id: string; verdict: Verdict; note?: string }[];
}

/**
 * Read every verdict file whose name matches.
 *
 * Matched on a full pattern rather than a prefix: `verdict-reviewerB-007.json` also
 * *starts with* `verdict-`, so a prefix test would fold ReviewerB's opinions into
 * ReviewerA's and make the two models agree with themselves.
 */
function read(
  dir: string,
  pattern: RegExp,
): Map<string, { verdict: Verdict; note?: string }> {
  const out = new Map<string, { verdict: Verdict; note?: string }>();
  if (!existsSync(dir)) return out;

  for (const file of readdirSync(dir)) {
    if (!pattern.test(file)) continue;
    let parsed: VerdictFile;
    try {
      parsed = JSON.parse(
        readFileSync(resolve(dir, file), "utf8"),
      ) as VerdictFile;
    } catch {
      console.warn(`  ! ${file} is not valid JSON - skipped`);
      continue;
    }
    for (const entry of parsed.verdicts ?? []) {
      if (entry?.id && entry.verdict) {
        out.set(entry.id, {
          verdict: entry.verdict,
          ...(entry.note ? { note: entry.note } : {}),
        });
      }
    }
  }
  return out;
}

const reviewerA = read(REVIEWER_A_DIR, /^verdict-\d+\.json$/);
const reviewerB = read(REVIEWER_B_DIR, /^verdict-reviewerB-\d+\.json$/);

const db = new BankDatabase();
const unverified = db.allClues().filter((clue) => !clue.verified);

console.log(`Unchecked clues in the bank: ${unverified.length}`);
console.log(`Verdicts - ReviewerA: ${reviewerA.size}, ReviewerB: ${reviewerB.size}\n`);

const bothCorrect: string[] = [];
const rejected: {
  id: string;
  by: string;
  note?: string;
  clue: string;
  answer: string;
}[] = [];
const undecided: string[] = [];
let bothSaw = 0;
let agreed = 0;

for (const clue of unverified) {
  const a = reviewerA.get(clue.id);
  const b = reviewerB.get(clue.id);

  if (a && b) {
    bothSaw += 1;
    if (a.verdict === b.verdict) agreed += 1;
  }

  const bad = (v?: { verdict: Verdict }) =>
    v?.verdict === "incorrect" || v?.verdict === "outdated";

  if (bad(a) || bad(b)) {
    const by = bad(a) && bad(b) ? "both" : bad(a) ? "ReviewerA" : "ReviewerB";
    rejected.push({
      id: clue.id,
      by,
      ...((bad(a) ? a?.note : b?.note)
        ? { note: bad(a) ? a?.note : b?.note }
        : {}),
      clue: clue.clue,
      answer: clue.answer,
    });
    continue;
  }

  if (a?.verdict === "correct" && b?.verdict === "correct") {
    bothCorrect.push(clue.id);
    continue;
  }

  undecided.push(clue.id);
}

console.log(`Both models passed it     ${bothCorrect.length}`);
console.log(`Either model rejected it  ${rejected.length}`);
console.log(
  `Not settled by both       ${undecided.length}  (stays unverified)`,
);
if (bothSaw > 0) {
  console.log(
    `\nAgreement where both looked: ${((agreed / bothSaw) * 100).toFixed(1)}% of ${bothSaw}`,
  );
  const byWhom = rejected.reduce<Record<string, number>>((acc, r) => {
    acc[r.by] = (acc[r.by] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`Rejections by: ${JSON.stringify(byWhom)}`);
}

for (const r of rejected.slice(0, 12)) {
  console.log(`\n  [${r.by}] ${r.answer}\n    ${r.clue}\n    ${r.note ?? ""}`);
}
if (rejected.length > 12) console.log(`\n  … and ${rejected.length - 12} more`);

writeFileSync(
  resolve(ROOT, "questions", "rejected.json"),
  `${JSON.stringify({ rejected }, null, 2)}\n`,
);
console.log(
  `\nEvery rejection and its reasoning written to questions/rejected.json`,
);

if (!write) {
  console.log(`\nDry run. Nothing was changed - pass --write to apply.`);
  db.close();
  process.exit(0);
}

const verified = db.setVerified(bothCorrect, true);
let removed = 0;
if (drop) {
  const spent = db.spentClueIds();
  removed = db.deleteClues(
    rejected.map((r) => r.id).filter((id) => !spent.has(id)),
  );
}

const counts = db.counts();
db.close();

console.log(`\nMarked ${verified} clues verified.`);
if (drop) console.log(`Deleted ${removed} rejected clues.`);
console.log(
  `Bank: ${counts.categories} categories, ${counts.clues} clues (${counts.verified} verified).`,
);
