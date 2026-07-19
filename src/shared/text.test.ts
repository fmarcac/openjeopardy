import { describe, expect, it } from "vitest";

import {
  answerCore,
  contentWords,
  fold,
  isStopword,
  similarity,
  stem,
} from "./text.js";

// --- fold -------------------------------------------------------------------

describe("fold", () => {
  it("lowercases", () => {
    expect(fold("ZAGREB")).toBe("zagreb");
  });

  /**
   * The bank is written with diacritics on purpose, so every comparison key has
   * to fold them or `Sibenik` and `Šibenik` read as two different questions.
   */
  it("folds the diacritics NFD can decompose", () => {
    expect(fold("Čačak ćevap Šibenik žaba")).toBe("cacak cevap sibenik zaba");
  });

  /**
   * The one that needs its own mapping. `đ` is a precomposed *letter*, not a
   * base plus a combining mark, so `NFD` leaves it exactly as it found it and a
   * combining-mark strip walks straight past. Without the explicit entry
   * `Đakovo` folds to `đakovo` and never matches `dakovo`.
   */
  it("folds đ, which NFD does not decompose", () => {
    expect("Đ".normalize("NFD")).toBe("Đ"); // the reason the mapping exists
    expect(fold("Đakovo")).toBe("dakovo");
    expect(fold("đon")).toBe("don");
    expect(fold("Đ ð")).toBe("d d");
  });

  it("turns punctuation into space rather than deleting it", () => {
    // Deleting would weld two words together: `grad-država` must stay two
    // tokens, not become `graddrzava`.
    expect(fold("grad-država")).toBe("grad drzava");
    expect(fold("Što, je - ovo?!")).toBe("sto je ovo");
  });

  it("collapses runs of whitespace and trims the ends", () => {
    expect(fold("  Što   je\tovo\n ")).toBe("sto je ovo");
  });

  it("keeps digits, which carry as much meaning as letters here", () => {
    expect(fold("Godina 1991.")).toBe("godina 1991");
  });

  it("folds an empty string to an empty string rather than throwing", () => {
    expect(fold("")).toBe("");
    expect(fold("   ?!  ")).toBe("");
  });
});

// --- answerCore -------------------------------------------------------------

describe("answerCore", () => {
  it("strips the Jeopardy! question-form", () => {
    expect(answerCore("Što je Tokio?")).toBe("tokio");
    expect(answerCore("Tko je Nikola Tesla?")).toBe("nikola tesla");
    expect(answerCore("Koja je rijeka Dunav?")).toBe("rijeka dunav");
    expect(answerCore("Gdje je Machu Picchu?")).toBe("machu picchu");
    expect(answerCore("What is Tokyo?")).toBe("tokyo");
  });

  it("leaves an answer with no question-form alone", () => {
    expect(answerCore("Dunav")).toBe("dunav");
    expect(answerCore("Nikola Tesla")).toBe("nikola tesla");
  });

  it("is case and diacritic insensitive", () => {
    expect(answerCore("ŠTO JE TOKIO?")).toBe("tokio");
    expect(answerCore("sto je tokio")).toBe("tokio");
    expect(answerCore("Što je Šibenik?")).toBe("sibenik");
  });

  /**
   * The prefix list is ordered longest-first for exactly this: `sto su` has to
   * be tried before `sto`, or the plural form leaves a stray `su` behind.
   */
  it("strips the longer plural form rather than a prefix of it", () => {
    expect(answerCore("Što su Alpe?")).toBe("alpe");
    expect(answerCore("Tko su Beatlesi?")).toBe("beatlesi");
  });

  /**
   * The prefix has to be followed by a space, so a word that merely *starts*
   * with one is not truncated. `Što jest` is not the `Što je` form.
   */
  it("does not strip a prefix that is only the start of a longer word", () => {
    expect(answerCore("Što jest istina?")).toBe("sto jest istina");
  });

  /** Only the leading form goes; a second one is part of the answer. */
  it("strips at most one question-form", () => {
    expect(answerCore("Što je što?")).toBe("sto");
  });
});

// --- stopwords --------------------------------------------------------------

describe("isStopword", () => {
  it("knows the Croatian function words a comparison must ignore", () => {
    for (const word of ["je", "koja", "koji", "u", "na", "sto", "tko"])
      expect(isStopword(word), word).toBe(true);
  });

  it("does not swallow content words", () => {
    for (const word of ["rijeka", "dunav", "grad", "rat"])
      expect(isStopword(word), word).toBe(false);
  });
});

// --- stem -------------------------------------------------------------------

describe("stem", () => {
  /** Nothing to remove from `rat` that leaves anything behind. */
  it("leaves short words whole", () => {
    expect(stem("rat")).toBe("rat");
    expect(stem("otok")).toBe("otok");
  });

  it("drops one character from a medium word", () => {
    expect(stem("tokio")).toBe("toki");
    expect(stem("rijeka")).toBe("rijek");
  });

  it("drops two characters from a long word", () => {
    expect(stem("tokijem")).toBe("tokij");
    expect(stem("svjetski")).toBe("svjets");
  });

  /**
   * The whole point of the stemmer: Croatian case endings are one to three
   * characters, so the declined forms of one word have to land on one stem.
   */
  it("collapses the declensions of a word onto one stem", () => {
    const forms = ["tokija", "tokiju", "tokijem"].map(stem);
    expect(new Set(forms).size).toBe(1);
  });

  it("keeps genuinely different words apart", () => {
    expect(stem("zagrebu")).not.toBe(stem("beogradu"));
  });
});

// --- contentWords -----------------------------------------------------------

describe("contentWords", () => {
  it("drops stopwords and anything too short to mean something", () => {
    // `koja`, `je` and `kroz`… `kroz` is four letters and not a stopword, so it
    // survives; `u` and `je` do not.
    expect(contentWords("Koja je rijeka koja teče kroz Egipat?")).toEqual([
      "rijeka",
      "tece",
      "kroz",
      "egipat",
    ]);
  });

  it("honours a stricter minimum length", () => {
    expect(contentWords("Rijeka koja teče kroz Egipat", 6)).toEqual([
      "rijeka",
      "egipat",
    ]);
  });

  it("returns nothing for a sentence made only of function words", () => {
    expect(contentWords("je i u na to")).toEqual([]);
  });

  it("folds before splitting, so diacritics do not survive into the words", () => {
    expect(contentWords("Šibenska županija")).toEqual([
      "sibenska",
      "zupanija",
    ]);
  });
});

// --- similarity -------------------------------------------------------------

describe("similarity", () => {
  it("scores an identical text 1", () => {
    const text = "Glavni grad Japana i najveći grad Azije";
    expect(similarity(text, text)).toBe(1);
  });

  it("scores texts with nothing in common 0", () => {
    expect(similarity("Glavni grad Japana", "Najdulja rijeka Afrike")).toBe(0);
  });

  /**
   * The case the whole function exists for: the failure mode of a generated
   * bank is the same fact asked twice in different words, which an exact key
   * sails straight past.
   */
  it("scores a reworded version of the same question high", () => {
    const score = similarity(
      "Ova rijeka izvire u njemačkom Schwarzwaldu i utječe u Crno more.",
      "Rijeka koja izvire u Schwarzwaldu i utječe u Crno more.",
    );
    expect(score).toBeGreaterThan(0.8);
    expect(score).toBeLessThan(1);
  });

  it("is symmetric", () => {
    const a = "Ova rijeka izvire u njemačkom Schwarzwaldu i utječe u Crno more.";
    const b = "Rijeka koja izvire u Schwarzwaldu i utječe u Crno more.";
    expect(similarity(a, b)).toBe(similarity(b, a));
  });

  /** Shared *stopwords* are not shared meaning. */
  it("ignores function words entirely", () => {
    expect(similarity("Koja je ovo i to", "Koji su ovi na tom")).toBe(0);
  });

  it("scores 0 when either side has no content words at all", () => {
    expect(similarity("je i u", "Glavni grad Japana")).toBe(0);
    expect(similarity("", "")).toBe(0);
  });

  /**
   * Comparison is on stems, so a declined restatement still scores.
   *
   * Note the limit of a fixed-width stemmer: this works because `Zagreb` and
   * `Zagrebu` fall either side of the six-character cut and land on `zagre`. A
   * pair that straddles the cut the other way - `Tokio` (5) stems to `toki`,
   * `Tokija` (6) to `tokij` - does *not* converge, so `similarity` will miss it.
   */
  it("matches across declension", () => {
    expect(
      similarity("Grad Zagreb i Hrvatska", "Zagrebu i Hrvatskoj"),
    ).toBeGreaterThan(0);
  });
});
