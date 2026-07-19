/**
 * Croatian-aware text normalisation, for comparing questions to each other and
 * to their own answers.
 *
 * Two things make this more than `toLowerCase()`:
 *
 * **Diacritics.** The bank is written with them - that is the point - but a
 * question typed `Sibenik` and one typed `Šibenik` are the same question, so
 * every comparison key folds them. `č ć` → `c`, `š` → `s`, `ž` → `z`, `đ` → `d`.
 * Note `đ` is not a composed character: NFD leaves it alone, so it needs its own
 * mapping rather than a combining-mark strip.
 *
 * **Inflection.** Croatian declines heavily: the answer `Tokio` shows up in a
 * clue as `Tokiju`, `Tokija`, `Tokijem`. Comparing whole words would miss every
 * one of those, so words are reduced to a crude stem - a prefix - which is
 * blunt but catches the cases that matter and is easy to reason about when it
 * gets something wrong.
 */

/** Letters that a combining-mark strip will not handle on its own. */
const FOLD: Record<string, string> = {
  đ: "d",
  Đ: "d",
  ð: "d",
};

/**
 * Fold to a comparable form: lowercase, no diacritics, no punctuation, single
 * spaces. This is the basis of every key in this file.
 */
export function fold(text: string): string {
  return (
    text
      .normalize("NFD")
      // Strip combining marks left behind by the decomposition.
      .replace(/[̀-ͯ]/g, "")
      .replace(/[đĐð]/g, (character) => FOLD[character] ?? character)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * The question-forms a Jeopardy! answer is phrased in, which carry no meaning
 * for comparison. Longest first, so `sto su` is stripped before `sto`.
 */
const ANSWER_PREFIXES = [
  "tko su",
  "tko je",
  "sto su",
  "sto je",
  "koji su",
  "koja je",
  "koje je",
  "koji je",
  "gdje je",
  "kada je",
  "what is",
  "what are",
  "who is",
  "who are",
];

/**
 * An answer with its question-form removed: `Što je Tokio?` → `tokio`.
 *
 * This is what gets compared, both for duplicate answers and for checking
 * whether a clue gives itself away - `Tokio` is the answer, `Što je` is
 * packaging.
 */
export function answerCore(answer: string): string {
  let core = fold(answer);
  for (const prefix of ANSWER_PREFIXES) {
    if (core.startsWith(`${prefix} `)) {
      core = core.slice(prefix.length + 1);
      break;
    }
  }
  return core.trim();
}

/**
 * Croatian function words, plus the handful of English ones the bank picks up
 * in loaned phrases. Excluded from every content comparison: a clue and an
 * answer sharing `koji` says nothing about either.
 */
const STOPWORDS = new Set([
  "a",
  "ali",
  "bi",
  "bio",
  "bila",
  "bili",
  "bilo",
  "biti",
  "ce",
  "cega",
  "cemu",
  "da",
  "do",
  "dok",
  "ga",
  "i",
  "iako",
  "ih",
  "ili",
  "im",
  "iz",
  "ja",
  "je",
  "jedan",
  "jedna",
  "jedno",
  "jer",
  "joj",
  "jos",
  "ju",
  "kad",
  "kada",
  "kako",
  "kao",
  "koja",
  "koje",
  "koji",
  "kojim",
  "koju",
  "kod",
  "li",
  "me",
  "mi",
  "mu",
  "na",
  "nad",
  "nakon",
  "nas",
  "ne",
  "nego",
  "neka",
  "neki",
  "nekog",
  "netko",
  "nije",
  "nisu",
  "njegov",
  "njezin",
  "njih",
  "no",
  "o",
  "od",
  "oko",
  "on",
  "ona",
  "one",
  "oni",
  "ono",
  "onda",
  "osim",
  "pa",
  "po",
  "pod",
  "prema",
  "preko",
  "pri",
  "prije",
  "protiv",
  "s",
  "sa",
  "sam",
  "samo",
  "se",
  "si",
  "smo",
  "st",
  "sto",
  "su",
  "sve",
  "svi",
  "svoj",
  "ta",
  "taj",
  "tako",
  "te",
  "tada",
  "tim",
  "to",
  "tko",
  "u",
  "uz",
  "va",
  "vam",
  "vas",
  "ve",
  "vec",
  "vi",
  "za",
  "zbog",
  "ze",
  "the",
  "of",
  "and",
  "in",
  "is",
  "are",
  "a",
  "an",
  "this",
  "that",
]);

export function isStopword(word: string): boolean {
  return STOPWORDS.has(word);
}

/**
 * A crude stem: the word with its inflectional tail chopped off.
 *
 * Croatian case endings are one to three characters, so dropping the last two
 * from anything long enough catches `Tokio`/`Tokiju`/`Tokija` without
 * collapsing genuinely different words. Short words are left whole - there is
 * nothing to remove from `rat` that leaves anything behind.
 */
export function stem(word: string): string {
  if (word.length <= 4) return word;
  if (word.length <= 6) return word.slice(0, word.length - 1);
  return word.slice(0, word.length - 2);
}

/** Content words only: no stopwords, nothing too short to mean anything. */
export function contentWords(text: string, minLength = 4): string[] {
  return fold(text)
    .split(" ")
    .filter((word) => word.length >= minLength && !isStopword(word));
}

/** The comparison key for a clue's text. */
export function clueKey(clue: string): string {
  return fold(clue);
}

/** The comparison key for an answer, with its question-form removed. */
export function answerKey(answer: string): string {
  return answerCore(answer);
}

/**
 * How much two texts overlap, 0 to 1, by content words.
 *
 * Jaccard over stems rather than raw words, so a reworded question still scores
 * high. Used to catch near-duplicates that an exact key misses - the failure
 * mode of a generated bank is not the same sentence twice, it is the same fact
 * asked twice in different words.
 */
export function similarity(a: string, b: string): number {
  const left = new Set(contentWords(a).map(stem));
  const right = new Set(contentWords(b).map(stem));
  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}
