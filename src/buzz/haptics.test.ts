/**
 * The patterns have to be tellable apart in a pocket, which is the only place
 * they are ever felt. A test cannot judge that - but it can hold the line on
 * the two properties the design rests on.
 */

import { describe, expect, it, vi } from "vitest";

import { haptic, HAPTIC_PATTERNS, type Haptic } from "./haptics.js";

const KINDS = Object.keys(HAPTIC_PATTERNS) as Haptic[];

/** Total milliseconds of *buzzing*, ignoring the gaps between pulses. */
function weight(pattern: number | readonly number[]): number {
  if (typeof pattern === "number") return pattern;
  return pattern.filter((_, index) => index % 2 === 0).reduce((a, b) => a + b, 0);
}

describe("the haptic vocabulary", () => {
  it("gives no two moments the same pattern", () => {
    // `wrong` and `lockedOut` are deliberately identical: both mean "you are
    // out of this clue" to the hand holding the phone, and inventing a
    // distinction the player cannot use is worse than sharing one.
    const distinct = new Set(
      KINDS.filter((kind) => kind !== "lockedOut").map((kind) =>
        JSON.stringify(HAPTIC_PATTERNS[kind]),
      ),
    );
    expect(distinct.size).toBe(KINDS.length - 1);
    expect(HAPTIC_PATTERNS.wrong).toEqual(HAPTIC_PATTERNS.lockedOut);
  });

  /*
   * Good news climbs; bad news is one flat buzz. A player should be able to
   * tell a correct ruling from a wrong one without looking, and the shape is
   * what carries that - not the length.
   */
  it("makes the two rulings opposite shapes", () => {
    expect(Array.isArray(HAPTIC_PATTERNS.correct)).toBe(true);
    expect(typeof HAPTIC_PATTERNS.wrong).toBe("number");
  });

  it("gives being on the hook the heaviest pattern", () => {
    const others = KINDS.filter((kind) => kind !== "yourTurn");
    for (const kind of others) {
      expect(weight(HAPTIC_PATTERNS.yourTurn)).toBeGreaterThanOrEqual(
        weight(HAPTIC_PATTERNS[kind]),
      );
    }
  });

  it("keeps every pattern short enough to be a cue rather than an alarm", () => {
    for (const kind of KINDS) expect(weight(HAPTIC_PATTERNS[kind])).toBeLessThan(500);
  });
});

describe("firing one", () => {
  it("passes the pattern to the handset", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic("yourBoard");
    expect(vibrate).toHaveBeenCalledWith(HAPTIC_PATTERNS.yourBoard);
    vi.unstubAllGlobals();
  });

  /* iOS ignores the API entirely and every browser blocks it before a gesture,
     so this is a bonus on top of the colour and must never be load-bearing. */
  it("does nothing on a handset without the API", () => {
    vi.stubGlobal("navigator", {});
    expect(() => haptic("correct")).not.toThrow();
    vi.unstubAllGlobals();
  });

  it("swallows a handset that throws", () => {
    vi.stubGlobal("navigator", {
      vibrate: () => {
        throw new Error("blocked");
      },
    });
    expect(() => haptic("wrong")).not.toThrow();
    vi.unstubAllGlobals();
  });
});
