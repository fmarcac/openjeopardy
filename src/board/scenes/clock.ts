/**
 * One clock, in the same corner, for every deadline in the game.
 *
 * The board grew a clock per scene: the count-in has its 3-2-1, the buzz window
 * a bar on the clue, the writing round a ring, the pick a card of its own. Each
 * is right where it is and none of them is going anywhere - but between them
 * there were phases with no clock at all, and even where there was one the room
 * had to learn a different place to look for it in every scene.
 *
 * So this sits over the top of all of them, always in the same corner, showing
 * whatever the room is counting right now. It is the answer to "how long have
 * we got?" from across a room, asked at any point in a night, and it is the
 * same three centimetres of screen every time.
 *
 * It writes into text nodes and custom properties through `context.countdown`,
 * so a ticking clock never rebuilds a thing - see the invariant in the README.
 */

import { h } from "../../client/dom.js";
import type { RenderContext } from "../../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  PICK_WARNING_MS,
  PICK_WINDOW_MS,
  wagerWindowMs,
  writingWindowMs,
} from "../../shared/protocol.js";
import type { ClientView } from "../../shared/views.js";

interface Clock {
  /** What this deadline is, in as few words as the room can read at a glance. */
  readonly label: string;
  readonly deadline: number;
  /** The full window, so the bar drains against what this phase actually got. */
  readonly windowMs: number;
  /** Seconds left at which the room should start worrying. */
  readonly urgentAt: number;
}

/**
 * Which clock the room is on, in precedence order.
 *
 * At most one is ever live in the state, but the order is written out anyway:
 * it is the only place the whole set is listed, so a deadline added without a
 * line here is one this component will silently never show.
 */
function currentClock(view: ClientView): Clock | null {
  // The count-in. Its own 3-2-1 fills the screen, so this is a quiet echo.
  if (view.buzzOpensAt !== null)
    return {
      label: "Buzzers open in",
      deadline: view.buzzOpensAt,
      windowMs: BUZZ_ARM_MS,
      urgentAt: 0,
    };

  if (view.buzzClosesAt !== null)
    return {
      label:
        view.phase === "dailyDoubleBuzz" ? "To buy in" : "To ring in",
      deadline: view.buzzClosesAt,
      windowMs: BUZZ_WINDOW_MS,
      urgentAt: 3,
    };

  if (view.answerDueAt !== null)
    return {
      label: "To answer",
      deadline: view.answerDueAt,
      windowMs: ANSWER_WINDOW_MS,
      urgentAt: 5,
    };

  // The wager. This was the one phase in the game with no clock at all, and a
  // written round cannot begin until every wager is in - so a room could sit
  // waiting on one distracted player with nothing on screen to say so.
  if (view.wagerDueAt !== null)
    return {
      label: "To wager",
      deadline: view.wagerDueAt,
      windowMs: wagerWindowMs(view.phase),
      urgentAt: 5,
    };

  if (view.finalDueAt !== null)
    return {
      label: "To write",
      deadline: view.finalDueAt,
      windowMs: writingWindowMs(view.phase),
      urgentAt: 5,
    };

  if (view.pickDueAt !== null)
    return {
      label: "To choose",
      deadline: view.pickDueAt,
      windowMs: PICK_WINDOW_MS,
      urgentAt: PICK_WARNING_MS / 1000,
    };

  return null;
}

export function renderCornerClock(
  view: ClientView,
  context: RenderContext,
): HTMLElement | null {
  const clock = currentClock(view);
  if (!clock) return null;

  const value = h("div", { class: "corner-clock__value", text: "" });
  const fill = h("div", { class: "countdown__fill" });
  const card = h(
    "div",
    { class: "corner-clock" },
    h("div", { class: "corner-clock__label", text: clock.label }),
    value,
    h("div", { class: "countdown__bar corner-clock__bar" }, fill),
  );

  context.countdown(clock.deadline, clock.windowMs, (left, progress) => {
    // Whole seconds. A tenth of a second is a number nobody reads from a sofa,
    // and this one is meant to be taken in rather than studied - the scene's
    // own clock, where it has one, is the precise instrument.
    value.textContent = left > 0 ? String(Math.ceil(left)) : "0";
    card.classList.toggle(
      "corner-clock--urgent",
      left > 0 && left <= clock.urgentAt,
    );
    fill.style.setProperty("--fill", String(progress));
  });

  return card;
}
