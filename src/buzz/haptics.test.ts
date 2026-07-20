/**
 * The patterns have to be tellable apart in a pocket, which is the only place
 * they are ever felt. A test cannot judge that - but it can hold the line on
 * the two properties the design rests on.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  haptic,
  HAPTIC_PATTERNS,
  hapticSupport,
  resetHapticSupport,
  type Haptic,
} from "./haptics.js";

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
  beforeEach(() => resetHapticSupport());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetHapticSupport();
  });

  it("passes the pattern to the handset", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic("yourBoard");
    expect(vibrate).toHaveBeenCalledWith(HAPTIC_PATTERNS.yourBoard);
  });

  /* iOS ignores the API entirely and every browser blocks it before a gesture,
     so this is a bonus on top of the colour and must never be load-bearing. */
  /*
   * No browser on iOS implements the Vibration API - Safari never has, and
   * Chrome and Firefox there are WebKit underneath. So this is not an edge
   * case, it is half the handsets in a room, and it must be silent rather than
   * broken.
   */
  it("does nothing on a handset without the API", () => {
    vi.stubGlobal("navigator", {});
    expect(() => haptic("correct")).not.toThrow();
    expect(hapticSupport()).not.toBe("vibration");
  });

  it("swallows a handset that throws", () => {
    vi.stubGlobal("navigator", {
      vibrate: () => {
        throw new Error("blocked");
      },
    });
    expect(() => haptic("wrong")).not.toThrow();
  });

  it("reports the Vibration API when it is there", () => {
    vi.stubGlobal("navigator", { vibrate: vi.fn() });
    expect(hapticSupport()).toBe("vibration");
  });

  /* The `switch` attribute is Safari-only, so jsdom reports no support and the
     detection has to come out as `none` rather than claiming a tap it cannot
     produce. */
  it("does not claim the iOS tap where the control is unsupported", () => {
    vi.stubGlobal("navigator", {});
    expect(hapticSupport()).toBe("none");
  });
});
