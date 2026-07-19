/**
 * A tiny element builder. Three surfaces render from plain state objects, and a
 * framework would be more machinery than the job needs - but building DOM by
 * hand without a helper turns into a wall of `createElement`/`appendChild`.
 */

type Child = Node | string | number | false | null | undefined;

/** A class list where falsy entries drop out, so callers can inline conditions. */
export type ClassList = (string | false | null | undefined)[];

export interface Attributes {
  class?: string | ClassList;
  style?: string | Record<string, string>;
  text?: string;
  html?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

/** `["a", cond && "b"]` → `"a b"`. The falsy-filter every surface was repeating. */
export function classes(...parts: ClassList): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * Apply a style object.
 *
 * Custom properties have to go through `setProperty`: `CSSStyleDeclaration`
 * only exposes named setters for *known* CSS properties, so assigning `--x`
 * directly lands as a plain JS expando and never reaches the element. That is
 * not a hypothetical - every `--player-color` in this app was being dropped
 * that way, and every podium silently fell back to gold.
 */
function applyStyle(element: HTMLElement, style: Record<string, string>): void {
  for (const [property, value] of Object.entries(style)) {
    if (property.startsWith("--")) element.style.setProperty(property, value);
    else element.style[property as never] = value as never;
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);

  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;

    if (key === "class")
      element.className = Array.isArray(value)
        ? classes(...value)
        : String(value);
    else if (key === "text") element.textContent = String(value);
    else if (key === "html") element.innerHTML = String(value);
    else if (key === "style" && typeof value === "object")
      applyStyle(element, value as Record<string, string>);
    else if (key.startsWith("on") && typeof value === "function") {
      element.addEventListener(
        key.slice(2).toLowerCase(),
        value as EventListener,
      );
    } else if (key === "disabled")
      element.toggleAttribute("disabled", Boolean(value));
    else element.setAttribute(key, String(value));
  }

  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : String(child));
  }

  return element;
}

/** Children that may be absent, for spreading into `h(...)`. */
export function present(
  ...children: (Node | null | undefined | false)[]
): Node[] {
  return children.filter((child): child is Node => Boolean(child));
}

export function clear(element: Element): void {
  element.replaceChildren();
}

/**
 * Counts a number up or down instead of snapping to it. Scores changing is the
 * moment everyone in the room is watching, so it should take a beat.
 */
export function animateNumber(
  element: HTMLElement,
  from: number,
  to: number,
  format: (value: number) => string,
  durationMs = 550,
): void {
  if (
    from === to ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    element.textContent = format(to);
    return;
  }

  const started = performance.now();
  const step = (now: number) => {
    const progress = Math.min((now - started) / durationMs, 1);
    // Ease out - fast off the mark, settling into the final figure.
    const eased = 1 - (1 - progress) ** 3;
    element.textContent = format(Math.round(from + (to - from) * eased));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/*
 * --- Which of these are new? ------------------------------------------------
 *
 * Every surface rebuilds its DOM whenever the room changes, and a CSS animation
 * on a freshly-created element runs from the beginning. So anything that
 * animates *on arrival* replays on every unrelated state push: the clue overlay
 * re-zoomed when somebody buzzed, the Daily Double splash flew in again on
 * every buy-in, and revealing the third Final response set the first two
 * writing again.
 *
 * The same bug three times, so this is the primitive rather than a fourth
 * one-off flag. Entrance animations live on an `--enter` modifier and that
 * modifier is only applied to keys `arrivals` has not seen before - opt in to
 * animating rather than opt out, because a missing `--enter` is a still frame
 * and a missing `--settled` was the bug.
 */

/** The keys each scope saw on its last render. */
const lastSeen = new Map<string, Set<string>>();

/**
 * Which of `keys` were not on screen at this scope's last render.
 *
 * Handles both shapes the bug takes. For one thing that gets replaced - the
 * clue on screen - pass a single key, and it is new exactly when it changes.
 * For a collection that fills up - who has bought in, who has rung in - pass
 * them all, and only the ones that just arrived come back.
 *
 * Must be called once per render of the thing it describes: it records what it
 * was told, so calling it twice in one pass means the second call sees the
 * first call's answer. An empty list clears the scope, which is what makes a
 * collection animate again from scratch the next time it fills.
 */
export function arrivals(
  scope: string,
  keys: readonly string[],
): ReadonlySet<string> {
  const before = lastSeen.get(scope);
  const now = new Set(keys);
  lastSeen.set(scope, now);

  if (!before) return now;
  const fresh = new Set<string>();
  for (const key of now) if (!before.has(key)) fresh.add(key);
  return fresh;
}

/** True when a single keyed thing has just replaced whatever was there. */
export function isNew(scope: string, key: string | null): boolean {
  return key !== null && arrivals(scope, [key]).has(key);
}

/** Test seam: a fresh page has seen nothing, and neither should a fresh test. */
export function forgetArrivals(): void {
  lastSeen.clear();
}
