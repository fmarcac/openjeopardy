/**
 * The board's clock: a label, a number, and a bar draining under it.
 *
 * One shape for every deadline the room is subject to, because a bar on its own
 * is not a clock - over ten seconds nobody can tell four from eight by looking
 * at one - and a number on its own is not read from a sofa. The pair is, and it
 * should look the same wherever it appears so the room only has to learn it
 * once.
 *
 * This lived twice, as `meter()` in the clue scene and again in the written
 * one, with the callback copy-pasted between them and the urgent threshold
 * picked slightly differently each time. A brief experiment with a single
 * always-on clock in the corner of the screen replaced neither of them and
 * duplicated both, so it went; this is the thing it should have been.
 *
 * Writes into text nodes and custom properties through `context.countdown`, so
 * a ticking clock never rebuilds anything - see the invariant in the README.
 */

import { h } from "../../client/dom.js";
import type { RenderContext } from "../../client/surface.js";

export interface CountdownOptions {
  readonly label: string;
  readonly deadline: number | null;
  /** The full window, so the bar drains against what this phase actually got. */
  readonly windowMs: number;
  /** What the number says once the deadline has passed. */
  readonly expired: string;
  /** Seconds left at which it turns to the signal colour. */
  readonly urgentAt?: number;
  /** Wider bar, for a clock that is the only thing on that part of the screen. */
  readonly wide?: boolean;
  /**
   * Anything else that should carry `--urgent` at the same moment - the pick
   * clock reddens its whole card rather than just its number, because losing
   * the board is the one thing here that takes a turn from somebody who has not
   * done anything, and a small figure changing colour is not enough warning.
   */
  readonly alsoUrgent?: readonly (readonly [HTMLElement, string])[];
}

const DEFAULT_URGENT_AT = 5;

export function renderCountdown(
  context: RenderContext,
  options: CountdownOptions,
): HTMLElement {
  const value = h("div", { class: "countdown__value", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const element = h(
    "div",
    { class: ["countdown", options.wide && "countdown--wide"] },
    h("div", { class: "countdown__label", text: options.label }),
    value,
    h("div", { class: "countdown__bar" }, fill),
  );

  const urgentAt = options.urgentAt ?? DEFAULT_URGENT_AT;

  context.countdown(options.deadline, options.windowMs, (left, progress) => {
    value.textContent = left > 0 ? `${left.toFixed(1)}s` : options.expired;
    /*
     * `left > 0` matters. `Countdown.remaining` floors at zero, so without it
     * an expired clock stays urgent - pulsing red at a room the deadline has
     * already passed for. Several of the hand-rolled copies of this were
     * missing the guard and several were not, which is the sort of thing one
     * primitive is for.
     */
    const urgent = left > 0 && left <= urgentAt;
    value.classList.toggle("countdown__value--urgent", urgent);
    for (const [node, className] of options.alsoUrgent ?? [])
      node.classList.toggle(className, urgent);
    fill.style.setProperty("--fill", String(progress));
  });

  return element;
}
