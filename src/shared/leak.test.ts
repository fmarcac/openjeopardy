import { describe, expect, it } from "vitest";

import {
  answerFrequencies,
  detectLeak,
  findLeaks,
  isLeakDisqualifying,
  type Leak,
  type LeakCandidate,
} from "./leak.js";

// --- Fixtures ---------------------------------------------------------------

function candidate(
  id: string,
  clue: string,
  answer: string,
  overrides: Partial<Pick<LeakCandidate, "categoryId" | "level">> = {},
): LeakCandidate {
  return { id, categoryId: "opce", level: 2, clue, answer, ...overrides };
}

/** Narrows away the null so a found leak can be asserted on. */
function found(leak: Leak | null): Leak {
  if (!leak) throw new Error("expected a leak, got none");
  return leak;
}

const LEVELS = [1, 2, 3, 4, 5];

// --- Naming the answer ------------------------------------------------------

describe("a clue that names its own answer", () => {
  it("is reported as `names` with full coverage", () => {
    const leak = found(
      detectLeak("Tokio je glavni grad ove otočne države.", "Što je Tokio?"),
    );
    expect(leak.severity).toBe("names");
    expect(leak.words).toEqual(["tokio"]);
    expect(leak.coverage).toBe(1);
  });

  /**
   * The one rule with no exceptions. A cheap clue is allowed to be generous,
   * but printing the answer is printing the answer - there is no value at which
   * that is a question.
   */
  it("is disqualifying at every value, including the cheapest", () => {
    const leak = found(
      detectLeak("Tokio je glavni grad ove otočne države.", "Što je Tokio?"),
    );
    for (const level of LEVELS)
      expect(isLeakDisqualifying(leak, level), `level ${level}`).toBe(true);
  });

  it("sees through the question-form on the answer", () => {
    // `Što je` is packaging, not part of what the player has to produce, so a
    // clue containing `Tokio` leaks whether the answer is stored bare or not.
    for (const answer of ["Tokio", "Što je Tokio?", "Koji je grad Tokio?"])
      expect(
        detectLeak("Tokio je glavni grad Japana.", answer),
        answer,
      ).not.toBeNull();
  });

  it("sees through case and diacritics", () => {
    expect(
      detectLeak("ŠIBENIK je grad na ušću Krke.", "Što je Šibenik?"),
    ).not.toBeNull();
    expect(
      detectLeak("Sibenik je grad na uscu Krke.", "Što je Šibenik?"),
    ).not.toBeNull();
  });

  /**
   * The verbatim check is anchored on word boundaries rather than a bare
   * `includes`, so a short answer buried inside a longer word is not a leak:
   * `rat` appearing in `ratovanje` gives nothing away.
   */
  it("does not fire on the answer appearing inside a longer word", () => {
    expect(
      detectLeak(
        "Ovo razdoblje ratovanja trajalo je od 1939. do 1945.",
        "Što je rat?",
      ),
    ).toBeNull();
  });

  /**
   * Every word of the answer is already in the question, just not in order.
   * That is the answer, so it is `names` rather than a partial hint.
   */
  it("reports a scrambled full answer as `names`", () => {
    const leak = found(
      detectLeak("Dugi jadranski otok nasuprot Zadru.", "Što je Dugi otok?"),
    );
    expect(leak.severity).toBe("names");
    expect(leak.coverage).toBe(1);
  });
});

// --- Declension -------------------------------------------------------------

/**
 * Croatian declines heavily, and a generated clue almost never repeats the
 * answer in the nominative - it says `u Tokiju`, `iz Tokija`, `Tokijem`. A
 * whole-word comparison would miss every one of those and pass the clue as
 * clean, which is why everything here is compared on stems.
 */
describe("an answer that appears in a declined form", () => {
  it("is caught in the locative", () => {
    expect(
      detectLeak(
        "Grad u kojem se 1964. održala ljetna Olimpijada u Tokiju.",
        "Što je Tokio?",
      ),
    ).not.toBeNull();
  });

  it("is caught in the genitive and the instrumental", () => {
    for (const clue of [
      "Stanovnici ovog grada, Tokija, broje preko devet milijuna.",
      "Zaljev pred Tokijem dio je Tihog oceana.",
    ])
      expect(detectLeak(clue, "Što je Tokio?"), clue).not.toBeNull();
  });

  /**
   * The tight end of the same rule. An earlier version accepted any
   * four-character common prefix, which matched `Budimpešta` against `Budima`
   * and condemned a genuinely clever clue - the city really is named after the
   * two towns, and naming one of them is the puzzle, not the giveaway. The
   * shorter stem now has to be most of the longer one, and `budim` is only 62%
   * of `budimpes`.
   */
  it("does not treat a short shared prefix as a leak", () => {
    expect(
      detectLeak(
        "Grad nastao spajanjem Budima i Pešte na dvjema obalama Dunava.",
        "Što je Budimpešta?",
      ),
    ).toBeNull();
  });

  it("does not treat unrelated words sharing an opening as a leak", () => {
    expect(
      detectLeak("Ova zemlja graniči s Rusijom.", "Što je Ruanda?"),
    ).toBeNull();
  });
});

// --- Clean clues ------------------------------------------------------------

describe("a clue that keeps its answer to itself", () => {
  it("reports nothing", () => {
    expect(detectLeak("Glavni grad Japana.", "Što je Tokio?")).toBeNull();
    expect(
      detectLeak(
        "Izumitelj izmjenične struje, rođen u Smiljanu.",
        "Tko je Nikola Tesla?",
      ),
    ).toBeNull();
  });

  it("reports nothing for an answer that folds away to nothing", () => {
    expect(detectLeak("Bilo koji trag.", "???")).toBeNull();
  });

  it("reports nothing when the answer has no word long enough to match on", () => {
    // `Rim` is three letters - too short to compare reliably against a clue
    // without matching half the language.
    expect(detectLeak("Glavni grad Italije.", "Što je Rim?")).toBeNull();
  });
});

// --- Specificity: the classifier-word regression ----------------------------

/**
 * The regression the whole specificity weighting exists for.
 *
 * `Koja je rijeka Dunav?` is answered by *Dunav*. `rijeka` is a label telling
 * the player what kind of thing to name, and the natural clue for it opens
 * "Rijeka koja…" - so a naive shared-word check condemns every river question
 * in the bank at once. There is no fixed list of such words that would survive
 * the bank growing, so the weight is learned from the corpus: a word used by
 * one answer identifies it, a word used by a dozen classifies it.
 */
describe("words that classify rather than identify", () => {
  const RIVERS: readonly LeakCandidate[] = [
    ["Dunav", "Rijeka koja izvire u Schwarzwaldu i utječe u Crno more."],
    ["Sava", "Rijeka koja protječe kroz Zagreb i Beograd."],
    ["Nil", "Rijeka koja teče kroz Egipat prema Sredozemlju."],
    ["Amazona", "Rijeka koja nosi najviše vode na svijetu."],
    ["Volga", "Rijeka koja je najdulja u Europi."],
    ["Rajna", "Rijeka koja teče kroz Basel i Rotterdam."],
    ["Tibar", "Rijeka koja protječe kroz glavni grad Italije."],
  ].map(([answer, clue], index) =>
    candidate(`r${index}`, clue!, `Koja je rijeka ${answer}?`),
  );

  it("learns that the label is common and the names are not", () => {
    const frequencies = answerFrequencies(RIVERS);
    expect(frequencies.get("rijek")).toBe(RIVERS.length);
    expect(frequencies.get("duna")).toBe(1);
  });

  /** The point of the whole file: none of these is a rejected question. */
  it("does not disqualify a single river clue", () => {
    const disqualifying = findLeaks(RIVERS).filter(
      (finding) => finding.disqualifying,
    );
    expect(disqualifying).toEqual([]);
  });

  it("weighs the shared label down to almost nothing", () => {
    for (const finding of findLeaks(RIVERS)) {
      expect(finding.leak.words, finding.clue).toEqual(["rijeka"]);
      // The label is one of seven answers' worth of evidence against a name
      // that is unique - it can never approach even the strictest ceiling.
      expect(finding.leak.coverage, finding.clue).toBeLessThan(0.2);
    }
  });

  /**
   * The same word in a corpus where it is *not* a label. With one river in the
   * set, `rijeka` is as specific as anything else, and a clue that hands it
   * over has genuinely given away half the answer.
   */
  it("does not weigh the word down when the corpus does not support it", () => {
    const lonely = [
      candidate(
        "r0",
        "Rijeka koja izvire u Schwarzwaldu.",
        "Koja je rijeka Dunav?",
      ),
      candidate("g0", "Glavni grad Japana.", "Što je Tokio?"),
    ];
    const finding = findLeaks(lonely).find((f) => f.clueId === "r0");
    expect(finding?.leak.coverage).toBeGreaterThan(0.4);
  });
});

// --- Coverage: what is left for the player to do ----------------------------

describe("coverage", () => {
  /**
   * The short-word regression. `Koja je rijeka Nil?` is *carried* by `Nil` -
   * three letters, too short to match against a clue reliably, but the entire
   * point of the question. Dropping it from the denominator left `rijeka` as
   * the whole answer, so an ordinary river clue read as a total giveaway.
   */
  it("counts a short distinctive word toward what the player still owes", () => {
    const frequencies = answerFrequencies([
      candidate("a", "Rijeka koja teče kroz Egipat.", "Koja je rijeka Nil?"),
      candidate(
        "b",
        "Rijeka koja protječe kroz Zagreb.",
        "Koja je rijeka Sava?",
      ),
    ]);
    const leak = found(
      detectLeak(
        "Rijeka koja teče kroz Egipat.",
        "Koja je rijeka Nil?",
        frequencies,
      ),
    );

    // `rijeka` is handed over, `Nil` is not - so this is a hint, not the answer.
    expect(leak.severity).toBe("hints");
    expect(leak.words).toEqual(["rijeka"]);
    expect(leak.coverage).toBeLessThan(0.5);
  });

  it("does not treat the label alone as naming a two-part answer", () => {
    // Contrast with the scrambled-full-answer case above: `otok` is given,
    // `Dugi` is not, so half the answer is still the player's to produce.
    const leak = found(
      detectLeak(
        "Otok u Dalmaciji poznat po dugoj obali.",
        "Što je Dugi otok?",
      ),
    );
    expect(leak.severity).toBe("hints");
    expect(leak.coverage).toBeLessThan(1);
  });

  it("reports which answer words turned up, folded", () => {
    const leak = found(
      detectLeak(
        "Otok u Dalmaciji poznat po dugoj obali.",
        "Što je Dugi otok?",
      ),
    );
    expect(leak.words).toEqual(["otok"]);
  });
});

// --- Value policy -----------------------------------------------------------

/**
 * A $200 clue is supposed to be gettable - handing over most of the answer is
 * what makes it cheap. Above the bottom rung the question has to leave
 * something to do.
 */
describe("how much a clue may give away, by value", () => {
  /** Two of three answer words given: coverage 2/3, between the two ceilings. */
  const partial = found(
    detectLeak(
      "Sukob koji je u Europi počeo 1939., drugi po redu svjetski sukob.",
      "Što je Drugi svjetski rat?",
    ),
  );

  it("is a partial leak, not an outright naming", () => {
    expect(partial.severity).toBe("hints");
    expect(partial.coverage).toBeGreaterThan(0.5);
    expect(partial.coverage).toBeLessThan(0.85);
  });

  it("tolerates it at the cheapest rung", () => {
    expect(isLeakDisqualifying(partial, 1)).toBe(false);
  });

  it("rejects it further up the board", () => {
    expect(isLeakDisqualifying(partial, 3)).toBe(true);
    expect(isLeakDisqualifying(partial, 5)).toBe(true);
  });

  it("gets stricter as the clue gets more expensive", () => {
    const hint = (coverage: number): Leak => ({
      severity: "hints",
      words: ["x"],
      coverage,
    });
    // 0.7 sits under the level-1 ceiling and over every other one.
    expect(
      LEVELS.map((level) => isLeakDisqualifying(hint(0.7), level)),
    ).toEqual([false, true, true, true, true]);
    // A faint hint passes everywhere.
    expect(
      LEVELS.map((level) => isLeakDisqualifying(hint(0.1), level)),
    ).toEqual([false, false, false, false, false]);
  });

  it("falls back to the strictest ceiling for a level it does not know", () => {
    const hint: Leak = { severity: "hints", words: ["x"], coverage: 0.6 };
    expect(isLeakDisqualifying(hint, 99)).toBe(true);
    expect(isLeakDisqualifying(hint, 0)).toBe(true);
  });
});

// --- answerFrequencies ------------------------------------------------------

describe("answerFrequencies", () => {
  /**
   * Specificity is "how many different answers use this word", so a word
   * repeated inside one answer is still evidence from one answer. Counting
   * occurrences would let a single verbose answer make its own words look
   * generic and excuse a clue that leaks them.
   */
  it("counts distinct answers, not occurrences", () => {
    const frequencies = answerFrequencies([
      candidate("a", "x", "Što je Sjeverna Amerika i Južna Amerika?"),
      candidate("b", "y", "Što je Amerika?"),
    ]);
    // Three occurrences of `Amerika` across two answers.
    expect(frequencies.get("ameri")).toBe(2);
    expect(frequencies.get("sjever")).toBe(1);
  });

  /**
   * Keying on stems rather than words means a bank that stores one answer
   * declined and another bare still learns they are the same word. The stemmer
   * is fixed-width, so this only holds for forms that fall on the same side of
   * its cut - `clueContains` carries the prefix rule that covers the rest, but
   * this map has no such fallback.
   */
  it("keys on stems so declined answers land on one count", () => {
    const frequencies = answerFrequencies([
      candidate("a", "x", "Što je Zagreb?"),
      candidate("b", "y", "Što je Zagrebu?"),
    ]);
    expect(frequencies.get("zagre")).toBe(2);
  });

  it("ignores the question-form and words too short to match on", () => {
    const frequencies = answerFrequencies([
      candidate("a", "x", "Koja je rijeka Nil?"),
    ]);
    expect(frequencies.get("sto")).toBeUndefined();
    expect(frequencies.get("koja")).toBeUndefined();
    expect(frequencies.get("nil")).toBeUndefined(); // too short to compare on
    expect(frequencies.get("rijek")).toBe(1);
  });

  it("returns an empty map for an empty bank", () => {
    expect(answerFrequencies([]).size).toBe(0);
  });
});

// --- findLeaks --------------------------------------------------------------

describe("findLeaks", () => {
  it("returns one finding per leaking clue, carrying the clue's identity", () => {
    const findings = findLeaks([
      candidate("bad", "Tokio je glavni grad ove države.", "Što je Tokio?", {
        categoryId: "azija",
        level: 4,
      }),
      candidate("good", "Glavni grad Japana.", "Što je Tokio?"),
    ]);

    expect(findings).toHaveLength(1);
    const finding = findings[0]!;
    expect(finding.clueId).toBe("bad");
    expect(finding.categoryId).toBe("azija");
    expect(finding.level).toBe(4);
    expect(finding.leak.severity).toBe("names");
    expect(finding.disqualifying).toBe(true);
  });

  it("applies the value policy per clue, not per set", () => {
    // Three answer words of equal weight, two of them given away: coverage 2/3
    // whatever the corpus does to their specificity, which keeps this test
    // about the policy rather than about the weighting.
    const clue =
      "Država koja je propala 476. godine, zapadno od Bizanta, s rimskom prijestolnicom u Raveni.";
    const answer = "Što je Zapadno rimsko carstvo?";
    const findings = findLeaks([
      candidate("cheap", clue, answer, { level: 1 }),
      candidate("dear", clue, answer, { level: 3 }),
    ]);

    expect(findings).toHaveLength(2);
    // Same analysis, opposite verdicts - the detector reports, the policy
    // judges, and the two are deliberately separable.
    expect(findings[0]!.leak.coverage).toBe(findings[1]!.leak.coverage);
    expect(findings.map((f) => f.disqualifying)).toEqual([false, true]);
  });

  it("returns nothing for a clean bank", () => {
    expect(
      findLeaks([
        candidate("a", "Glavni grad Japana.", "Što je Tokio?"),
        candidate("b", "Izumitelj izmjenične struje.", "Tko je Nikola Tesla?"),
      ]),
    ).toEqual([]);
  });

  it("handles an empty bank", () => {
    expect(findLeaks([])).toEqual([]);
  });
});
