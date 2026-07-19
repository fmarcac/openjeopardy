/**
 * Whether the cockpit is being held rather than sat at.
 *
 * Resolved in JS rather than left to CSS because the difference is structural,
 * not cosmetic: on a phone the two reference columns become collapsed sections,
 * and a `<details>` that is closed cannot be forced open again by a stylesheet.
 * The same reasoning `theme.ts` uses for resolving `system` up front.
 *
 * The breakpoint matches the one in `styles/mobile.css`. It is a single number
 * in two places, which is a real cost - but the alternative is reading a class
 * off the DOM during render, and a layout that depends on what it just drew is
 * worse than a number written twice.
 */

const HANDHELD = "(max-width: 900px)";

let query: MediaQueryList | null = null;

function matcher(): MediaQueryList | null {
  if (query) return query;
  try {
    query = window.matchMedia(HANDHELD);
    return query;
  } catch {
    // No matchMedia - a very old browser, or a test environment. Assume the
    // laptop layout, which is the one that degrades gracefully.
    return null;
  }
}

export function isHandheld(): boolean {
  return matcher()?.matches ?? false;
}

/** Redraw when the cockpit crosses the breakpoint - a rotation, mostly. */
export function onLayoutChange(listener: () => void): void {
  matcher()?.addEventListener("change", listener);
}
