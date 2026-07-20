/**
 * Everything the phone shows that is not the buzzer: the header, the two moments
 * a player has to type something, and the screens where they can only watch.
 */

import { audio } from "../audio/cues.js";
import { h, isNew } from "../client/dom.js";
import { bindCountdown, whole } from "../client/countdown.js";
import { renderBoardGrid } from "../client/grid.js";
import { flash } from "./flash.js";
import { haptic } from "./haptics.js";
import { money, place, playerTint } from "../client/format.js";
import type { RenderContext } from "../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  PICK_WARNING_MS,
  PICK_WINDOW_MS,
  wagerWindowMs,
  writingWindowMs,
} from "../shared/rules.js";
import type { ClientView } from "../shared/views.js";

/** Enter submits, on every input on this screen - a phone keyboard has no Tab. */
function submitOnEnter(input: HTMLInputElement, submit: () => void): void {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });
}

/**
 * What this phone has typed but not yet sent, kept outside the DOM.
 *
 * The surface rebuilds whenever anything in the view changes, and everyone
 * else's `hasWagered`/`hasResponded` is in the view - so somebody else locking
 * in tore this phone's `<input>` out from under its owner and built a new one.
 * A wager snapped back to the maximum and a half-typed answer vanished, which
 * from the player's side is exactly "Lock it in doesn't work": they pressed it
 * and it sent the wrong thing, or nothing.
 *
 * The same class of bug as a ticking clock causing a re-render, and it needs
 * the same kind of answer - except a text field cannot be written into a text
 * node, so the draft is held here and restored on the way back in, caret and
 * all. Cleared when the round that owns it ends.
 */
const drafts = new Map<string, string>();
/** Which draft owned the keyboard when the last rebuild took it away. */
let focusedKey: string | null = null;

export function clearDrafts(): void {
  drafts.clear();
  focusedKey = null;
}

/**
 * Wire an input to its draft: restore what was typed, remember every keystroke,
 * and put the caret back where the player left it.
 */
function keepDraft(input: HTMLInputElement, key: string, fallback = ""): void {
  const saved = drafts.get(key);
  input.value = saved ?? fallback;
  input.addEventListener("input", () => drafts.set(key, input.value));

  /*
   * Focus is part of the draft.
   *
   * Losing it mid-word closes the keyboard on a phone, which is worse than
   * losing the text: the player has to tap back in and find their place. But it
   * must only come back for somebody who was actually typing - a phone that has
   * not been touched must never be handed a keyboard it did not ask for.
   *
   * Removal from the DOM fires `blur` just as a real dismissal does, so the two
   * are told apart by whether the element is still in the document: a blur from
   * a still-connected input is the player putting the keyboard away, and a blur
   * from a disconnected one is the rebuild that this whole mechanism exists to
   * survive.
   */
  input.addEventListener("focus", () => {
    focusedKey = key;
  });
  input.addEventListener("blur", () => {
    if (input.isConnected && focusedKey === key) focusedKey = null;
  });

  if (focusedKey !== key) return;
  queueMicrotask(() => {
    if (!input.isConnected) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // `number` inputs refuse selection ranges in some browsers. Harmless.
    }
  });
}

/**
 * The clock a panel shows: seconds over a draining meter.
 *
 * Three panels wanted this - the wager, the written response, and the waiting
 * screen - and each built it separately. Two rounded with `Math.ceil` and one
 * with `toFixed(1)`, three lines apart, for the same visual element.
 */
function panelClock(
  context: RenderContext,
  deadline: number | null,
  windowMs: number,
  /*
   * Buzz the hand as it runs out.
   *
   * Only where the clock actually costs this player something - owing a wager,
   * owing a written answer. The same panel is used for the waiting screen of
   * somebody who is out of the round, and buzzing them about a deadline that
   * cannot touch them is exactly the noise that makes a real cue unreadable.
   */
  warn = false,
): { seconds: HTMLElement; meter: HTMLElement } {
  const seconds = h("div", { class: "panel__clock", text: "" });
  const meter = h("div", { class: "panel__meter" });
  bindCountdown(
    context,
    { value: seconds, fill: meter, urgentClass: "panel__clock--urgent" },
    {
      deadline,
      windowMs,
      expired: "Time",
      format: whole,
      urgentAt: 6,
      ...(warn ? { onUrgent: () => haptic("warning") } : {}),
    },
  );
  return { seconds, meter };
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
            class: [
              "buzz-head__rank",
              me.rank === 1 && "buzz-head__rank--lead",
            ],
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
    min: String(min),
    max: String(max),
  });
  // The maximum is the starting figure, not the answer. Held as a draft so
  // another player's wager landing cannot snap it back to the top - which is
  // what used to happen, and it bet the maximum for anybody who did not notice.
  keepDraft(input, "wager", String(max));

  const submit = () => {
    /*
     * An empty box is not a wager of nothing.
     *
     * `type="number"` reports `""` for anything it cannot parse, and
     * `Number("") === 0` - which is finite, so the guard that used to be here
     * never fired. Clearing the box and pressing the button therefore bet the
     * *minimum*: five dollars on a Daily Double, nothing at all in Final. It
     * was unrecoverable, because the panel flips to "Wager is in" and there is
     * no way back to it.
     *
     * Which made the two identical-looking "I have not decided" gestures give
     * opposite extremes: leave it alone and you bet the maximum it was
     * pre-filled with, clear it and you bet the least you could.
     */
    if (input.value.trim() === "") return;
    const amount = Number(input.value);
    if (!Number.isFinite(amount)) return;
    drafts.delete("wager");
    context.send({ type: "submitWager", amount });
  };
  submitOnEnter(input, submit);

  /*
   * The wager clock, in the hand of the person it is waiting on.
   *
   * This was the one thing in the game a player could be subject to with
   * nothing on screen counting: the round could not begin until every wager was
   * in, so the room simply waited. Run it out and the minimum is bet for you,
   * which is worth knowing before it happens rather than after.
   */
  const { seconds, meter } = panelClock(
    context,
    view.wagerDueAt,
    wagerWindowMs(view.phase),
    true,
  );

  return h(
    "div",
    { class: "panel" },
    h("div", { class: "panel__title", text: label }),
    h("div", { class: "panel__hint", text: `${money(min)} to ${money(max)}` }),
    view.wagerDueAt !== null ? seconds : null,
    view.wagerDueAt !== null ? meter : null,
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

  // Survives a rebuild, which happens every time anybody else locks in - and
  // used to wipe whatever this player was halfway through typing.
  keepDraft(input, "written");

  const submit = () => {
    if (!input.value.trim()) return;
    drafts.delete("written");
    context.send({ type: "submitWrittenResponse", response: input.value });
  };
  submitOnEnter(input, submit);

  // The same clock the board is counting, in the hand that has to type the
  // answer - a player looking down at a phone should not have to look back up
  // to find out how long is left.
  const { seconds, meter } = panelClock(
    context,
    view.finalDueAt,
    writingWindowMs(view.phase),
    true,
  );

  /*
   * The host is still reading it out, so there is nothing to do but listen.
   *
   * The input is withheld rather than disabled: the last response in starts the
   * reveal, so a phone that could send one early would cut the host off in the
   * middle of the question. Withholding it also says what is happening, where a
   * greyed-out box would only say that something is wrong.
   */
  const reading = view.finalDueAt === null;

  return h(
    "div",
    { class: "panel" },
    h("div", {
      class: "panel__title",
      text:
        view.written?.kind === "dailyDouble"
          ? "Daily Double"
          : "Final Jeopardy!",
    }),
    view.written?.text
      ? h("div", { class: "panel__clue", text: view.written.text })
      : null,
    reading ? null : seconds,
    reading ? null : meter,
    reading ? null : input,
    reading
      ? h("div", {
          class: "panel__hint",
          text: "Listen - the clock is not running yet",
        })
      : h("button", { class: "big-btn", text: "Lock it in", onclick: submit }),
    reading
      ? null
      : h("div", { class: "panel__hint", text: "Phrase it as a question" }),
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

  /*
   * The board has just become theirs.
   *
   * Keyed on the pick deadline rather than on holding the board, because a
   * player can hold it twice in a row - win a clue, pick, win again - and each
   * of those is a fresh turn that starts a fresh clock. Keying on `hasControl`
   * would buzz once and then stay silent for the rest of their run.
   *
   * This is the phone's whole job at this moment: everyone else's screen says
   * who is choosing, but only this one can reach a player who is looking at the
   * television and does not yet know the room is waiting on them.
   */
  if (isNew("my-pick", String(view.pickDueAt))) {
    haptic("yourBoard");
    // And on the glass, because the buzz reaches nobody on an iPhone. This was
    // the one cue in the app that existed in the hand alone.
    flash("turn");
  }

  /*
   * The same builder the cockpit's picker uses. The phone asks for no
   * decoration at all, which is the point: it never learns which square is a
   * Daily Double - the tile view withholds it from everything but the host, and
   * a player who knew could bet their whole score on it.
   */
  const grid = renderBoardGrid({
    block: "pick",
    containerClass: "pick__grid",
    categories: board.categories,
    onPick: (tile) => context.send({ type: "pickClue", clueId: tile.id }),
    decorate: (tile) => ({
      classes: [tile.played && "pick__cell--played"],
    }),
  });

  // The clock, in the hand that has to beat it. Run it out and the board rolls
  // on to somebody else, so it says so rather than just running to zero.
  const clock = h("div", { class: "pick__clock", text: "" });
  const meter = h("div", { class: "pick__meter" });
  bindCountdown(
    context,
    {
      value: clock,
      fill: meter,
      urgentClass: "pick__clock--urgent",
    },
    {
      deadline: view.pickDueAt,
      windowMs: PICK_WINDOW_MS,
      expired: "Passing it on",
      urgentAt: PICK_WARNING_MS / 1000,
      alsoUrgent: [[meter, "pick__meter--urgent"]],
      // One buzz in the hand as the warning opens - the phone is the only one
      // of the three screens that can reach somebody who is looking away.
      onUrgent: () => haptic("warning"),
    },
  );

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

  const { seconds, meter } = panelClock(context, deadline, window);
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

export function renderStatus(view: ClientView, online: boolean): HTMLElement {
  return h("div", {
    class: `status${online ? "" : " status--offline"}`,
    text: online ? `Room ${view.roomCode}` : "Reconnecting…",
  });
}
