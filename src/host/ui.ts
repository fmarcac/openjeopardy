/**
 * The cockpit's small parts.
 *
 * Nothing here knows about the game - it is the handful of shapes every pane
 * repeats, pulled out so a pane reads as what it does rather than as a wall of
 * `h("div", { class: "eyebrow" ... })`.
 */

import { h, present } from "../client/dom.js";
import type { HostAction } from "../shared/protocol.js";
import type { RenderContext } from "../client/surface.js";
import type { ClientView } from "../shared/views.js";

/** What every pane is handed: the room, the clock, and a way to act on it. */
/** Where a controller's D-pad is pointing on the board, if one is in use. */
export interface BoardSelection {
  readonly column: number;
  readonly row: number;
}

export interface Cockpit {
  readonly view: ClientView;
  readonly context: RenderContext;
  /** Dispatch a host intent. Clears any error notice on the way. */
  act(action: HostAction): void;
  /** Null until a controller moves it - a mouse host never sees a highlight. */
  readonly selection: BoardSelection | null;
}

/** A section label. */
export function eyebrow(text: string): HTMLElement {
  return h("div", { class: "eyebrow", text });
}

/** Small print under a control. */
export function hint(text: string): HTMLElement {
  return h("div", { class: "hint", text });
}

/** A row of buttons, pinned to the bottom of the pane. */
export function actions(...children: (Node | null | false)[]): HTMLElement {
  return h("div", { class: "actions" }, ...present(...children));
}

export interface ButtonSpec {
  text: string;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
}

export function button({
  text,
  onClick,
  primary,
  disabled,
}: ButtonSpec): HTMLButtonElement {
  return h("button", {
    class: ["btn", primary && "btn--primary"],
    text,
    disabled: Boolean(disabled),
    onclick: onClick,
  });
}

/** An input plus its submit button, submitting on Enter as well as on click. */
export function field(
  inputs: HTMLInputElement[],
  label: string,
  submit: () => void,
  primary = false,
): HTMLElement {
  for (const input of inputs) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") submit();
    });
  }
  return h(
    "div",
    { class: "field" },
    ...inputs,
    button({ text: label, onClick: submit, primary }),
  );
}

export function input(attributes: Record<string, unknown>): HTMLInputElement {
  return h("input", { class: "input", ...attributes });
}

/** The read-aloud answer. The single most important thing on this screen. */
export function answerBox(
  label: string,
  text: string,
  footnote?: string,
): HTMLElement {
  return h(
    "div",
    { class: "answer-box" },
    h("div", { class: "answer-box__label", text: label }),
    h("div", { class: "answer-box__text", text }),
    footnote ? hint(footnote) : null,
  );
}

/** The category / value strip above a clue. */
export function stageHead(category: string, value: string): HTMLElement {
  return h(
    "div",
    { class: "stage-head" },
    h("div", { class: "stage-head__category", text: category }),
    h("div", { class: "stage-head__value", text: value }),
  );
}

/** The pair of rulings. Deliberately the largest, furthest-apart controls here. */
export function judgeButtons(
  onRule: (correct: boolean) => void,
  disabled = false,
): HTMLElement {
  const ruling = (correct: boolean) =>
    h("button", {
      class: [
        "btn",
        "judge__btn",
        correct ? "judge__btn--correct" : "judge__btn--wrong",
      ],
      text: correct ? "✓ Correct" : "✗ Wrong",
      disabled,
      onclick: () => onRule(correct),
    });

  return h("div", { class: "judge" }, ruling(true), ruling(false));
}

/**
 * In auto mode this button is optional: the room will do it on its own in a
 * few seconds. It stays on screen as an override for a host who wants to
 * hurry, but it is demoted so nothing on the stage reads as "you must act" -
 * which is the entire point of handing the pacing over.
 */
export function carryOn(view: ClientView): boolean {
  return view.autoMode !== true;
}
