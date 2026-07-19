/**
 * Light and dark.
 *
 * The "system" preference is resolved here, in JS, and stamped onto <html> as
 * `data-theme`. That is deliberate: it keeps `tokens.css` to two flat blocks
 * instead of a light palette duplicated between an attribute selector and a
 * `prefers-color-scheme` media query, which is the usual way these drift apart.
 * With JS unavailable the dark defaults on `:root` still apply.
 */

export type ThemePreference = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const STORAGE_KEY = "openjeopardy:theme";
const PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

function isPreference(value: unknown): value is ThemePreference {
  return PREFERENCES.includes(value as ThemePreference);
}

export function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : "system";
  } catch {
    // Private browsing. The theme just won't survive a refresh.
    return "system";
  }
}

function prefersDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return true;
  }
}

/** What "system" currently means. */
export function resolve(preference: ThemePreference): Theme {
  if (preference !== "system") return preference;
  return prefersDark() ? "dark" : "light";
}

function stamp(theme: Theme): void {
  document.documentElement.dataset["theme"] = theme;
}

/** Apply a preference without storing it - used by the board, which pins dark. */
export function applyTheme(preference: ThemePreference): Theme {
  const theme = resolve(preference);
  stamp(theme);
  return theme;
}

export function setPreference(preference: ThemePreference): Theme {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    /* not fatal - the theme is still applied for this session */
  }
  return applyTheme(preference);
}

/** system → light → dark → system. */
export function nextPreference(current: ThemePreference): ThemePreference {
  const index = PREFERENCES.indexOf(current);
  return PREFERENCES[(index + 1) % PREFERENCES.length] ?? "system";
}

export const THEME_LABEL: Record<ThemePreference, string> = {
  system: "Auto",
  light: "Light",
  dark: "Dark",
};

/**
 * Apply the stored preference and keep following the system if that is what it
 * says. Returns an unsubscribe function.
 */
export function startTheme(): () => void {
  applyTheme(readPreference());

  let media: MediaQueryList;
  try {
    media = window.matchMedia("(prefers-color-scheme: dark)");
  } catch {
    return () => {};
  }

  const onChange = () => {
    if (readPreference() === "system") applyTheme("system");
  };

  media.addEventListener?.("change", onChange);
  return () => media.removeEventListener?.("change", onChange);
}
