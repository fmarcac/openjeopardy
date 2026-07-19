/**
 * The design tokens, checked for the one mistake a stylesheet makes silently.
 *
 * A custom property declared twice in the same block does not warn, does not
 * fail a build, and does not look wrong in a diff - the later one simply wins.
 * That is fine when it is a deliberate theme override in a different selector,
 * and invisible when it is an accident inside one.
 *
 * It cost the podiums. A colour and a font size were both called
 * `--board-chip` in `:root`; the font size won, so
 * `linear-gradient(180deg, clamp(1rem, 1.35vw, 1.4rem), #070b45)` became an
 * invalid value, the whole `background` declaration was dropped, and every
 * lectern on the board rendered as text floating on the backdrop. Nothing said
 * so - not the typechecker, not the build, not the tests. The room just looked
 * slightly wrong all night.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const TOKENS = readFileSync(
  fileURLToPath(new URL("./tokens.css", import.meta.url)),
  "utf8",
);

/**
 * Split the file into `{ selector, declarations }`, dropping comments first.
 *
 * Crude on purpose: `tokens.css` is two flat layers of custom properties with
 * no nesting and no at-rules, so a parser would be more machinery than the
 * thing it is checking.
 */
function blocks(css: string): { selector: string; body: string }[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: { selector: string; body: string }[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(withoutComments)) !== null) {
    found.push({ selector: match[1]!.trim(), body: match[2]! });
  }
  return found;
}

function customProperties(body: string): string[] {
  return [...body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!);
}

describe("the design tokens", () => {
  it("declares no name twice within one block", () => {
    const clashes: string[] = [];
    for (const { selector, body } of blocks(TOKENS)) {
      const seen = new Set<string>();
      for (const name of customProperties(body)) {
        if (seen.has(name)) clashes.push(`${selector} declares ${name} twice`);
        seen.add(name);
      }
    }
    expect(clashes).toEqual([]);
  });

  /*
   * The light theme may - and should - redeclare names the dark one defines.
   * That is the whole mechanism, so the check above has to be per-block rather
   * than per-file, and this pins that distinction down.
   */
  it("still lets a theme override names from the base block", () => {
    const found = blocks(TOKENS);
    expect(found.length).toBeGreaterThan(1);
    const base = new Set(customProperties(found[0]!.body));
    const overrides = found
      .slice(1)
      .flatMap(({ body }) => customProperties(body))
      .filter((name) => base.has(name));
    expect(overrides.length).toBeGreaterThan(0);
  });

  /** Nothing may reference a token that no block defines. */
  it("is referenced only by names it defines", () => {
    const defined = new Set(
      blocks(TOKENS).flatMap(({ body }) => customProperties(body)),
    );
    // Written by JS at render time rather than declared here - see `dom.ts`,
    // `format.ts` and the countdown bars.
    const fromScript = new Set([
      "--fill",
      "--player-color",
      "--origin-x",
      "--origin-y",
      "--rows",
      "--row",
      "--col",
      "--dd",
    ]);
    const used = new Set(
      [...TOKENS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!),
    );
    const missing = [...used].filter(
      (name) => !defined.has(name) && !fromScript.has(name),
    );
    expect(missing).toEqual([]);
  });
});
