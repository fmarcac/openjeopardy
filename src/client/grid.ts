/**
 * The board, as a grid of buttons.
 *
 * Drawn twice: on the cockpit as the host's backstop, and on the phone of
 * whoever holds the board, which is where the pick actually lives. The two
 * screens want different affordances - the host sees where the Daily Doubles
 * are and can point a D-pad at a square, the phone must never learn either -
 * but the structure underneath is identical, and it was written out twice.
 *
 * One flat grid rather than a row of independent columns, and that is
 * load-bearing: laid out as columns, each one sizes its own header, so the $400
 * row sits at a different height in every column as soon as one category name
 * wraps to two lines. `src/client/boot.test.ts` asserts the flat shape.
 */

import { h } from "./dom.js";
import { money } from "./format.js";

/** Only what a grid cell needs, so both surfaces' tile shapes satisfy it. */
export interface GridTile {
  readonly id: string;
  readonly value: number;
  readonly played: boolean;
}

export interface GridCategory<T extends GridTile> {
  readonly name: string;
  readonly tiles: readonly T[];
}

export interface GridOptions<T extends GridTile> {
  /** BEM block for the emitted classes - `picker` on the host, `pick` on a phone. */
  readonly block: string;
  /**
   * The container's own class, where it is not simply the block.
   *
   * The phone's grid sits inside a wrapper that already owns `pick`, so its
   * container is `pick__grid`; the cockpit's picker *is* `picker`.
   */
  readonly containerClass?: string;
  readonly categories: readonly GridCategory<T>[];
  readonly onPick: (tile: T) => void;
  /**
   * Extra classes and attributes for one cell, by surface.
   *
   * This is the whole difference between the two callers, and it is deliberately
   * the only difference: anything a phone must not know - which square hides a
   * Daily Double, what the clue says - is simply never asked for here, rather
   * than being fetched and then withheld.
   */
  readonly decorate?: (
    tile: T,
    position: { column: number; row: number },
  ) => { classes?: readonly (string | false | null | undefined)[]; title?: string };
}

export function renderBoardGrid<T extends GridTile>(
  options: GridOptions<T>,
): HTMLElement {
  const { block, categories, onPick, decorate } = options;
  const containerClass = options.containerClass ?? block;
  const rows = categories[0]?.tiles.length ?? 5;

  const grid = h("div", {
    class: containerClass,
    style: {
      gridTemplateColumns: `repeat(${categories.length}, minmax(0, 1fr))`,
    },
  });

  for (const category of categories) {
    grid.append(h("div", { class: `${block}__head`, text: category.name }));
  }

  for (let row = 0; row < rows; row += 1) {
    for (const [column, category] of categories.entries()) {
      const tile = category.tiles[row];
      // A ragged board - a category with fewer clues than the tallest one -
      // leaves a hole rather than shifting everything below it up a row.
      if (!tile) continue;

      const extra = decorate?.(tile, { column, row }) ?? {};
      grid.append(
        h("button", {
          class: [`${block}__cell`, ...(extra.classes ?? [])],
          type: "button",
          text: tile.played ? "" : money(tile.value),
          // Belt and braces: disabled, *and* the handler refuses. The phone
          // rebuilds this grid constantly and a tap can land on a cell that was
          // live when the finger started moving.
          disabled: tile.played,
          ...(extra.title !== undefined ? { title: extra.title } : {}),
          onclick: () => {
            if (tile.played) return;
            onPick(tile);
          },
        }),
      );
    }
  }

  return grid;
}
