/**
 * The custom-game file format, and the validator that turns an untrusted JSON
 * blob into a normalized `Game`.
 *
 * Authoring rules that this file encodes:
 *   - A game has one or two rounds (Jeopardy!, then Double Jeopardy!).
 *   - Every category in a round must have the same number of clues, because the
 *     board is a grid and a ragged grid has holes in it.
 *   - Clue values are derived from the row and the round, the way the show does
 *     it, unless the author overrides them explicitly.
 *   - Final Jeopardy! is required. A game without it just stops, which is worse
 *     than making the author write one.
 */

import { z } from "zod";

/** Row values for round 1. Round 2 doubles them, hence the name of the round. */
export const BASE_ROW_VALUES = [200, 400, 600, 800, 1000] as const;

const nonEmpty = (label: string) =>
  z.string().trim().min(1, `${label} cannot be empty`);

const mediaUrl = z
  .string()
  .trim()
  .min(1)
  .describe("An http(s) URL, a path relative to the game file, or a data: URI");

const clueSchema = z
  .object({
    clue: nonEmpty("clue"),
    answer: nonEmpty("answer"),
    /** Overrides the value derived from this clue's row. */
    value: z.number().int().positive().optional(),
    dailyDouble: z.boolean().optional(),
    image: mediaUrl.optional(),
    audio: mediaUrl.optional(),
  })
  .strict();

const categorySchema = z
  .object({
    name: nonEmpty("category name"),
    clues: z
      .array(clueSchema)
      .min(3, "a category needs at least 3 clues")
      .max(5, "a category cannot have more than 5 clues"),
  })
  .strict();

const roundSchema = z
  .object({
    name: z.string().trim().optional(),
    categories: z
      .array(categorySchema)
      .min(2, "a round needs at least 2 categories")
      .max(6, "a round cannot have more than 6 categories"),
  })
  .strict()
  .superRefine((round, ctx) => {
    const [first, ...rest] = round.categories;
    if (!first) return;
    const expected = first.clues.length;
    rest.forEach((category, i) => {
      if (category.clues.length !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["categories", i + 1, "clues"],
          message: `has ${category.clues.length} clues but the first category has ${expected}; every category in a round must be the same height`,
        });
      }
    });
  });

const finalSchema = z
  .object({
    category: nonEmpty("final category"),
    clue: nonEmpty("final clue"),
    answer: nonEmpty("final answer"),
    image: mediaUrl.optional(),
    audio: mediaUrl.optional(),
  })
  .strict();

export const gameFileSchema = z
  .object({
    title: nonEmpty("title"),
    author: z.string().trim().optional(),
    rounds: z
      .array(roundSchema)
      .min(1, "a game needs at least one round")
      .max(2, "a game cannot have more than two rounds"),
    final: finalSchema,
  })
  .strict();

export type GameFile = z.infer<typeof gameFileSchema>;

// --- Normalized shapes the rest of the app actually consumes -----------------

export interface Clue {
  /** Stable board coordinate, e.g. `r0c3q2`. Used as the key for "already played". */
  readonly id: string;
  readonly clue: string;
  readonly answer: string;
  readonly value: number;
  readonly dailyDouble: boolean;
  readonly image?: string;
  readonly audio?: string;
  /** Zero-based position, for the board grid and for animating from the tile. */
  readonly categoryIndex: number;
  readonly rowIndex: number;
}

export interface Category {
  readonly name: string;
  readonly clues: readonly Clue[];
}

export interface Round {
  readonly name: string;
  readonly index: number;
  readonly categories: readonly Category[];
  /** The largest value on this board - the ceiling for a Daily Double wager. */
  readonly topValue: number;
}

export interface FinalClue {
  readonly category: string;
  readonly clue: string;
  readonly answer: string;
  readonly image?: string;
  readonly audio?: string;
}

export interface Game {
  readonly title: string;
  readonly author?: string;
  readonly rounds: readonly Round[];
  readonly final: FinalClue;
}

const DEFAULT_ROUND_NAMES = ["Jeopardy!", "Double Jeopardy!"] as const;

/**
 * Values for row `rowIndex` of round `roundIndex`. Round 2 doubles round 1.
 * Boards taller than the classic five rows keep extending by the same step.
 */
export function derivedValue(roundIndex: number, rowIndex: number): number {
  const step = BASE_ROW_VALUES[0] * 2 ** roundIndex;
  return step * (rowIndex + 1);
}

function normalize(file: GameFile): Game {
  const rounds = file.rounds.map((round, roundIndex): Round => {
    const categories = round.categories.map(
      (category, categoryIndex): Category => ({
        name: category.name,
        clues: category.clues.map(
          (clue, rowIndex): Clue => ({
            id: `r${roundIndex}c${categoryIndex}q${rowIndex}`,
            clue: clue.clue,
            answer: clue.answer,
            value: clue.value ?? derivedValue(roundIndex, rowIndex),
            dailyDouble: clue.dailyDouble ?? false,
            ...(clue.image ? { image: clue.image } : {}),
            ...(clue.audio ? { audio: clue.audio } : {}),
            categoryIndex,
            rowIndex,
          }),
        ),
      }),
    );

    const topValue = Math.max(
      ...categories.flatMap((category) =>
        category.clues.map((clue) => clue.value),
      ),
    );

    return {
      name:
        round.name ??
        DEFAULT_ROUND_NAMES[roundIndex] ??
        `Round ${roundIndex + 1}`,
      index: roundIndex,
      categories,
      topValue,
    };
  });

  return {
    title: file.title,
    ...(file.author ? { author: file.author } : {}),
    rounds,
    final: file.final,
  };
}

export type ParseResult =
  | { readonly ok: true; readonly game: Game }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Turns a zod issue into something a person editing JSON can act on, e.g.
 * `rounds[1] › categories[2] "WORLD CAPITALS" › clues[4]: answer cannot be empty`.
 * The raw input is passed in so we can name the offending category rather than
 * making the author count array indices.
 */
function describeIssue(issue: z.ZodIssue, input: unknown): string {
  const parts: string[] = [];
  let cursor: unknown = input;

  for (const segment of issue.path) {
    if (typeof segment === "number") {
      const previous = parts.pop() ?? "";
      const item = Array.isArray(cursor) ? cursor[segment] : undefined;
      const label =
        item &&
        typeof item === "object" &&
        "name" in item &&
        typeof item.name === "string"
          ? ` "${item.name}"`
          : "";
      parts.push(`${previous}[${segment}]${label}`);
      cursor = item;
    } else {
      parts.push(String(segment));
      cursor =
        cursor && typeof cursor === "object"
          ? (cursor as Record<string, unknown>)[segment]
          : undefined;
    }
  }

  const where = parts.join(" › ");
  return where ? `${where}: ${issue.message}` : issue.message;
}

/** Validate and normalize a parsed JSON value. Never throws. */
export function parseGame(input: unknown): ParseResult {
  const result = gameFileSchema.safeParse(input);
  if (!result.success) {
    return {
      ok: false,
      errors: result.error.issues.map((issue) => describeIssue(issue, input)),
    };
  }
  return { ok: true, game: normalize(result.data) };
}

/** Validate and normalize raw JSON text, reporting syntax errors the same way. */
export function parseGameText(text: string): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      errors: [`Not valid JSON - ${(error as Error).message}`],
    };
  }
  return parseGame(parsed);
}

/** Every clue on a board, flattened. Handy for Daily Double placement and tests. */
export function allClues(round: Round): readonly Clue[] {
  return round.categories.flatMap((category) => category.clues);
}
