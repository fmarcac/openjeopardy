import { describe, expect, it } from "vitest";

import { derivedValue, parseGame, parseGameText } from "./schema.js";

/** A minimal game that validates, which individual tests then break on purpose. */
function validFile(): Record<string, unknown> {
  const category = (name: string) => ({
    name,
    clues: [0, 1, 2].map((row) => ({
      clue: `${name} clue ${row}`,
      answer: `${name} answer ${row}`,
    })),
  });
  return {
    title: "Fixture",
    rounds: [{ categories: [category("ONE"), category("TWO")] }],
    final: { category: "FINALE", clue: "A clue", answer: "An answer" },
  };
}

/** Apply a mutation to a deep copy, so tests can't leak into each other. */
function broken(mutate: (file: any) => void): unknown {
  const file = structuredClone(validFile());
  mutate(file);
  return file;
}

const errorsOf = (input: unknown): readonly string[] => {
  const result = parseGame(input);
  return result.ok ? [] : result.errors;
};

describe("accepting a valid game", () => {
  it("parses and normalizes", () => {
    const result = parseGame(validFile());
    expect(result.ok).toBe(true);
  });

  it("assigns stable board coordinates as clue ids", () => {
    const result = parseGame(validFile());
    if (!result.ok) throw new Error(result.errors.join("; "));
    expect(result.game.rounds[0]!.categories[1]!.clues[2]!.id).toBe("r0c1q2");
  });

  it("derives clue values from the row and doubles them in round two", () => {
    expect(derivedValue(0, 0)).toBe(200);
    expect(derivedValue(0, 4)).toBe(1000);
    expect(derivedValue(1, 0)).toBe(400);
    expect(derivedValue(1, 4)).toBe(2000);
  });

  it("lets an author override a single clue value", () => {
    const file: any = validFile();
    file.rounds[0].categories[0].clues[0].value = 1337;
    const result = parseGame(file);
    if (!result.ok) throw new Error(result.errors.join("; "));
    expect(result.game.rounds[0]!.categories[0]!.clues[0]!.value).toBe(1337);
    expect(result.game.rounds[0]!.topValue).toBe(1337);
  });

  it("names the rounds after the show by default", () => {
    const file: any = validFile();
    file.rounds.push(structuredClone(file.rounds[0]));
    const result = parseGame(file);
    if (!result.ok) throw new Error(result.errors.join("; "));
    expect(result.game.rounds.map((round) => round.name)).toEqual([
      "Jeopardy!",
      "Double Jeopardy!",
    ]);
  });

  it("keeps media on the clues that carry it", () => {
    const file: any = validFile();
    file.rounds[0].categories[0].clues[0].image = "https://example.test/a.png";
    file.rounds[0].categories[0].clues[1].audio = "data:audio/wav;base64,AAA";
    const result = parseGame(file);
    if (!result.ok) throw new Error(result.errors.join("; "));
    const clues = result.game.rounds[0]!.categories[0]!.clues;
    expect(clues[0]!.image).toBe("https://example.test/a.png");
    expect(clues[1]!.audio).toBe("data:audio/wav;base64,AAA");
    expect(clues[2]!.image).toBeUndefined();
  });
});

describe("rejecting a broken game", () => {
  it("reports a JSON syntax error in plain language", () => {
    const result = parseGameText('{ "title": "oops", }');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/Not valid JSON/);
  });

  it("rejects a game with no final round", () => {
    expect(errorsOf(broken((file) => delete file.final)).join()).toMatch(
      /final/,
    );
  });

  it("rejects a game with no rounds", () => {
    expect(errorsOf(broken((file) => (file.rounds = []))).join()).toMatch(
      /at least one round/,
    );
  });

  it("rejects more than two rounds", () => {
    const errors = errorsOf(
      broken((file) => {
        file.rounds = [file.rounds[0], file.rounds[0], file.rounds[0]];
      }),
    );
    expect(errors.join()).toMatch(/more than two rounds/);
  });

  it("rejects a round with a single category", () => {
    expect(
      errorsOf(broken((file) => file.rounds[0].categories.pop())).join(),
    ).toMatch(/at least 2 categories/);
  });

  it("rejects a ragged board and says which category is the odd one out", () => {
    const errors = errorsOf(
      broken((file) => file.rounds[0].categories[1].clues.pop()),
    );
    expect(errors.join()).toMatch(
      /every category in a round must be the same height/,
    );
    expect(errors.join()).toMatch(/"TWO"/);
  });

  it("rejects an empty answer", () => {
    expect(
      errorsOf(
        broken(
          (file) => (file.rounds[0].categories[0].clues[1].answer = "   "),
        ),
      ).join(),
    ).toMatch(/answer cannot be empty/);
  });

  it("rejects a misspelled field instead of silently dropping it", () => {
    const errors = errorsOf(
      broken((file) => {
        const clue = file.rounds[0].categories[0].clues[0];
        clue.question = clue.clue;
        delete clue.clue;
      }),
    );
    expect(errors.join()).toMatch(/question|Unrecognized/);
  });

  it("rejects a negative clue value", () => {
    expect(
      errorsOf(
        broken((file) => (file.rounds[0].categories[0].clues[0].value = -100)),
      ),
    ).not.toHaveLength(0);
  });

  it("rejects a non-object entirely", () => {
    expect(parseGame(null).ok).toBe(false);
    expect(parseGame([]).ok).toBe(false);
    expect(parseGame("a game").ok).toBe(false);
  });
});

describe("error messages", () => {
  it("point at the offending clue by category name and index", () => {
    const errors = errorsOf(
      broken((file) => (file.rounds[0].categories[1].clues[2].answer = "")),
    );
    expect(errors[0]).toContain("rounds[0]");
    expect(errors[0]).toContain('categories[1] "TWO"');
    expect(errors[0]).toContain("clues[2]");
  });
});
