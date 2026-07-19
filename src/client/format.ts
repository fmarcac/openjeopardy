/** Turning game values into the strings and colours the surfaces show. */

/** `$1,200` / `-$400` - the show writes the sign outside the dollar sign. */
export function money(amount: number): string {
  const sign = amount < 0 ? "-" : "";
  return `${sign}$${Math.abs(amount).toLocaleString("en-US")}`;
}

const PALETTE_SIZE = 6;

/**
 * Podium colors come from the token palette, indexed by join order.
 *
 * The modulo is written the long way because JavaScript's `%` keeps the sign:
 * `-1 % 6` is `-1`, which would ask CSS for `var(--player--1)`. That token does
 * not exist, so it would fall back to gold and every such player would quietly
 * lose their colour - the same silent-fallback failure the custom property bug
 * caused. Nothing should hand this a negative index, but the cost of being sure
 * is one extra operation.
 */
export function playerColor(colorIndex: number): string {
  const index =
    ((Math.trunc(colorIndex) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
  return `var(--player-${index})`;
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

/**
 * `+0.31s` - how far behind the winner somebody rang in.
 *
 * The sign is derived rather than hardcoded. Deltas are measured from the
 * winner and so should never be negative, but a clock-offset correction that
 * made one slightly negative would otherwise render as `+-0.31s`.
 */
export function buzzDelta(deltaMs: number): string {
  const seconds = deltaMs / 1000;
  return `${seconds < 0 ? "" : "+"}${seconds.toFixed(2)}s`;
}
