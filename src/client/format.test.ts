/**
 * The string helpers every surface renders through.
 *
 * Pure functions with no DOM, so these run in plain node. They are tiny enough
 * to look obviously correct, which is exactly why they are worth pinning: the
 * board, the cockpit and the phones all read money and colours from here, so a
 * quiet change to a format shows up in six places at once.
 */

import { describe, expect, it } from "vitest";

import { buzzDelta, money, playerColor, playerTint } from "./format.js";

describe("money", () => {
  it("writes a plain dollar amount", () => {
    expect(money(200)).toBe("$200");
  });

  it("writes zero without a sign", () => {
    expect(money(0)).toBe("$0");
  });

  /**
   * The show puts the minus *outside* the dollar sign - `-$400`, never `$-400`.
   * Scores go negative often enough (a wrong answer on the first clue does it)
   * that this is the case most likely to be seen and most likely to look wrong.
   */
  it("puts the sign outside the dollar sign for debts", () => {
    expect(money(-400)).toBe("-$400");
    expect(money(-1200)).toBe("-$1,200");
  });

  it("separates thousands", () => {
    expect(money(1200)).toBe("$1,200");
    expect(money(2000)).toBe("$2,000");
  });

  it("keeps separating as scores get big", () => {
    expect(money(24000)).toBe("$24,000");
    expect(money(1000000)).toBe("$1,000,000");
  });
});

describe("playerColor", () => {
  it("indexes into the token palette", () => {
    expect(playerColor(0)).toBe("var(--player-0)");
    expect(playerColor(5)).toBe("var(--player-5)");
  });

  /**
   * Join order is unbounded but the palette only has six entries, so a seventh
   * player has to land back on the first colour rather than on a token that was
   * never defined - an undefined var falls back to gold and two podiums would
   * silently share a look.
   */
  it("wraps back around past the sixth colour", () => {
    expect(playerColor(6)).toBe("var(--player-0)");
    expect(playerColor(13)).toBe("var(--player-1)");
  });
});

describe("playerTint", () => {
  it("carries the colour as a CSS custom property", () => {
    expect(playerTint(2)).toEqual({ "--player-color": "var(--player-2)" });
  });

  it("wraps the same way the colour lookup does", () => {
    expect(playerTint(7)).toEqual({ "--player-color": "var(--player-1)" });
  });
});

describe("buzzDelta", () => {
  it("renders milliseconds as signed seconds", () => {
    expect(buzzDelta(310)).toBe("+0.31s");
    expect(buzzDelta(1234)).toBe("+1.23s");
  });

  /**
   * Two decimals always, even when the number is round - the deltas are shown
   * stacked under one another and a `+1s` among `+0.31s` breaks the column.
   */
  it("keeps two decimals for round numbers", () => {
    expect(buzzDelta(1000)).toBe("+1.00s");
    expect(buzzDelta(0)).toBe("+0.00s");
  });

  it("rounds rather than truncating", () => {
    expect(buzzDelta(316)).toBe("+0.32s");
  });
});
