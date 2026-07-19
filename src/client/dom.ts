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
      element.className = Array.isArray(value) ? classes(...value) : String(value);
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
export function present(...children: (Node | null | undefined | false)[]): Node[] {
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
