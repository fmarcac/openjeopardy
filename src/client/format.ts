/** Turning game values into the strings and colours the surfaces show. */

/** `$1,200` / `-$400` - the show writes the sign outside the dollar sign. */
export function money(amount: number): string {
  const sign = amount < 0 ? "-" : "";
  return `${sign}$${Math.abs(amount).toLocaleString("en-US")}`;
}

/** Podium colors come from the token palette, indexed by join order. */
export function playerColor(colorIndex: number): string {
  return `var(--player-${colorIndex % 6})`;
}

/**
 * The style object that carries a player's colour into CSS.
 *
 * Every surface tints something by whoever it belongs to, and each of them was
 * hand-writing this object plus a cast to get it past the type checker. The
 * cast was hiding a real bug (see `applyStyle` in dom.ts), so the shape lives
 * here once instead.
 */
export function playerTint(colorIndex: number): Record<string, string> {
  return { "--player-color": playerColor(colorIndex) };
}

/** `+0.31s` - how far behind the winner somebody rang in. */
export function buzzDelta(deltaMs: number): string {
  return `+${(deltaMs / 1000).toFixed(2)}s`;
}
