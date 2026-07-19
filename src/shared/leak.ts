/**
 * Questions that give themselves away.
 *
 * A clue that contains its own answer is not a question, and a generated bank
 * produces them constantly. They are worse than a wrong answer: a wrong answer
 * gets argued about, a leaked one just deflates the board.
 *
 * The hard part is not spotting a shared word - it is knowing which shared
 * words matter. Three things make that work:
 *
 * **Specificity, from the corpus.** `Koja je rijeka Dunav?` is answered by
 * *Dunav*; `rijeka` is a label telling you what kind of thing to name, and its
 * clue says "Rijeka koja izvire u Schwarzwaldu" perfectly innocently. There is
 * no fixed list of such words and guessing one would be wrong in a new way
 * every time the bank grew - so a word's weight is the inverse of how many
 * different answers use it. `Dunav` occurs once and counts for everything;
 * `rijeka` occurs in dozens and counts for almost nothing.
 *
 * **Coverage, not presence.** If the answer is `Dugi otok` and the clue says
 * "otok", the player still has to produce *Dugi*. What matters is how much of
 * the answer's specificity the clue hands over, not whether any word overlaps.
 *
 * **Value.** At the cheapest rung a clue is meant to be gettable, so a partial
 * giveaway is tolerated there and not above it. Naming the answer outright is
 * never tolerated anywhere.
 */

import { answerCore, contentWords, fold, isStopword, stem } from "./text.js";

export type LeakSeverity = "names" | "hints";

export interface Leak {
  readonly severity: LeakSeverity;
  /** The answer words that turned up in the clue, folded. */
  readonly words: readonly string[];
  /**
   * How much of the answer's identifying weight the clue gives away, 0 to 1.
   * 1 means every distinguishing word is already in the question.
   */
  readonly coverage: number;
}

export interface LeakCandidate {
  readonly id: string;
  readonly categoryId: string;
  readonly clue: string;
  readonly answer: string;
  readonly level: number;
}

/**
 * Every meaningful word of the answer, however short.
 *
 * Short words still count toward what the player has to supply. `Koja je rijeka
 * Nil?` is *carried* by `Nil` - which is three letters, and dropping it left
 * `rijeka` as the whole answer, so a perfectly ordinary clue read as a total
 * giveaway. Anything below four characters is too short to *match* reliably,
 * but it is never too short to matter.
 */
function answerParts(answer: string): string[] {
  return answerCore(answer)
    .split(" ")
    .filter((word) => word.length >= 2 && !isStopword(word));
}

/** The subset of the answer long enough to be compared against a clue. */
function answerWords(answer: string): string[] {
  return answerParts(answer).filter((word) => word.length >= 4);
}

/**
 * How many different answers each word appears in.
 *
 * The basis of specificity: a word used by one answer identifies it, a word
 * used by fifty classifies it.
 */
export function answerFrequencies(
  clues: readonly LeakCandidate[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const candidate of clues) {
    // Per answer, not per occurrence: a word repeated inside one answer is
    // still only evidence from one answer.
    for (const word of new Set(answerWords(candidate.answer).map(stem))) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return counts;
}

/** A word's share of an answer's identity. Rare words carry it; common ones don't. */
function specificity(
  word: string,
  frequencies: ReadonlyMap<string, number>,
): number {
  return 1 / Math.max(1, frequencies.get(stem(word)) ?? 1);
}

/**
 * Does the clue contain this answer word, allowing for declension?
 *
 * Compared on stems, so `Tokio` in the answer matches `Tokiju` in the clue.
 * The prefix rule is deliberately tight: an earlier version accepted any
 * four-character common prefix, which matched `Budimpešta` against `Budima`
 * and called a genuinely clever clue a leak. The shorter stem now has to be
 * most of the longer one.
 */
function clueContains(clueStems: Set<string>, word: string): boolean {
  const target = stem(word);
  if (clueStems.has(target)) return true;
  if (target.length < 4) return false;

  for (const candidate of clueStems) {
    if (candidate.length < 5) continue;
    const [shorter, longer] =
      candidate.length <= target.length
        ? [candidate, target]
        : [target, candidate];
    if (!longer.startsWith(shorter)) continue;
    // Most of the longer word, not just its opening. `budi` is 50% of
    // `budimpes` and means nothing; `tokij` is 83% of `tokijem` and means
    // everything.
    if (shorter.length / longer.length >= 0.7) return true;
  }
  return false;
}

/**
 * Inspect one clue. Returns null when the question keeps its answer to itself.
 *
 * A detector, not a judge: it reports what it found and leaves the value policy
 * to `isLeakDisqualifying`, so the same analysis can be shown to a human at
 * whatever threshold they want.
 */
export function detectLeak(
  clue: string,
  answer: string,
  frequencies: ReadonlyMap<string, number> = new Map(),
): Leak | null {
  const core = answerCore(answer);
  if (!core) return null;

  // The whole answer, verbatim, on a word boundary. `rat` must not match
  // `ratovanje`, so the boundary is checked rather than a bare `includes`.
  // Nothing saves a clue here: printing the answer is printing the answer.
  const bounded = new RegExp(
    `(^|\\s)${core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`,
  );
  if (bounded.test(fold(clue))) {
    return { severity: "names", words: [core], coverage: 1 };
  }

  const parts = answerParts(answer);
  const words = answerWords(answer);
  if (words.length === 0) return null;

  const clueStems = new Set(contentWords(clue).map(stem));
  const found = words.filter((word) => clueContains(clueStems, word));
  if (found.length === 0) return null;

  // The denominator is the *whole* answer, including the words too short to
  // match on. A clue that gives away `rijeka` has not given away `Nil`.
  const weigh = (list: readonly string[]) =>
    list.reduce((sum, word) => sum + specificity(word, frequencies), 0);
  const total = weigh(parts);
  const coverage = total > 0 ? weigh(found) / total : 0;

  // Everything the answer is made of is already in the question. It is the
  // answer, just not in order.
  if (found.length === parts.length) {
    return { severity: "names", words: found, coverage: 1 };
  }

  return { severity: "hints", words: found, coverage };
}

/**
 * How much of an answer a clue may give away, by value.
 *
 * The cheapest rung is allowed to hand over most of it - that is what makes a
 * $200 clue a $200 clue. Above that the question has to leave something to do.
 */
const MAX_COVERAGE_BY_LEVEL: Record<number, number> = {
  1: 0.85,
  2: 0.6,
  3: 0.5,
  4: 0.5,
  5: 0.5,
};

/** Is this leak bad enough to reject, given what the clue is worth? */
export function isLeakDisqualifying(leak: Leak, level: number): boolean {
  if (leak.severity === "names") return true;
  const ceiling = MAX_COVERAGE_BY_LEVEL[level] ?? 0.5;
  return leak.coverage > ceiling;
}

export interface LeakFinding {
  readonly clueId: string;
  readonly categoryId: string;
  readonly level: number;
  readonly clue: string;
  readonly answer: string;
  readonly leak: Leak;
  readonly disqualifying: boolean;
}

/**
 * Run the detector across a set of clues.
 *
 * Takes the whole set rather than one clue at a time because specificity can
 * only be learned from the corpus - a word is a label rather than an answer
 * precisely because so many other answers use it too.
 */
export function findLeaks(clues: readonly LeakCandidate[]): LeakFinding[] {
  const frequencies = answerFrequencies(clues);
  const findings: LeakFinding[] = [];

  for (const candidate of clues) {
    const leak = detectLeak(candidate.clue, candidate.answer, frequencies);
    if (!leak) continue;
    findings.push({
      clueId: candidate.id,
      categoryId: candidate.categoryId,
      level: candidate.level,
      clue: candidate.clue,
      answer: candidate.answer,
      leak,
      disqualifying: isLeakDisqualifying(leak, candidate.level),
    });
  }

  return findings;
}
