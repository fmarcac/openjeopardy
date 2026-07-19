/**
 * A tiny element builder. Three surfaces render from plain state objects, and a
 * framework would be more machinery than the job needs - but building DOM by
 * hand without a helper turns into a wall of `createElement`/`appendChild`.
 */

type Child = Node | string | number | false | null | undefined;

interface Attributes {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration> | Record<string, string>;
  text?: string;
  html?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);

  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;

    if (key === "class") element.className = String(value);
    else if (key === "text") element.textContent = String(value);
    else if (key === "html") element.innerHTML = String(value);
    else if (key === "style" && typeof value === "object")
      Object.assign(element.style, value);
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

export function clear(element: Element): void {
  element.replaceChildren();
}

/**
 * A fingerprint of everything in a view *except* the running clocks.
 *
 * Deadlines tick constantly; if they counted toward "has anything changed?"
 * every surface would rebuild its DOM on every frame - which is what tears
 * buttons out from under the cursor and makes the interface flash. Clocks are
 * animated separately by the ticker, so they are excluded here.
 */
export function viewSignature(view: Record<string, unknown>): string {
  const { buzzOpensAt: _a, buzzClosesAt: _b, answerDueAt: _c, ...rest } = view;
  return JSON.stringify(rest);
}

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
