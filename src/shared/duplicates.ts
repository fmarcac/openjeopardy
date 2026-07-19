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
 *   **near** - different text, high content overlap. The failure mode of a
 *     *generated* bank is not the same sentence twice; it is the same fact
 *     asked twice in different words, which an exact key sails straight past.
 *
 * Duplicate **categories are fine** and are never reported. A good category
 * deserves a second outing - it just has to bring new questions.
 */

import { answerKey, clueKey, similarity } from "./text.js";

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
 * Exact kinds are found by hashing, so they cost one pass. Near-duplicates need
 * pairwise comparison, which is quadratic - so it is bucketed by answer key
 * first, on the reasoning that two clues asking the same fact in different
 * words almost always land on the same answer. That turns the quadratic term
 * into the size of a bucket rather than the size of the bank.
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

  // Near-duplicates, bucketed so this does not become a full pairwise sweep of
  // the bank. Two clues asking the same fact in different words nearly always
  // share an answer; anything that does not is out of reach here by design.
  const buckets = new Map<string, DuplicateCandidate[]>();
  for (const candidate of clues) {
    if (dropped.has(candidate.id)) continue;
    const key = answerKey(candidate.answer).split(" ")[0] ?? "";
    if (!key) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(candidate);
    else buckets.set(key, [candidate]);
  }

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      const a = bucket[i]!;
      if (dropped.has(a.id)) continue;
      for (let j = i + 1; j < bucket.length; j += 1) {
        const b = bucket[j]!;
        if (dropped.has(b.id)) continue;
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
export function duplicateIdsToDrop(duplicates: readonly Duplicate[]): Set<string> {
  return new Set(duplicates.map((duplicate) => duplicate.drop.id));
}
