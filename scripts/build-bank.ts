/**
 * Merges the raw question files into `questions/bank.json`.
 *
 * The raw files are written independently, so this is where the bank gets the
 * properties it needs as a whole rather than in pieces: stable ids, no repeated
 * answers anywhere, and a shape the generator can actually deal from.
 *
 * Everything it rejects is reported rather than silently dropped - a question
 * bank that quietly loses half its content is worse than one that complains.
 *
 *   npx tsx scripts/build-bank.ts [--quiet]
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename, resolve } from "node:path";

import {
  bankSchema,
  type Bank,
  type BankCategory,
  type BankClue,
} from "../src/shared/bank.js";

const ROOT = resolve(import.meta.dirname, "..");
const RAW_DIR = resolve(ROOT, "questions", "raw");
const OUT = resolve(ROOT, "questions", "bank.json");
const DROPPED = resolve(ROOT, "questions", "dropped.json");

/**
 * A clue's identity is its text, not its position.
 *
 * Position-derived ids meant that rebuilding the bank renumbered everything and
 * orphaned every fact-check verdict - thousands of checks thrown away to add
 * one question. Hashing the clue means a rebuild keeps its homework.
 */
function clueId(categoryId: string, clue: string): string {
  const digest = createHash("sha1")
    .update(clue.trim())
    .digest("hex")
    .slice(0, 8);
  return `${categoryId}-${digest}`;
}

/** Clue text, normalised enough to match the same question across rebuilds. */
function clueKey(clue: string): string {
  return clue.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * What the previous bank already knew: which clues survived fact-checking, and
 * which were thrown out. Both are keyed by clue text so they survive a rebuild.
 */
function priorKnowledge(): {
  verified: Map<string, boolean>;
  rejected: Set<string>;
} {
  const verified = new Map<string, boolean>();
  const rejected = new Set<string>();

  if (existsSync(OUT)) {
    try {
      const previous = bankSchema.parse(JSON.parse(readFileSync(OUT, "utf8")));
      for (const category of previous.categories) {
        for (const clue of category.clues) {
          if (clue.verified !== undefined)
            verified.set(clueKey(clue.clue), clue.verified);
        }
      }
    } catch {
      /* an unreadable previous bank just means starting the checks over */
    }
  }

  if (existsSync(DROPPED)) {
    try {
      const gone = JSON.parse(readFileSync(DROPPED, "utf8")) as {
        clue?: string;
      }[];
      for (const entry of gone) {
        if (entry.clue) rejected.add(clueKey(entry.clue));
      }
    } catch {
      /* ignore */
    }
  }

  return { verified, rejected };
}

const prior = priorKnowledge();
let carriedVerified = 0;
let blockedByPriorRejection = 0;

const QUESTION_WORDS =
  /^(tko|što|sto|koji|koja|koje|kojeg|kojem|kojih|čiji|čija|gdje|kada|kamo|koliko)\b/i;
const DIACRITICS = /[čćđšžČĆĐŠŽ]/;
/** Latin letters that Croatian words very often need a diacritic on. */
const SUSPICIOUS_ASCII =
  /\b(cesto|zena|drzava|rijec|covjek|ziv|sto godina|nesto|vise|zivot|drustvo|zemlja u kojoj)\b/i;

interface Rejection {
  file: string;
  category: string;
  reason: string;
  detail?: string;
}

const rejections: Rejection[] = [];
const warnings: Rejection[] = [];

/** `SVJETSKI GLAVNI GRADOVI` → `svjetski-glavni-gradovi` */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/č/g, "c")
    .replace(/ć/g, "c")
    .replace(/đ/g, "d")
    .replace(/š/g, "s")
    .replace(/ž/g, "z")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Answers compare equal if they differ only by case, punctuation or spacing. */
function normalizeAnswer(answer: string): string {
  return answer
    .toLowerCase()
    .replace(/č/g, "c")
    .replace(/ć/g, "c")
    .replace(/đ/g, "d")
    .replace(/š/g, "s")
    .replace(/ž/g, "z")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function readRaw(): { file: string; categories: unknown[] }[] {
  if (!existsSync(RAW_DIR)) return [];
  return readdirSync(RAW_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const path = resolve(RAW_DIR, name);
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as {
          categories?: unknown[];
        };
        return { file: basename(name), categories: parsed.categories ?? [] };
      } catch (error) {
        rejections.push({
          file: name,
          category: "(whole file)",
          reason: "not valid JSON",
          detail: (error as Error).message,
        });
        return { file: basename(name), categories: [] };
      }
    });
}

const seenAnswers = new Map<string, string>();
const seenClues = new Set<string>();
const seenCategoryIds = new Set<string>();

function buildCategory(raw: unknown, file: string): BankCategory | null {
  const input = raw as {
    name?: string;
    tags?: string[];
    clues?: { clue?: string; answer?: string; level?: number }[];
  };
  const name = input.name?.trim();

  if (!name) {
    rejections.push({ file, category: "(unnamed)", reason: "has no name" });
    return null;
  }
  if (!Array.isArray(input.clues) || input.clues.length < 5) {
    rejections.push({
      file,
      category: name,
      reason: `has ${input.clues?.length ?? 0} clues, needs 5`,
    });
    return null;
  }
  if (name.length > 26) {
    warnings.push({
      file,
      category: name,
      reason: "name may be too long for a board tile",
    });
  }

  let id = slug(name);
  if (seenCategoryIds.has(id)) {
    // Two files landed on the same category name. Keep both, but the ids have
    // to differ or the ledger cannot tell them apart.
    let n = 2;
    while (seenCategoryIds.has(`${id}-${n}`)) n += 1;
    id = `${id}-${n}`;
  }

  // Vet each clue on its own. A single repeated answer used to cost the whole
  // category - five good questions thrown away because one of them collided
  // with something in another file. Now only the offending clue is dropped.
  const kept: { clue: string; answer: string; level: number; key: string }[] =
    [];

  for (const candidate of [...input.clues].sort(
    (a, b) => (a.level ?? 9) - (b.level ?? 9),
  )) {
    const clueText = candidate.clue?.trim();
    const answer = candidate.answer?.trim();
    if (!clueText || !answer) continue;

    const key = normalizeAnswer(answer);
    const owner = seenAnswers.get(key);

    if (owner) {
      warnings.push({
        file,
        category: name,
        reason: `dropped a clue whose answer is already in "${owner}"`,
        detail: answer,
      });
      continue;
    }
    if (
      seenClues.has(clueText.toLowerCase()) ||
      kept.some((entry) => entry.key === key)
    ) {
      warnings.push({
        file,
        category: name,
        reason: "dropped a duplicate clue",
        detail: clueText,
      });
      continue;
    }
    if (!QUESTION_WORDS.test(answer.replace(/^["'(]*/, ""))) {
      warnings.push({
        file,
        category: name,
        reason: "dropped a clue whose answer is not a question",
        detail: answer,
      });
      continue;
    }
    if (clueText.endsWith("?")) {
      warnings.push({
        file,
        category: name,
        reason: "dropped a clue that was itself a question",
        detail: clueText,
      });
      continue;
    }
    if (SUSPICIOUS_ASCII.test(clueText) || SUSPICIOUS_ASCII.test(answer)) {
      warnings.push({
        file,
        category: name,
        reason: "looks like it is missing diacritics",
        detail: clueText,
      });
    }

    // A question the fact-check already threw out must not come back in
    // through a rebuild.
    if (prior.rejected.has(clueKey(clueText))) {
      blockedByPriorRejection += 1;
      continue;
    }

    kept.push({ clue: clueText, answer, level: candidate.level ?? 3, key });
  }

  if (kept.length < 5) {
    rejections.push({
      file,
      category: name,
      reason: `only ${kept.length} usable clues after de-duplication, needs 5`,
    });
    return null;
  }

  /*
   * Keep every surviving clue, not just the first five.
   *
   * The writers produced seven per category precisely so there would be slack.
   * Trimming to five here spent all of it on de-duplication and left none for
   * fact-checking, so removing a single wrong question later killed the whole
   * category. The spares stay in the file; the generator picks five from
   * whatever is unspent and still verified.
   */
  const clues: BankClue[] = kept
    .sort((a, b) => a.level - b.level)
    .map((entry) => {
      seenAnswers.set(entry.key, name);
      seenClues.add(entry.clue.toLowerCase());

      const wasVerified = prior.verified.get(clueKey(entry.clue));
      if (wasVerified !== undefined) carriedVerified += 1;

      return {
        id: clueId(id, entry.clue),
        clue: entry.clue,
        answer: entry.answer,
        // Clamped because the board has five rows; the generator spreads
        // whatever it is given across them in difficulty order.
        level: Math.min(5, Math.max(1, Math.round(entry.level))) as
          1 | 2 | 3 | 4 | 5,
        ...(wasVerified !== undefined ? { verified: wasVerified } : {}),
      };
    });

  seenCategoryIds.add(id);
  return { id, name: name.toUpperCase(), tags: input.tags ?? [], clues };
}

// --- Build ------------------------------------------------------------------

const files = readRaw();
const categories: BankCategory[] = [];

for (const { file, categories: raw } of files) {
  for (const entry of raw) {
    const built = buildCategory(entry, file);
    if (built) categories.push(built);
  }
}

const bank: Bank = { version: 1, categories };
const validated = bankSchema.safeParse(bank);
if (!validated.success) {
  console.error("The assembled bank does not satisfy its own schema:");
  for (const issue of validated.error.issues.slice(0, 10)) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

writeFileSync(OUT, `${JSON.stringify(bank, null, 2)}\n`);

// --- Report -----------------------------------------------------------------

const quiet = process.argv.includes("--quiet");
const clueCount = categories.reduce(
  (sum, category) => sum + category.clues.length,
  0,
);
const withDiacritics = categories.filter((category) =>
  category.clues.some(
    (clue) => DIACRITICS.test(clue.clue) || DIACRITICS.test(clue.answer),
  ),
).length;

console.log(
  `\n  Bank built: ${categories.length} categories, ${clueCount} clues`,
);
console.log(`  Source files: ${files.length}`);
console.log(
  `  Categories containing Croatian diacritics: ${withDiacritics}/${categories.length}`,
);
console.log(
  `  Fact-check verdicts carried over from the previous bank: ${carriedVerified}`,
);
console.log(
  `  Previously-rejected questions kept out: ${blockedByPriorRejection}`,
);
console.log(`  Rejected: ${rejections.length}   Warnings: ${warnings.length}`);

if (!quiet && rejections.length > 0) {
  console.log("\n  Rejected categories:");
  const byReason = new Map<string, number>();
  for (const rejection of rejections) {
    const key = rejection.reason
      .replace(/"[^"]*"/, '"…"')
      .replace(/level \d/, "level N");
    byReason.set(key, (byReason.get(key) ?? 0) + 1);
  }
  for (const [reason, count] of [...byReason].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(count).padStart(4)}  ${reason}`);
  }
  console.log("\n  First few in detail:");
  for (const rejection of rejections.slice(0, 8)) {
    console.log(
      `    ${rejection.file} › ${rejection.category}: ${rejection.reason}`,
    );
    if (rejection.detail)
      console.log(`      ${rejection.detail.slice(0, 100)}`);
  }
}

if (!quiet && warnings.length > 0) {
  console.log(`\n  Warnings (kept, but worth a look):`);
  for (const warning of warnings.slice(0, 8)) {
    console.log(`    ${warning.category}: ${warning.reason}`);
  }
  if (warnings.length > 8) console.log(`    …and ${warnings.length - 8} more`);
}

console.log(`\n  Written to ${OUT.replace(ROOT + "/", "")}\n`);
