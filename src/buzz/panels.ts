/**
 * Everything the phone shows that is not the buzzer: the header, the two moments
 * a player has to type something, and the screens where they can only watch.
 */

import { audio } from "../audio/cues.js";
import { h } from "../client/dom.js";
import { money, playerTint } from "../client/format.js";
import type { RenderContext } from "../client/surface.js";
import { vibrate } from "../client/clock.js";
import {
  ANSWER_WINDOW_MS,
  PICK_WARNING_MS,
  PICK_WINDOW_MS,
  writingWindowMs,
} from "../shared/rules.js";
import type { ClientView } from "../shared/views.js";

/** Enter submits, on every input on this screen - a phone keyboard has no Tab. */
function submitOnEnter(input: HTMLInputElement, submit: () => void): void {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });
}

/** The ordinal a place is shown as. */
function place(rank: number): string {
  if (rank === 1) return "1st";
  if (rank === 2) return "2nd";
  if (rank === 3) return "3rd";
  return `${rank}th`;
}

export function renderHeader(view: ClientView): HTMLElement {
  const me = view.me!;
  // A place is meaningless in a room of one, and before anybody has scored.
  const ranked = me.fieldSize > 1 && view.phase !== "lobby";

  return h(
    "div",
    { class: "buzz-head", style: playerTint(me.colorIndex) },
    h(
      "div",
      { class: "buzz-head__who" },
      h("div", { class: "buzz-head__name", text: me.name }),
      ranked
        ? h("div", {
            class: ["buzz-head__rank", me.rank === 1 && "buzz-head__rank--lead"],
            text: `${place(me.rank)} of ${me.fieldSize}`,
          })
        : null,
    ),
    h("div", {
      class: ["buzz-head__score", me.score < 0 && "buzz-head__score--negative"],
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
    context.send({ type: "submitWrittenResponse", response: input.value });
  };
  submitOnEnter(input, submit);

  // The same clock the board is counting, in the hand that has to type the
  // answer - a player looking down at a phone should not have to look back up
  // to find out how long is left.
  const seconds = h("div", { class: "panel__clock", text: "" });
  const meter = h("div", { class: "panel__meter" });
  context.countdown(
    view.finalDueAt,
    writingWindowMs(view.phase),
    (left, progress) => {
      seconds.textContent = left > 0 ? `${Math.ceil(left)}s` : "Time";
      seconds.classList.toggle("panel__clock--urgent", left > 0 && left < 6);
      meter.style.setProperty("--fill", String(progress));
    },
  );

  return h(
    "div",
    { class: "panel" },
    h("div", {
      class: "panel__title",
      text:
        view.written?.kind === "dailyDouble" ? "Daily Double" : "Final Jeopardy!",
    }),
    view.written?.text
      ? h("div", { class: "panel__clue", text: view.written.text })
      : null,
    seconds,
    meter,
    input,
    h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    h("div", { class: "panel__hint", text: "Phrase it as a question" }),
  );
}

/**
 * The board, in the hand of whoever has it.
 *
 * The pick moved off the host's screen and onto the phone of the player whose
 * turn it is, so this is the same grid the cockpit draws - one flat grid rather
 * than a row of independent columns, so the value rows line up however many
 * lines a category name wraps to.
 *
 * Six columns on a phone held upright is tight and there is no way around that:
 * it is the board, and abbreviating the categories would make it unreadable in
 * a different way. So the names shrink and wrap, the values stay at a size a
 * thumb can hit, and the whole thing is sized to fit without scrolling - this
 * screen is used with a television in front of it, and hunting for a row you
 * scrolled past is worse than a small label.
 */
export function renderPicker(
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const board = view.board!;
  const rows = board.categories[0]?.tiles.length ?? 5;
  const grid = h("div", {
    class: "pick__grid",
    style: {
      gridTemplateColumns: `repeat(${board.categories.length}, minmax(0, 1fr))`,
    },
  });

  for (const category of board.categories) {
    grid.append(h("div", { class: "pick__head", text: category.name }));
  }

  for (let row = 0; row < rows; row += 1) {
    for (const category of board.categories) {
      const tile = category.tiles[row];
      if (!tile) continue;
      grid.append(
        h("button", {
          class: ["pick__cell", tile.played && "pick__cell--played"],
          type: "button",
          text: tile.played ? "" : money(tile.value),
          disabled: tile.played,
          // The phone never learns which square is a Daily Double - the tile
          // view withholds it from everything but the host, and a player who
          // knew could bet their whole score on it.
          onclick: () => {
            if (tile.played) return;
            context.send({ type: "pickClue", clueId: tile.id });
          },
        }),
      );
    }
  }

  // The clock, in the hand that has to beat it. Run it out and the board rolls
  // on to somebody else, so it says so rather than just running to zero.
  const clock = h("div", { class: "pick__clock", text: "" });
  const meter = h("div", { class: "pick__meter" });
  // One buzz in the hand as the warning window opens - the phone is the only
  // one of the three screens that can reach somebody who is looking away.
  let warned = false;
  context.countdown(view.pickDueAt, PICK_WINDOW_MS, (left, progress) => {
    clock.textContent = left > 0 ? `${left.toFixed(1)}s` : "Passing it on";
    const urgent = left > 0 && left * 1000 < PICK_WARNING_MS;
    clock.classList.toggle("pick__clock--urgent", urgent);
    meter.classList.toggle("pick__meter--urgent", urgent);
    if (urgent && !warned) {
      warned = true;
      vibrate([40, 60, 40]);
    }
    meter.style.setProperty("--fill", String(progress));
  });

  return h(
    "div",
    { class: "pick" },
    h(
      "div",
      { class: "pick__head-row" },
      h("div", { class: "pick__title", text: "Your pick" }),
      view.pickDueAt !== null ? clock : null,
    ),
    view.pickDueAt !== null ? meter : null,
    grid,
  );
}

/**
 * Nothing to do, and how long for.
 *
 * A player out of a written round used to get a bare sentence and no clock, so
 * "watch the board" had no end in sight. Whatever the room is counting is
 * counted here too - it is the same thirty seconds, and knowing that is the
 * difference between waiting and wondering whether the phone has frozen.
 */
export function renderWaiting(
  message: string,
  view?: ClientView,
  context?: RenderContext,
): HTMLElement {
  const panel = h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: message }),
    h("div", { class: "panel__hint", text: "Watch the board" }),
  );

  if (!view || !context) return panel;

  const deadline = view.finalDueAt ?? view.answerDueAt ?? view.pickDueAt;
  if (deadline === null) return panel;

  const window =
    view.finalDueAt !== null
      ? writingWindowMs(view.phase)
      : view.answerDueAt !== null
        ? ANSWER_WINDOW_MS
        : PICK_WINDOW_MS;

  const seconds = h("div", { class: "panel__clock", text: "" });
  const meter = h("div", { class: "panel__meter" });
  context.countdown(deadline, window, (left, progress) => {
    seconds.textContent = left > 0 ? `${left.toFixed(1)}s` : "Time";
    seconds.classList.toggle("panel__clock--urgent", left > 0 && left < 6);
    meter.style.setProperty("--fill", String(progress));
  });
  panel.append(seconds, meter);
  return panel;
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
