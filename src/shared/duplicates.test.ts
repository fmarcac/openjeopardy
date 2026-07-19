import { describe, expect, it } from "vitest";

import {
  duplicateIdsToDrop,
  findDuplicates,
  type Duplicate,
  type DuplicateCandidate,
} from "./duplicates.js";

// --- Fixtures ---------------------------------------------------------------

function clue(
  id: string,
  overrides: Partial<Omit<DuplicateCandidate, "id">> = {},
): DuplicateCandidate {
  return {
    id,
    categoryId: "geografija",
    clue: `Trag ${id}`,
    answer: `Što je ${id}?`,
    level: 1,
    ...overrides,
  };
}

/** The shape assertions actually care about, so failures read as one line. */
const summarise = (duplicates: readonly Duplicate[]) =>
  duplicates.map((duplicate) => ({
    kind: duplicate.kind,
    keep: duplicate.keep.id,
    drop: duplicate.drop.id,
  }));

/**
 * Two clues that say the same thing in different words. Content overlap is
 * ~0.86 - above the 0.8 default, below 1, so this exercises the near pass
 * rather than an exact key.
 */
const REWORDED_A =
  "Ova rijeka izvire u njemačkom Schwarzwaldu i utječe u Crno more.";
const REWORDED_B = "Rijeka koja izvire u Schwarzwaldu i utječe u Crno more.";
/** Unrelated to both of the above, so the near pass must leave it alone. */
const UNRELATED =
  "Ova rijeka protječe kroz Zagreb i Beograd prije ušća u Dunav.";

// --- Kinds ------------------------------------------------------------------

describe("kinds of duplicate", () => {
  it("reports identical clue text as a clue duplicate", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      // Different question-form on the answer, but the clue is the same
      // sentence, so this is caught by the clue key and never reaches the
      // answer pass.
      clue("b", { clue: "Glavni grad Japana.", answer: "Tko je Tokio?" }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "clue", keep: "a", drop: "b" },
    ]);
    expect(duplicates[0]!.score).toBe(1);
  });

  /** Punctuation, case and diacritics all fold away before the keys are cut. */
  it("treats a retyped clue with different punctuation as the same clue", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Grad na rijeci Savi - glavni grad Hrvatske." }),
      clue("b", { clue: "grad na rijeci savi, glavni grad hrvatske" }),
    ]);
    expect(duplicates[0]!.kind).toBe("clue");
  });

  /**
   * A group that has already been asked what the capital of Japan is does not
   * want it again from another angle, so a shared answer is a duplicate even
   * when the two questions have nothing else in common.
   */
  it("reports two different questions with the same answer as an answer duplicate", () => {
    const duplicates = findDuplicates([
      clue("a", {
        clue: "Ovaj grad je glavni grad Japana.",
        answer: "Što je Tokio?",
      }),
      clue("b", {
        clue: "Ovdje su se održale Olimpijske igre 1964. i 2021. godine.",
        answer: "Tko je Tokio?",
      }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "answer", keep: "b", drop: "a" }, // b has the longer clue
    ]);
  });

  /**
   * The near pass only ever sees clues the exact keys left behind - two clues
   * with the *same* answer are already reported as `answer` above. What reaches
   * it is a pair sharing an answer bucket but not an answer key, which is how
   * the same fact asked twice about neighbouring subjects surfaces.
   */
  it("reports a reworded clue as a near duplicate", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: REWORDED_A, answer: "Koja je rijeka Dunav?" }),
      clue("b", { clue: REWORDED_B, answer: "Koja je rijeka Sava?" }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "near", keep: "a", drop: "b" }, // a has the longer clue
    ]);
    expect(duplicates[0]!.score).toBeGreaterThan(0.8);
    expect(duplicates[0]!.score).toBeLessThan(1);
  });

  /**
   * 0.8 is deliberately high: a false positive throws away a good question, so
   * merely being about the same kind of thing is not enough.
   */
  it("leaves a pair below the threshold alone", () => {
    expect(
      findDuplicates([
        clue("a", { clue: REWORDED_A, answer: "Koja je rijeka Dunav?" }),
        clue("b", { clue: UNRELATED, answer: "Koja je rijeka Sava?" }),
      ]),
    ).toEqual([]);
  });

  it("honours a caller-supplied near threshold", () => {
    const clues = [
      clue("a", { clue: REWORDED_A, answer: "Koja je rijeka Dunav?" }),
      clue("b", { clue: REWORDED_B, answer: "Koja je rijeka Sava?" }),
    ];
    // The pair scores ~0.86: reported at 0.8, spared by a stricter 0.95.
    expect(findDuplicates(clues, { nearThreshold: 0.95 })).toEqual([]);
    expect(findDuplicates(clues, { nearThreshold: 0.8 })).toHaveLength(1);
  });

  it("reports nothing for a set with no duplicates in it", () => {
    expect(
      findDuplicates([
        clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
        clue("b", {
          clue: "Najdulja rijeka Afrike.",
          answer: "Koja je rijeka Nil?",
        }),
        clue("c", {
          clue: "Izumitelj izmjenične struje.",
          answer: "Tko je Nikola Tesla?",
        }),
      ]),
    ).toEqual([]);
  });
});

// --- Categories -------------------------------------------------------------

/**
 * A good category deserves a second outing - it just has to bring new
 * questions. Reporting a repeated category name would flag every well-used
 * theme in the bank and bury the duplicates that actually matter.
 */
describe("duplicate categories", () => {
  it("are never reported on their own", () => {
    expect(
      findDuplicates([
        clue("a", {
          categoryId: "rijeke",
          clue: "Najdulja rijeka Afrike.",
          answer: "Koja je rijeka Nil?",
        }),
        clue("b", {
          categoryId: "rijeke",
          clue: "Rijeka koja protječe kroz Zagreb.",
          answer: "Koja je rijeka Sava?",
        }),
        clue("c", {
          categoryId: "rijeke",
          clue: "Izvire u Schwarzwaldu.",
          answer: "Koja je rijeka Dunav?",
        }),
      ]),
    ).toEqual([]);
  });

  it("does not stop a genuine duplicate being found across two categories", () => {
    const duplicates = findDuplicates([
      clue("a", {
        categoryId: "geografija",
        clue: "Glavni grad Japana.",
        answer: "Što je Tokio?",
      }),
      clue("b", {
        categoryId: "azija",
        clue: "Najveći grad na svijetu po broju stanovnika.",
        answer: "Tko je Tokio?",
      }),
    ]);
    // Category is irrelevant in both directions: the shared answer is what
    // makes this a duplicate, and a different category does not excuse it.
    expect(summarise(duplicates)).toEqual([
      { kind: "answer", keep: "b", drop: "a" },
    ]);
  });
});

// --- Which one survives -----------------------------------------------------

describe("choosing which duplicate to keep", () => {
  /**
   * A fact-check is expensive, and throwing one away to keep an unchecked twin
   * is the wrong direction to fail - so this beats every other consideration,
   * including the longer clue.
   */
  it("keeps the verified clue over the unverified one", () => {
    const duplicates = findDuplicates([
      clue("unchecked", {
        clue: "Znatno duži i informativniji trag o glavnom gradu Japana.",
        answer: "Što je Tokio?",
      }),
      clue("checked", {
        clue: "Glavni grad Japana.",
        answer: "Tko je Tokio?",
        verified: true,
      }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "answer", keep: "checked", drop: "unchecked" },
    ]);
  });

  it("keeps the verified clue whichever order it arrives in", () => {
    const verified = clue("checked", {
      clue: "Glavni grad Japana.",
      answer: "Tko je Tokio?",
      verified: true,
    });
    const unverified = clue("unchecked", {
      clue: "Glavni grad Japana.",
      answer: "Što je Tokio?",
    });
    for (const order of [
      [verified, unverified],
      [unverified, verified],
    ]) {
      expect(summarise(findDuplicates(order))).toEqual([
        { kind: "clue", keep: "checked", drop: "unchecked" },
      ]);
    }
  });

  /** `verified: false` is unverified, not a third state. */
  it("treats an explicit false the same as an absent flag", () => {
    const duplicates = findDuplicates([
      clue("a", {
        clue: "Isti trag.",
        answer: "Što je Tokio?",
        verified: false,
      }),
      clue("b", { clue: "Isti trag.", answer: "Što je Tokio?" }),
    ]);
    // Equal on verification and on clue length, so the id breaks the tie.
    expect(summarise(duplicates)).toEqual([
      { kind: "clue", keep: "a", drop: "b" },
    ]);
  });

  it("keeps the longer clue when both are equally verified", () => {
    const duplicates = findDuplicates([
      clue("short", { clue: "Kratak trag.", answer: "Što je Tokio?" }),
      clue("long", {
        clue: "Znatno duži i informativniji trag o istoj temi.",
        answer: "Tko je Tokio?",
      }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "answer", keep: "long", drop: "short" },
    ]);
  });

  /**
   * The last tie-break exists so the audit is reproducible: without it the
   * survivor would depend on input order and two runs over the same bank could
   * disagree about which question to throw away.
   */
  it("falls back to the id so the verdict does not depend on input order", () => {
    const first = clue("aaa", { clue: "Alfa opis.", answer: "Što je Tokio?" });
    const second = clue("zzz", { clue: "Beta opis.", answer: "Tko je Tokio?" });
    expect(first.clue.length).toBe(second.clue.length); // the tie being broken

    for (const order of [
      [first, second],
      [second, first],
    ]) {
      expect(summarise(findDuplicates(order))).toEqual([
        { kind: "answer", keep: "aaa", drop: "zzz" },
      ]);
    }
  });
});

// --- Groups larger than two -------------------------------------------------

describe("more than two of the same question", () => {
  /**
   * Three copies are two duplicates, not three: reporting every pair would
   * triple-count a triple and make the audit output grow quadratically with the
   * size of the worst offender.
   */
  it("reports a triple twice, always against the survivor", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("b", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("c", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
    ]);
    expect(summarise(duplicates)).toEqual([
      { kind: "clue", keep: "a", drop: "b" },
      { kind: "clue", keep: "a", drop: "c" },
    ]);
  });

  /**
   * A clue dropped by the clue pass must not come back as an answer or near
   * duplicate. It is already gone; reporting it again would inflate the count
   * and could suggest dropping the survivor too.
   */
  it("never re-reports a clue that an earlier pass already dropped", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("b", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
    ]);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]!.kind).toBe("clue");
    // Each id appears in at most one verdict.
    const dropIds = duplicates.map((duplicate) => duplicate.drop.id);
    expect(new Set(dropIds).size).toBe(dropIds.length);
  });

  it("keeps the strongest of three, not merely the first", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("b", {
        clue: "Glavni grad Japana.",
        answer: "Što je Tokio?",
        verified: true,
      }),
      clue("c", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
    ]);
    // `a` loses to the verified `b` when they meet, and `b` then stands as the
    // survivor for `c` - the winner is carried forward, not the first seen.
    expect(summarise(duplicates)).toEqual([
      { kind: "clue", keep: "b", drop: "a" },
      { kind: "clue", keep: "b", drop: "c" },
    ]);
  });
});

// --- Options and output -----------------------------------------------------

describe("skipNear", () => {
  it("skips the expensive pass while leaving the exact kinds intact", () => {
    const clues = [
      clue("a", { clue: REWORDED_A, answer: "Koja je rijeka Dunav?" }),
      clue("b", { clue: REWORDED_B, answer: "Koja je rijeka Sava?" }),
      clue("c", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("d", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
    ];

    expect(summarise(findDuplicates(clues, { skipNear: true }))).toEqual([
      { kind: "clue", keep: "c", drop: "d" },
    ]);
    // The same set with the pass enabled finds the near pair as well.
    expect(findDuplicates(clues, { skipNear: false })).toHaveLength(2);
  });
});

describe("duplicateIdsToDrop", () => {
  it("returns exactly the ids to remove, and none of the survivors", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("b", { clue: "Glavni grad Japana.", answer: "Što je Tokio?" }),
      clue("c", { clue: REWORDED_A, answer: "Koja je rijeka Dunav?" }),
      clue("d", { clue: REWORDED_B, answer: "Koja je rijeka Sava?" }),
    ]);
    expect(duplicateIdsToDrop(duplicates)).toEqual(new Set(["b", "d"]));
  });

  it("collapses a triple to the two ids it actually drops", () => {
    const duplicates = findDuplicates([
      clue("a", { clue: "Isti trag.", answer: "Što je Tokio?" }),
      clue("b", { clue: "Isti trag.", answer: "Što je Tokio?" }),
      clue("c", { clue: "Isti trag.", answer: "Što je Tokio?" }),
    ]);
    expect(duplicateIdsToDrop(duplicates)).toEqual(new Set(["b", "c"]));
  });

  it("returns an empty set for a clean bank", () => {
    expect(duplicateIdsToDrop([])).toEqual(new Set());
  });
});

// --- Robustness -------------------------------------------------------------

describe("degenerate input", () => {
  it("handles an empty set", () => {
    expect(findDuplicates([])).toEqual([]);
  });

  /**
   * An answer that folds away to nothing has no key to bucket on. Skipping it
   * is right: matching every such clue against every other would report the
   * whole set as duplicates of each other.
   */
  it("ignores clues whose answer folds away to nothing", () => {
    expect(
      findDuplicates([
        clue("a", { clue: "Prvi trag.", answer: "???" }),
        clue("b", { clue: "Drugi trag.", answer: "!!!" }),
      ]),
    ).toEqual([]);
  });
});
