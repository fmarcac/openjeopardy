/**
 * Everything the phone shows that is not the buzzer: the header, the two moments
 * a player has to type something, and the screens where they can only watch.
 */

import { audio } from "../audio/cues.js";
import { h } from "../client/dom.js";
import { money, playerTint } from "../client/format.js";
import type { RenderContext } from "../client/surface.js";
import type { ClientView } from "../shared/views.js";

/** Enter submits, on every input on this screen - a phone keyboard has no Tab. */
function submitOnEnter(input: HTMLInputElement, submit: () => void): void {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });
}

export function renderHeader(view: ClientView): HTMLElement {
  const me = view.me!;
  return h(
    "div",
    { class: "buzz-head", style: playerTint(me.colorIndex) },
    h("div", { class: "buzz-head__name", text: me.name }),
    h("div", {
      class: `buzz-head__score${me.score < 0 ? " buzz-head__score--negative" : ""}`,
      text: money(me.score),
    }),
  );
}

export function renderWager(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const { min, max, label } = view.me!.wagerPrompt!;

  const input = h("input", {
    class: "big-input",
    type: "number",
    inputmode: "numeric",
    value: String(max),
    min: String(min),
    max: String(max),
  });

  const submit = () => {
    const amount = Number(input.value);
    if (!Number.isFinite(amount)) return;
    context.send({ type: "submitWager", amount });
  };
  submitOnEnter(input, submit);

  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: label }),
    h("div", { class: "panel__hint", text: `${money(min)} to ${money(max)}` }),
    input,
    h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    h("div", {
      class: "panel__hint",
      text: "Nobody else sees this until the reveal",
    }),
  );
}

export function renderFinalResponse(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const input = h("input", {
    class: "hand-input",
    type: "text",
    placeholder: "What is…",
    maxlength: "120",
    autocomplete: "off",
    autocapitalize: "off",
  });

  const submit = () => {
    if (!input.value.trim()) return;
    context.send({ type: "submitFinalResponse", response: input.value });
  };
  submitOnEnter(input, submit);

  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: "Final Jeopardy!" }),
    view.final?.text
      ? h("div", { class: "panel__clue", text: view.final.text })
      : null,
    input,
    h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    h("div", { class: "panel__hint", text: "Phrase it as a question" }),
  );
}

export function renderWaiting(message: string): HTMLElement {
  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: message }),
    h("div", { class: "panel__hint", text: "Watch the board" }),
  );
}

export function renderJoin(
  view: ClientView | null,
  context: RenderContext,
): HTMLElement {
  const input = h("input", {
    class: "big-input big-input--name",
    type: "text",
    placeholder: "Name",
    maxlength: "16",
    autocomplete: "off",
  });

  const join = () => {
    const name = input.value.trim();
    if (!name) return;
    // Joining is a gesture, and a gesture is what unlocks audio on a phone.
    audio.unlock();
    context.send({ type: "setName", name });
  };
  submitOnEnter(input, join);

  return h(
    "div",
    { class: "join" },
    h("div", { class: "join__wordmark", text: "Jeopardy!" }),
    h("div", { class: "panel__hint", text: `Room ${view?.roomCode ?? ""}` }),
    input,
    h("button", { class: "big-btn", text: "Join the game", onclick: join }),
    h("div", {
      class: "panel__hint",
      text: "Keep this open and hold onto your phone",
    }),
  );
}

export function renderStatus(
  view: ClientView,
  online: boolean,
): HTMLElement {
  return h("div", {
    class: `status${online ? "" : " status--offline"}`,
    text: online ? `Room ${view.roomCode}` : "Reconnecting…",
  });
}
