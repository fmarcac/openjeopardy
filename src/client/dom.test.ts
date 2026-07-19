/**
 * @vitest-environment happy-dom
 *
 * The element builder. Small, but every surface renders through it, so a defect
 * here is a defect everywhere at once - which is exactly what the custom
 * property case below turned out to be.
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  arrivals,
  forgetArrivals,
  isNew, classes, h, present } from "./dom.js";
import { playerTint } from "./format.js";

describe("h", () => {
  it("sets text, classes and attributes", () => {
    const element = h("div", { class: "a b", text: "hello", title: "t" });
    expect(element.className).toBe("a b");
    expect(element.textContent).toBe("hello");
    expect(element.getAttribute("title")).toBe("t");
  });

  it("accepts a class list and drops the falsy entries", () => {
    const element = h("div", { class: ["tile", false, null, "tile--played"] });
    expect(element.className).toBe("tile tile--played");
  });

  it("skips absent attributes rather than rendering them as strings", () => {
    const element = h("div", { title: undefined, hidden: false });
    expect(element.hasAttribute("title")).toBe(false);
    expect(element.hasAttribute("hidden")).toBe(false);
  });

  it("toggles disabled rather than setting it to a string", () => {
    expect(h("button", { disabled: true }).hasAttribute("disabled")).toBe(true);
    expect(h("button", { disabled: false }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("appends element and text children, skipping the absent ones", () => {
    const element = h("div", {}, "a", null, h("span", { text: "b" }), false, 3);
    expect(element.textContent).toBe("ab3");
    expect(element.querySelectorAll("span")).toHaveLength(1);
  });

  /**
   * The regression this file was written for.
   *
   * `CSSStyleDeclaration` only exposes named setters for *known* CSS
   * properties, so `Object.assign(el.style, {"--player-color": ...})` lands as
   * a plain JS expando and never reaches the element. Every player colour in
   * the app was being dropped that way, and because each rule carries a
   * fallback (`var(--player-color, var(--gold))`) it failed silently: all six
   * podiums rendered gold instead of their assigned colour.
   */
  it("writes custom properties so they actually reach the element", () => {
    const element = h("div", { style: { "--player-color": "#6fd3ff" } });
    expect(element.style.getPropertyValue("--player-color")).toBe("#6fd3ff");
    expect(element.getAttribute("style")).toContain("--player-color");
  });

  it("writes ordinary style properties too", () => {
    const element = h("div", {
      style: { "--fill": "0.5", gridTemplateColumns: "repeat(6, 1fr)" },
    });
    expect(element.style.getPropertyValue("--fill")).toBe("0.5");
    expect(element.style.gridTemplateColumns).toBe("repeat(6, 1fr)");
  });

  it("carries a player's colour through the shared tint helper", () => {
    const element = h("div", { style: playerTint(1) });
    expect(element.style.getPropertyValue("--player-color")).toBe(
      "var(--player-1)",
    );
  });

  it("binds listeners passed as on* handlers", () => {
    let clicked = 0;
    const button = h("button", { onclick: () => (clicked += 1) });
    button.dispatchEvent(new window.Event("click"));
    expect(clicked).toBe(1);
  });
});

describe("classes", () => {
  it("joins the truthy parts only", () => {
    expect(classes("a", false, undefined, "b", null, "")).toBe("a b");
  });
});

describe("present", () => {
  it("keeps only real nodes", () => {
    const node = h("span");
    expect(present(node, null, undefined, false)).toEqual([node]);
  });
});

/**
 * Entrance animations, and the bug they keep causing.
 *
 * A surface rebuilds its DOM whenever the room changes, so a CSS animation on a
 * freshly-created element runs again from the beginning. That has now shipped
 * as three separate bugs - a clue overlay re-zooming on every buzz, a Daily
 * Double splash flying in on every buy-in, three Final responses writing
 * themselves at once - so the rule is that an entrance is opt-in, and this is
 * what decides who opts in.
 */
describe("arrivals", () => {
  beforeEach(() => forgetArrivals());

  it("treats everything as new the first time a scope is seen", () => {
    expect([...arrivals("s", ["a", "b"])]).toEqual(["a", "b"]);
  });

  it("says nothing is new when nothing changed", () => {
    arrivals("s", ["a", "b"]);
    expect([...arrivals("s", ["a", "b"])]).toEqual([]);
  });

  /** A collection filling up: only the name that just landed animates. */
  it("reports only what just arrived", () => {
    arrivals("s", ["a"]);
    expect([...arrivals("s", ["a", "b"])]).toEqual(["b"]);
    expect([...arrivals("s", ["a", "b", "c"])]).toEqual(["c"]);
  });

  it("keeps scopes apart", () => {
    arrivals("one", ["a"]);
    expect([...arrivals("two", ["a"])]).toEqual(["a"]);
  });

  /** Emptying is what lets a collection animate from scratch the next time. */
  it("forgets a scope once it empties", () => {
    arrivals("s", ["a"]);
    arrivals("s", []);
    expect([...arrivals("s", ["a"])]).toEqual(["a"]);
  });

  it("reports a single thing as new exactly when it is replaced", () => {
    expect(isNew("clue", "c1")).toBe(true);
    expect(isNew("clue", "c1")).toBe(false);
    expect(isNew("clue", "c2")).toBe(true);
    expect(isNew("clue", "c2")).toBe(false);
  });

  it("has nothing to say about nothing", () => {
    expect(isNew("clue", null)).toBe(false);
  });
});
