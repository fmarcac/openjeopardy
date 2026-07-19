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

/**
 * `1st`, `2nd`, `3rd`, `4th` - where somebody came.
 *
 * Takes a *place*, one-based, because that is what both callers hold: a
 * standing on the podium and a finish in the buzz race. Written three times
 * across two surfaces before it lived here, twice one-based and once zero-based
 * - which is exactly the sort of thing that stays wrong for a while because it
 * only shows up in fourth place and beyond.
 */
export function place(rank: number): string {
  if (rank === 1) return "1st";
  if (rank === 2) return "2nd";
  if (rank === 3) return "3rd";
  return `${rank}th`;
}

/**
 * Find somebody by id, whatever shape of player the caller happens to hold.
 *
 * The reducer has `findPlayer(state, id)`, but every surface holds a
 * `PlayerView` rather than a `Player`, so each of them rolled its own `find`.
 * Generic over anything with an `id`, which is all this ever needed to know.
 */
export function byId<T extends { readonly id: string }>(
  people: readonly T[],
  id: string | null | undefined,
): T | null {
  if (id == null) return null;
  return people.find((person) => person.id === id) ?? null;
}

/**
 * Standings order: highest score first, ties broken by name.
 *
 * The name tiebreak matters. Three surfaces sorted on score alone, which leaves
 * tied players in whatever order `Array.sort` happened to produce - so the
 * podium, the cockpit's final list and the projection's own ranking could each
 * show a tie differently, on the one screen where the room is comparing them.
 * The reducer already sorts this way when it freezes a written field.
 */
export function byStanding<T extends { readonly score: number; readonly name: string }>(
  players: readonly T[],
): T[] {
  return [...players].sort(
    (a, b) => b.score - a.score || a.name.localeCompare(b.name),
  );
}
