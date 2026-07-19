/**
 * Deals a game from the bank and writes it out as a normal game file.
 *
 * The host screen does this in-process, so this exists for the cases the button
 * can't cover: previewing a board before game night, printing one out, or
 * checking what the bank has left.
 *
 *   npx tsx scripts/generate-game.ts                    # preview, nothing written
 *   npx tsx scripts/generate-game.ts --out kviz.json    # write a game file
 *   npx tsx scripts/generate-game.ts --seed 42          # reproduce a board
 *   npx tsx scripts/generate-game.ts --record           # count it as played
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  bankSchema,
  emptyLedger,
  generateGame,
  ledgerSchema,
  remainingGames,
} from "../src/shared/bank.js";
import { allClues, parseGame } from "../src/shared/schema.js";

const ROOT = resolve(import.meta.dirname, "..");
const BANK = resolve(ROOT, "questions", "bank.json");
const LEDGER = resolve(ROOT, "questions", "ledger.json");

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}
const has = (name: string) => process.argv.includes(`--${name}`);

if (!existsSync(BANK)) {
  console.error(
    "No questions/bank.json. Build it first:\n  npx tsx scripts/build-bank.ts",
  );
  process.exit(1);
}

const bank = bankSchema.parse(JSON.parse(readFileSync(BANK, "utf8")));
const ledger = existsSync(LEDGER)
  ? ledgerSchema.parse(JSON.parse(readFileSync(LEDGER, "utf8")))
  : emptyLedger();

const anyVerified = bank.categories.some((category) =>
  category.clues.some((clue) => clue.verified === true),
);
const verifiedOnly = has("unverified") ? false : anyVerified;

const seed = Number(flag("seed") ?? Date.now() % 2 ** 31);

let dealt;
try {
  dealt = generateGame(bank, ledger, {
    seed,
    verifiedOnly,
    title: flag("title") ?? "Generirani kviz",
  });
} catch (error) {
  console.error(`\n  ${(error as Error).message}\n`);
  process.exit(1);
}

const parsed = parseGame(dealt.game);
if (!parsed.ok) {
  console.error("The bank produced a game that fails validation:");
  for (const problem of parsed.errors) console.error(`  ${problem}`);
  process.exit(1);
}

// --- Report -----------------------------------------------------------------

const clues = parsed.game.rounds.flatMap(allClues);
console.log(`\n  ${parsed.game.title}   (seed ${seed})`);
console.log(
  `  ${verifiedOnly ? "Fact-checked questions only" : "INCLUDES UNVERIFIED QUESTIONS"}`,
);

for (const round of parsed.game.rounds) {
  console.log(`\n  ${round.name}`);
  for (const category of round.categories) {
    const marks = category.clues
      .map((clue) => (clue.dailyDouble ? "★" : "·"))
      .join("");
    console.log(`    ${category.name.padEnd(26)} ${marks}`);
  }
}
console.log(`\n  FINAL - ${parsed.game.final.category}`);
console.log(`    ${parsed.game.final.clue}`);
console.log(`    → ${parsed.game.final.answer}`);
console.log(
  `\n  ${clues.length + 1} clues · ${clues.filter((clue) => clue.dailyDouble).length} Daily Doubles`,
);
console.log(
  `  Bank has roughly ${remainingGames(bank, ledger, { verifiedOnly })} more games in it\n`,
);

const out = flag("out");
if (out) {
  const path = resolve(process.cwd(), out);
  writeFileSync(path, `${JSON.stringify(dealt.game, null, 2)}\n`);
  console.log(`  Written to ${path}\n`);
}

if (has("record")) {
  ledger.games.push({
    id: `g${Date.now().toString(36)}`,
    playedAt: new Date().toISOString(),
    title: dealt.game.title,
    categoryIds: [...dealt.categoryIds],
    clueIds: [...dealt.clueIds],
  });
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
  console.log(
    "  Recorded as played - these questions will not come up again.\n",
  );
}
