/**
 * Every clock in the game: a label, a number, and a bar draining under it.
 *
 * One shape for every deadline the room is subject to, because a bar on its own
 * is not a clock - over ten seconds nobody can tell four from eight by looking
 * at one - and a number on its own is not read from a sofa. The pair is, and it
 * should look the same wherever it appears so the room only has to learn it
 * once.
 *
 * It had been hand-rolled at fourteen call sites across the three surfaces,
 * with the callback copy-pasted and the details picked slightly differently
 * each time: six different urgent thresholds for one concept, `toFixed(1)` and
 * `Math.ceil` on the same visual element three lines apart, and - the reason
 * this is a bug fix and not only a tidy-up - the `left > 0` guard present at
 * some sites and missing at others, so an expired clock sat pulsing red at a
 * room the deadline had already passed for.
 *
 * Two entry points, because the callers genuinely differ. `renderCountdown`
 * builds the subtree; `bindCountdown` drives nodes the caller already owns,
 * which is what the phone's buzzer needs - there the number is the button's own
 * label and there is nothing to build.
 *
 * Both write into text nodes and custom properties through `context.countdown`,
 * so a ticking clock never rebuilds anything - see the invariant in the README.
 */

import { h } from "./dom.js";
import type { RenderContext } from "./surface.js";

export interface CountdownOptions {
  /** Only `renderCountdown` draws this; `bindCountdown` ignores it. */
  readonly label?: string;
  readonly deadline: number | null;
  /** The full window, so the bar drains against what this phase actually got. */
  readonly windowMs: number;
  /** What the number says once the deadline has passed. */
  readonly expired: string;
  /** How the number reads. `tenths` by default; `whole` for ambient clocks. */
  readonly format?: (secondsLeft: number) => string;
  /** Fired once, the first frame the clock goes urgent. */
  readonly onUrgent?: () => void;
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

/** Five seconds is long enough to react to and short enough to mean something. */
export const DEFAULT_URGENT_AT = 5;

/** `12.3s` - the default, for a clock somebody is acting against. */
export const tenths = (left: number): string => `${left.toFixed(1)}s`;
/** `12s` - for an ambient clock that is taken in rather than studied. */
export const whole = (left: number): string => `${Math.ceil(left)}s`;

/** The nodes a countdown drives, wherever they came from. */
export interface CountdownNodes {
  /** Gets the number. */
  readonly value: HTMLElement;
  /** Gets `--fill`, 1 → 0. Omitted where a clock has no bar. */
  readonly fill?: HTMLElement;
  /** Gets the urgent class. Defaults to `value`. */
  readonly urgentTarget?: HTMLElement;
  readonly urgentClass?: string;
}

/**
 * Drive nodes the caller already made.
 *
 * The reason this exists apart from `renderCountdown`: the phone's buzzer *is*
 * the clock - the number is the button's label - so there is no subtree to
 * build and nothing to append. Before this, every one of those six branches
 * hand-rolled its own callback and none of them had the `left > 0` guard.
 */
export function bindCountdown(
  context: RenderContext,
  nodes: CountdownNodes,
  options: CountdownOptions,
): void {
  const urgentAt = options.urgentAt ?? DEFAULT_URGENT_AT;
  const format = options.format ?? tenths;
  const target = nodes.urgentTarget ?? nodes.value;
  const urgentClass = nodes.urgentClass ?? "countdown__value--urgent";

  context.countdown(options.deadline, options.windowMs, (left, progress) => {
    nodes.value.textContent = left > 0 ? format(left) : options.expired;
    /*
     * `left > 0` matters. `Countdown.remaining` floors at zero, so without it
     * an expired clock stays urgent - pulsing red at a room the deadline has
     * already passed for. Half the hand-rolled copies had this guard and half
     * did not, which is the sort of thing one primitive is for.
     */
    const urgent = left > 0 && left <= urgentAt;
    target.classList.toggle(urgentClass, urgent);
    for (const [node, className] of options.alsoUrgent ?? [])
      node.classList.toggle(className, urgent);
    // Fired once, on the way in. The phone buzzes the hand holding it.
    if (urgent && !warned && options.onUrgent) {
      warned = true;
      options.onUrgent();
    }
    nodes.fill?.style.setProperty("--fill", String(progress));
  });

  let warned = false;
}

export function renderCountdown(
  context: RenderContext,
  options: CountdownOptions,
): HTMLElement {
  const value = h("div", { class: "countdown__value", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const element = h(
    "div",
    { class: ["countdown", options.wide && "countdown--wide"] },
    h("div", { class: "countdown__label", text: options.label ?? "" }),
    value,
    h("div", { class: "countdown__bar" }, fill),
  );

  bindCountdown(context, { value, fill }, options);
  return element;
}
