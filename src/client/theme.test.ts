/**
 * @vitest-environment happy-dom
 *
 * The theme resolver.
 *
 * "system" is resolved in JS rather than in CSS, which buys `tokens.css` a
 * single light palette but hands this module two responsibilities a stylesheet
 * would have handled for free: it has to stamp `<html>` itself, and it has to
 * keep following the OS after the page has loaded. Both live in browser APIs
 * that are absent or hostile in the wild - `localStorage` throws outright in
 * private browsing - so the interesting cases here are the ones where the
 * platform refuses to cooperate and the app is still expected to render.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyTheme,
  nextPreference,
  readPreference,
  resolve,
  setPreference,
  startTheme,
} from "./theme.js";

const STORAGE_KEY = "openjeopardy:theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Enough of `MediaQueryList` to be listened to. Real ones can only be changed
 * by the OS, so the handlers are kept where a test can reach them and fire the
 * change itself.
 */
class FakeMediaQueryList {
  readonly handlers = new Set<() => void>();

  constructor(public matches: boolean) {}

  addEventListener(type: string, handler: () => void): void {
    if (type === "change") this.handlers.add(handler);
  }

  removeEventListener(type: string, handler: () => void): void {
    if (type === "change") this.handlers.delete(handler);
  }

  /** Flip the system setting and notify, the way toggling dark mode would. */
  emit(matches: boolean): void {
    this.matches = matches;
    for (const handler of [...this.handlers]) handler();
  }
}

let media: FakeMediaQueryList;
let queries: string[];
let store: Map<string, string>;

/** Replace the storage stub mid-test - private browsing throws on every call. */
function stubStorage(storage: Partial<Storage>): void {
  vi.stubGlobal("localStorage", storage);
}

function theme(): string | undefined {
  return document.documentElement.dataset["theme"];
}

beforeEach(() => {
  store = new Map();
  stubStorage({
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });

  queries = [];
  media = new FakeMediaQueryList(false);
  vi.stubGlobal("matchMedia", (query: string) => {
    queries.push(query);
    return media;
  });

  delete document.documentElement.dataset["theme"];
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset["theme"];
});

describe("readPreference", () => {
  it("defaults to system when nothing has been stored", () => {
    expect(readPreference()).toBe("system");
  });

  it("returns a stored preference", () => {
    store.set(STORAGE_KEY, "light");
    expect(readPreference()).toBe("light");
  });

  // The key is user-writable, and a stale or hand-edited value must not become
  // a `data-theme` nobody has a palette for.
  it("falls back to system for a value that is not a preference", () => {
    store.set(STORAGE_KEY, "hot-pink");
    expect(readPreference()).toBe("system");
  });

  it("degrades to system when storage throws", () => {
    stubStorage({
      getItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(readPreference()).toBe("system");
  });
});

describe("resolve", () => {
  it("follows prefers-color-scheme for system", () => {
    media.matches = true;
    expect(resolve("system")).toBe("dark");
    media.matches = false;
    expect(resolve("system")).toBe("light");
    expect(queries).toContain(DARK_QUERY);
  });

  // An explicit choice is the whole point of the toggle: it has to win over the
  // OS in both directions, not just the one that happens to differ.
  it("ignores the system setting once a theme is pinned", () => {
    media.matches = true;
    expect(resolve("light")).toBe("light");
    expect(resolve("dark")).toBe("dark");
    media.matches = false;
    expect(resolve("light")).toBe("light");
    expect(resolve("dark")).toBe("dark");
  });
});

describe("applyTheme", () => {
  it("stamps the resolved theme onto <html>", () => {
    expect(applyTheme("light")).toBe("light");
    expect(theme()).toBe("light");

    media.matches = true;
    expect(applyTheme("system")).toBe("dark");
    expect(theme()).toBe("dark");
  });

  // The board pins dark through this path and must not overwrite the host's
  // stored choice on the way.
  it("does not store the preference it applied", () => {
    applyTheme("dark");
    expect(store.has(STORAGE_KEY)).toBe(false);
  });
});

describe("setPreference", () => {
  it("persists and applies", () => {
    expect(setPreference("light")).toBe("light");
    expect(store.get(STORAGE_KEY)).toBe("light");
    expect(theme()).toBe("light");
  });

  it("stores system verbatim rather than the theme it resolved to", () => {
    media.matches = true;
    expect(setPreference("system")).toBe("dark");
    expect(store.get(STORAGE_KEY)).toBe("system");
  });

  // Private browsing loses the preference on refresh, but losing the *session*
  // as well would leave the toggle looking broken.
  it("still applies when storage refuses the write", () => {
    stubStorage({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(setPreference("light")).toBe("light");
    expect(theme()).toBe("light");
  });
});

describe("nextPreference", () => {
  it("cycles system to light to dark and back", () => {
    expect(nextPreference("system")).toBe("light");
    expect(nextPreference("light")).toBe("dark");
    expect(nextPreference("dark")).toBe("system");
  });
});

describe("startTheme", () => {
  it("applies the stored preference on start", () => {
    store.set(STORAGE_KEY, "light");
    media.matches = true;
    const stop = startTheme();
    expect(theme()).toBe("light");
    stop();
  });

  it("re-applies when the system flips and the preference is system", () => {
    const stop = startTheme();
    expect(theme()).toBe("light");

    media.emit(true);
    expect(theme()).toBe("dark");

    media.emit(false);
    expect(theme()).toBe("light");
    stop();
  });

  // The listener stays attached whatever the preference is, so it has to check
  // storage on every event rather than trusting what it saw at startup.
  it("leaves a pinned theme alone when the system flips", () => {
    store.set(STORAGE_KEY, "light");
    const stop = startTheme();

    media.emit(true);
    expect(theme()).toBe("light");
    stop();
  });

  it("picks up a preference changed after it started", () => {
    const stop = startTheme();
    setPreference("dark");

    media.emit(false);
    expect(theme()).toBe("dark");
    stop();
  });

  it("removes its listener when unsubscribed", () => {
    const stop = startTheme();
    expect(media.handlers.size).toBe(1);

    stop();
    expect(media.handlers.size).toBe(0);

    media.emit(true);
    expect(theme()).toBe("light");
  });

  it("degrades to a no-op unsubscribe when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", () => {
      throw new Error("not implemented");
    });
    const stop = startTheme();
    // Nothing to follow, but the dark default still has to be stamped.
    expect(theme()).toBe("dark");
    expect(() => stop()).not.toThrow();
  });
});
