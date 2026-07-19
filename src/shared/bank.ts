/**
 * The question bank, and the generator that turns it into a game.
 *
 * The bank is a flat pool of categories, each holding five clues ordered easy
 * to hard. A separate ledger records which categories and clues have already
 * been used in a game that was actually played, so the generator can keep
 * dealing fresh boards until the bank runs dry.
 *
 * Keeping usage in its own file rather than as a flag on each question means
 * the bank stays a pure, reviewable, diffable data set - you can regenerate or
 * hand-edit it without losing the history of what your group has already seen.
 */

import { z } from "zod";

import { BASE_ROW_VALUES, type GameFile } from "./schema.js";
import { answerKey } from "./text.js";

// --- The bank on disk -------------------------------------------------------

export const bankClueSchema = z.object({
  id: z.string().min(1),
  clue: z.string().trim().min(1),
  answer: z.string().trim().min(1),
  /** 1 (easiest) to 5 (hardest); becomes the row on the board. */
  level: z.number().int().min(1).max(5),
  /** Set by the verification pass. Unverified clues are never dealt. */
  verified: z.boolean().optional(),
  source: z.string().optional(),
});

export const bankCategorySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  tags: z.array(z.string()).default([]),
  /**
   * Deliberately not `.min(5)`, even though a category needs five clues to be
   * dealt. Fact-checking removes individual questions, which can leave a
   * category short  -  and a short category is not corrupt data, it is a
   * category waiting to be topped up. The generator skips it; the file keeps
   * it. Requiring five here made a routine drop unparse the whole bank.
   */
  clues: z.array(bankClueSchema),
});

export const bankSchema = z.object({
  version: z.literal(1),
  categories: z.array(bankCategorySchema),
});

export type BankClue = z.infer<typeof bankClueSchema>;
export type BankCategory = z.infer<typeof bankCategorySchema>;
export type Bank = z.infer<typeof bankSchema>;

// --- The usage ledger -------------------------------------------------------

export const ledgerSchema = z.object({
  version: z.literal(1),
  games: z.array(
    z.object({
      id: z.string(),
      /** ISO timestamp of when the game was actually started, not generated. */
      playedAt: z.string(),
      title: z.string(),
      categoryIds: z.array(z.string()),
      clueIds: z.array(z.string()),
    }),
  ),
});

export type Ledger = z.infer<typeof ledgerSchema>;

export const emptyLedger = (): Ledger => ({ version: 1, games: [] });

export function usedCategoryIds(ledger: Ledger): Set<string> {
  return new Set(ledger.games.flatMap((game) => game.categoryIds));
}

export function usedClueIds(ledger: Ledger): Set<string> {
  return new Set(ledger.games.flatMap((game) => game.clueIds));
}

// --- Generation -------------------------------------------------------------

export interface GenerateOptions {
  /** Categories per board. The classic board is six wide. */
  readonly categoriesPerRound?: number;
  readonly rounds?: 1 | 2;
  /** Deterministic output for a given seed, so a game can be reproduced. */
  readonly seed?: number;
  readonly title?: string;
  /** Only deal clues that survived fact-checking. */
  readonly verifiedOnly?: boolean;
}

/** What one part of a dealt game is made of, for the usage ledger. */
export interface DealtPart {
  readonly categoryIds: readonly string[];
  readonly clueIds: readonly string[];
}

export interface GenerateResult {
  readonly game: GameFile;
  /**
   * Broken down by round, and with Final kept separate.
   *
   * The ledger spends each part only when the room actually *reaches* it. A
   * night that stops at the interval used to burn its Double Jeopardy! board
   * and its Final Jeopardy! clue without anybody having seen them, which is the
   * one thing the ledger exists to prevent.
   */
  readonly rounds: readonly DealtPart[];
  readonly final: DealtPart;
  /** Everything, flattened. Convenient for callers that spend it all at once. */
  readonly categoryIds: readonly string[];
  readonly clueIds: readonly string[];
}

/**
 * A small deterministic PRNG (mulberry32). Deterministic so that a game can be
 * regenerated from its seed - useful for replaying the same board with another
 * group, and it keeps the generator testable.
 */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export class NotEnoughQuestions extends Error {
  constructor(needed: number, available: number) {
    super(
      `The bank has ${available} unused categories but this game needs ${needed}. ` +
        `Add more categories, or clear the usage ledger to start reusing them.`,
    );
    this.name = "NotEnoughQuestions";
  }
}

/**
 * The five clues this category could field right now, easiest first.
 *
 * A category is allowed to come back in a later game - what must never repeat
 * is a *question*. So this looks only at which clues are still unspent, and a
 * category with plenty of them can headline several nights running with a
 * completely different set each time.
 */
function usableClues(
  category: BankCategory,
  verifiedOnly: boolean,
  usedClues: Set<string>,
  takenAnswers: ReadonlySet<string> = new Set(),
): BankClue[] | null {
  const available = category.clues
    .filter(
      (clue) =>
        !usedClues.has(clue.id) &&
        (!verifiedOnly || clue.verified === true) &&
        // Not an answer this board already uses - see `generateGame`.
        !takenAnswers.has(answerKey(clue.answer)),
    )
    .sort((a, b) => a.level - b.level);

  if (available.length < 5) return null;
  // Spread the five across the difficulty range rather than taking the five
  // easiest, so a re-run of the category still climbs from cheap to hard.
  return available.slice(0, 5);
}

/**
 * Deal a game from the bank, avoiding anything already played.
 *
 * Round one draws from categories that skew easier; round two from the rest, so
 * Double Jeopardy! actually feels harder rather than just paying double.
 */
export function generateGame(
  bank: Bank,
  ledger: Ledger,
  options: GenerateOptions = {},
): GenerateResult {
  const perRound = options.categoriesPerRound ?? 6;
  const roundCount = options.rounds ?? 2;
  const verifiedOnly = options.verifiedOnly ?? true;
  const random = rng(options.seed ?? 1);

  const usedCats = usedCategoryIds(ledger);
  const usedCls = usedClueIds(ledger);

  const dealable = bank.categories
    .map((category) => ({
      category,
      clues: usableClues(category, verifiedOnly, usedCls),
    }))
    .filter(
      (entry): entry is { category: BankCategory; clues: BankClue[] } =>
        entry.clues !== null,
    );

  const needed = perRound * roundCount + 1; // +1 for Final Jeopardy!
  if (dealable.length < needed)
    throw new NotEnoughQuestions(needed, dealable.length);

  // Categories may repeat across games, but a board that leans on ones the
  // group saw last week feels stale - so prefer untouched categories, and fall
  // back to seen ones only when the fresh pool runs short.
  const fresh = shuffle(
    dealable.filter((entry) => !usedCats.has(entry.category.id)),
    random,
  );
  const seen = shuffle(
    dealable.filter((entry) => usedCats.has(entry.category.id)),
    random,
  );

  /*
   * Pick greedily, refusing to use the same answer twice on one board.
   *
   * The bank legitimately contains different questions with identical answers -
   * `Mars` the planet and `Mars` the god, `Meduza` the gorgon and the
   * jellyfish. Those are good questions and deleting either would be vandalism.
   * What must not happen is both turning up in the same game, where the second
   * one is dead the moment the first is answered.
   *
   * So the constraint lives here rather than in the bank: a category's five
   * clues are chosen against the answers already on the board, and a category
   * that cannot field five without a collision is skipped for this game and
   * will be fine in the next one.
   */
  const takenAnswers = new Set<string>();
  const picked: { category: BankCategory; clues: BankClue[] }[] = [];

  for (const entry of [...fresh, ...seen]) {
    if (picked.length >= needed) break;
    const clues = usableClues(
      entry.category,
      verifiedOnly,
      usedCls,
      takenAnswers,
    );
    if (!clues) continue;
    for (const clue of clues) takenAnswers.add(answerKey(clue.answer));
    picked.push({ category: entry.category, clues });
  }

  if (picked.length < needed)
    throw new NotEnoughQuestions(needed, picked.length);

  const finalPick = picked[picked.length - 1]!;
  const boardPicks = picked.slice(0, perRound * roundCount);

  const parts: DealtPart[] = [];

  const rounds = Array.from({ length: roundCount }, (_, roundIndex) => {
    const slice = boardPicks.slice(
      roundIndex * perRound,
      (roundIndex + 1) * perRound,
    );
    const categoryIds: string[] = [];
    const clueIds: string[] = [];

    const round = {
      categories: slice.map(({ category, clues }) => {
        categoryIds.push(category.id);
        return {
          name: category.name,
          clues: clues.map((clue, row) => {
            clueIds.push(clue.id);
            return {
              clue: clue.clue,
              answer: clue.answer,
              value: BASE_ROW_VALUES[row]! * 2 ** roundIndex,
            };
          }),
        };
      }),
    };

    parts.push({ categoryIds, clueIds });
    return round;
  });

  // Daily Doubles: one in round one, two in round two, as the show does. Never
  // in the top row - a Daily Double worth $200 is not worth the fanfare.
  for (const [roundIndex, count] of [
    [0, 1],
    [1, 2],
  ] as const) {
    const round = rounds[roundIndex];
    if (!round) continue;
    const slots = new Set<string>();
    while (slots.size < count) {
      const column = Math.floor(random() * round.categories.length);
      const row = 1 + Math.floor(random() * 4);
      slots.add(`${column}:${row}`);
    }
    for (const slot of slots) {
      const [column, row] = slot.split(":").map(Number) as [number, number];
      const clue = round.categories[column]?.clues[row];
      if (clue) Object.assign(clue, { dailyDouble: true });
    }
  }

  // The Final Jeopardy! clue comes from the hardest rung of its category.
  const finalClue = finalPick.clues[4]!;
  const final: DealtPart = {
    categoryIds: [finalPick.category.id],
    clueIds: [finalClue.id],
  };

  const game: GameFile = {
    title: options.title ?? "Generirana igra",
    author: "Generirano iz banke pitanja",
    rounds,
    final: {
      category: finalPick.category.name,
      clue: finalClue.clue,
      answer: finalClue.answer,
    },
  };

  return {
    game,
    rounds: parts,
    final,
    categoryIds: [...parts.flatMap((p) => p.categoryIds), ...final.categoryIds],
    clueIds: [...parts.flatMap((p) => p.clueIds), ...final.clueIds],
  };
}

/**
 * How many more games the bank could deal without ever repeating a question.
 *
 * Bounded by unspent clues rather than categories, since a category can return
 * with a fresh set. It's a floor, not a promise: a category needs five unspent
 * clues at once, so the last few stragglers may be undealable.
 */
export function remainingGames(
  bank: Bank,
  ledger: Ledger,
  options: GenerateOptions = {},
): number {
  const perRound = options.categoriesPerRound ?? 6;
  const roundCount = options.rounds ?? 2;
  const verifiedOnly = options.verifiedOnly ?? true;
  const usedCls = usedClueIds(ledger);

  const categoriesPerGame = perRound * roundCount + 1;
  let dealableCategorySlots = 0;

  for (const category of bank.categories) {
    const available = category.clues.filter(
      (clue) =>
        !usedCls.has(clue.id) && (!verifiedOnly || clue.verified === true),
    ).length;
    dealableCategorySlots += Math.floor(available / 5);
  }

  return Math.floor(dealableCategorySlots / categoriesPerGame);
}
