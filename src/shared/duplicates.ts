/**
 * Finding the same question twice.
 *
 * Three kinds, because they are not equally bad and should not be treated the
 * same way:
 *
 *   **clue** - the same question text. Always a duplicate.
 *   **answer** - different questions, same answer. Also a duplicate for our
 *     purposes: a group that has already been asked what the capital of Japan
 *     is does not want it again from another angle, and the deduplicated bank
 *     is the whole promise of the ledger.
 *   **near** - different text *and* different answer text, but high content
 *     overlap: the same fact reached two ways, which an exact key sails
 *     straight past. `Drugi svjetski rat` and `II. svjetski rat` are the shape
 *     of it. Anything landing on an identical answer key is reported as
 *     `answer` instead, since that pass runs first.
 *
 * Duplicate **categories are fine** and are never reported. A good category
 * deserves a second outing - it just has to bring new questions.
 */

import { answerKey, clueKey, similarity, stem } from "./text.js";

export type DuplicateKind = "clue" | "answer" | "near";

export interface DuplicateCandidate {
  readonly id: string;
  readonly categoryId: string;
  readonly clue: string;
  readonly answer: string;
  readonly level: number;
  readonly verified?: boolean;
}

export interface Duplicate {
  readonly kind: DuplicateKind;
  /** The clue being kept. */
  readonly keep: DuplicateCandidate;
  /** The clue that duplicates it. */
  readonly drop: DuplicateCandidate;
  /** Content overlap, for `near`. 1 for exact kinds. */
  readonly score: number;
}

/**
 * Which of two duplicates to keep.
 *
 * Verified beats unverified - a fact-check is expensive and throwing one away
 * to keep an unchecked twin is the wrong direction to fail. After that, the
 * longer clue, on the theory that it carries more to work with, and finally the
 * id so the result is stable across runs rather than dependent on input order.
 */
function preferred(
  a: DuplicateCandidate,
  b: DuplicateCandidate,
): [keep: DuplicateCandidate, drop: DuplicateCandidate] {
  if (Boolean(a.verified) !== Boolean(b.verified)) {
    return a.verified ? [a, b] : [b, a];
  }
  if (a.clue.length !== b.clue.length) {
    return a.clue.length > b.clue.length ? [a, b] : [b, a];
  }
  return a.id <= b.id ? [a, b] : [b, a];
}

export interface DuplicateOptions {
  /**
   * Content overlap at which two differently-worded questions count as the
   * same one. 0.8 is deliberately high: a false positive throws away a good
   * question, and the exact keys already catch the easy cases.
   */
  readonly nearThreshold?: number;
  /** Skip the near-duplicate pass, which is the expensive one. */
  readonly skipNear?: boolean;
}

/**
 * Find every duplicate in a set of clues.
 *
 * The exact kinds are found by hashing, one pass each, and they run first - so
 * anything with an identical clue or answer key is claimed before the near pass
 * ever sees it. The near pass then handles what is left, bucketed by answer
 * word so it stays cheap.
 */
export function findDuplicates(
  clues: readonly DuplicateCandidate[],
  options: DuplicateOptions = {},
): Duplicate[] {
  const threshold = options.nearThreshold ?? 0.8;
  const duplicates: Duplicate[] = [];
  /** Ids already accounted for, so a triple does not report three times. */
  const dropped = new Set<string>();

  const byClue = new Map<string, DuplicateCandidate>();
  const byAnswer = new Map<string, DuplicateCandidate>();

  for (const candidate of clues) {
    const ck = clueKey(candidate.clue);
    const existingClue = byClue.get(ck);
    if (existingClue) {
      const [keep, drop] = preferred(existingClue, candidate);
      duplicates.push({ kind: "clue", keep, drop, score: 1 });
      dropped.add(drop.id);
      byClue.set(ck, keep);
      continue;
    }
    byClue.set(ck, candidate);
  }

  for (const candidate of clues) {
    if (dropped.has(candidate.id)) continue;
    const ak = answerKey(candidate.answer);
    if (!ak) continue;
    const existing = byAnswer.get(ak);
    if (existing) {
      const [keep, drop] = preferred(existing, candidate);
      duplicates.push({ kind: "answer", keep, drop, score: 1 });
      dropped.add(drop.id);
      byAnswer.set(ak, keep);
      continue;
    }
    byAnswer.set(ak, candidate);
  }

  if (options.skipNear) return duplicates;

  /*
   * Near-duplicates.
   *
   * Comparing every clue with every other one is quadratic in the size of the
   * bank, so candidates are bucketed first and only compared within a bucket.
   * The bucket key is every content word of the answer, not just the first:
   * keying on the first token alone meant `Drugi svjetski rat` and
   * `II. svjetski rat` never met, which is exactly the pair worth catching.
   * A clue in several buckets is fine - the `seen` set stops it being compared
   * against the same partner twice.
   *
   * Note this pass only ever sees clues the exact passes did not already claim,
   * so two clues with an identical answer key are reported as `answer` rather
   * than reaching here. `near` is for the same fact reached by different
   * wording *and* different answer text.
   */
  const buckets = new Map<string, DuplicateCandidate[]>();
  for (const candidate of clues) {
    if (dropped.has(candidate.id)) continue;
    const keys = new Set(
      answerKey(candidate.answer)
        .split(" ")
        .filter((word) => word.length >= 3)
        .map(stem),
    );
    for (const key of keys) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(candidate);
      else buckets.set(key, [candidate]);
    }
  }

  const seen = new Set<string>();
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      const a = bucket[i]!;
      if (dropped.has(a.id)) continue;
      for (let j = i + 1; j < bucket.length; j += 1) {
        const b = bucket[j]!;
        if (dropped.has(b.id)) continue;

        // A pair sharing several answer words lands in several buckets.
        const pair = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (seen.has(pair)) continue;
        seen.add(pair);

        const score = similarity(a.clue, b.clue);
        if (score < threshold) continue;
        const [keep, drop] = preferred(a, b);
        duplicates.push({ kind: "near", keep, drop, score });
        dropped.add(drop.id);
      }
    }
  }

  return duplicates;
}

/** Just the ids to remove, for a caller that only wants the verdict. */
export function duplicateIdsToDrop(
  duplicates: readonly Duplicate[],
): Set<string> {
  return new Set(duplicates.map((duplicate) => duplicate.drop.id));
}
