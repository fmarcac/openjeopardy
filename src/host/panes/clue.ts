/**
 * The live clue: what to read, what the answer is, who is in, and how to rule.
 *
 * The judging buttons must not move. Anything above them that changes size when
 * somebody rings in - the buzz status in particular - reserves its own height,
 * because a control that shifts as the host reaches for it is a misclick.
 */

import { h } from "../../client/dom.js";
import { buzzDelta, money, playerTint } from "../../client/format.js";
import type { RenderContext } from "../../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
} from "../../shared/protocol.js";
import type { ClientView, PlayerView } from "../../shared/views.js";
import { answeringPlayer, canJudge, canOpenBuzzers, stake } from "../selectors.js";
import {
  actions,
  answerBox,
  button,
  eyebrow,
  judgeButtons,
  stageHead,
  type Cockpit,
} from "../ui.js";

type ClockKind = "arming" | "window" | "answer";

const DEADLINE: Record<
  ClockKind,
  { at: (view: ClientView) => number | null; span: number }
> = {
  arming: { at: (view) => view.buzzOpensAt, span: BUZZ_ARM_MS },
  window: { at: (view) => view.buzzClosesAt, span: BUZZ_WINDOW_MS },
  answer: { at: (view) => view.answerDueAt, span: ANSWER_WINDOW_MS },
};

/**
 * A countdown that animates without re-rendering: the ticker writes into the
 * value's text node and the bar's `--fill` custom property directly.
 */
function clock(
  kind: ClockKind,
  view: ClientView,
  context: RenderContext,
): HTMLElement {
  const value = h("div", { class: "clock__value", text: "-" });
  const fill = h("div", { class: "clock__fill" });
  const element = h(
    "div",
    { class: ["clock", kind === "arming" && "clock--arming"] },
    value,
    h("div", { class: "clock__bar" }, fill),
  );

  const { at, span } = DEADLINE[kind];
  context.countdown(at(view), span, (left, progress) => {
    value.textContent = `${left.toFixed(1)}s`;
    fill.style.setProperty("--fill", String(progress));
    element.classList.toggle("clock--urgent", kind !== "arming" && left < 2);
  });

  return element;
}

/** Who is in, how close it was, and whichever clock is currently running. */
function renderBuzzStatus(
  view: ClientView,
  live: PlayerView | null,
  context: RenderContext,
): HTMLElement {
  const status = h("div", { class: "buzz-status" });

  if (live) {
    status.append(
      h("div", {
        class: "buzz-status__name",
        style: playerTint(live.colorIndex),
        text: live.name,
      }),
    );
    const queued = view.players
      .filter((player) => player.buzzDeltaMs !== null && player.id !== live.id)
      .sort((a, b) => (a.buzzDeltaMs ?? 0) - (b.buzzDeltaMs ?? 0));
    if (queued.length > 0) {
      status.append(
        h("div", {
          class: "buzz-status__queue",
          text: queued
            .map((player) => `${player.name} ${buzzDelta(player.buzzDeltaMs ?? 0)}`)
            .join(" · "),
        }),
      );
    }
    status.append(clock("answer", view, context));
  } else if (view.buzzArming) {
    status.append(eyebrow("Buzzers opening"), clock("arming", view, context));
  } else if (view.buzzersOpen) {
    status.append(eyebrow("Buzzers are open"), clock("window", view, context));
  } else if (view.phase === "clue") {
    status.append(eyebrow("Read the clue, then open the buzzers"));
  }

  return status;
}

export function renderClue({ view, context, act }: Cockpit): HTMLElement {
  const clue = view.clue;
  if (!clue) return h("div");

  const live = answeringPlayer(view);
  const isLive = view.phase === "clue";

  return h(
    "div",
    { class: "setup setup--fill" },
    stageHead(
      clue.category,
      clue.dailyDouble
        ? `Daily Double · ${money(stake(view))}`
        : money(clue.value),
    ),
    h("div", { class: "clue-read", text: clue.text }),
    answerBox("Correct response", clue.answer ?? ""),
    renderBuzzStatus(view, live, context),
    judgeButtons(
      (correct) => act({ type: "judge", correct }),
      !canJudge(view),
    ),
    actions(
      isLive &&
        view.buzzArming &&
        button({
          text: "Open now",
          primary: true,
          onClick: () => act({ type: "openBuzzersNow" }),
        }),
      canOpenBuzzers(view) &&
        button({
          text: "Open buzzers",
          primary: true,
          onClick: () => act({ type: "openBuzzers" }),
        }),
      isLive &&
        button({
          text: "Nobody got it",
          onClick: () => act({ type: "revealAnswer" }),
        }),
      view.phase === "clueResolved" &&
        button({
          text: "Back to the board",
          primary: true,
          onClick: () => act({ type: "backToBoard" }),
        }),
    ),
    h("div", {
      class: "hint",
      html: "<kbd>space</kbd> open buzzers / skip the count / next · <kbd>y</kbd> correct · <kbd>n</kbd> wrong · <kbd>r</kbd> reveal",
    }),
  );
}

/**
 * A Daily Double is wagered on the player's phone; this is the fallback for
 * when they would rather call it out, or their phone has died.
 */
export function renderDailyDouble({ view, act }: Cockpit): HTMLElement {
  const player = answeringPlayer(view);
  const container = h(
    "div",
    { class: "setup" },
    eyebrow("Daily Double"),
    h("div", {
      class: "clue-read",
      text: player
        ? `${player.name} is wagering on their phone. Enter it here instead if they would rather call it out.`
        : "Waiting on a wager.",
    }),
  );

  if (!player) return container;

  const amount = h("input", {
    class: "input",
    type: "number",
    placeholder: "Wager",
    min: "5",
  });
  const submit = () => {
    const value = Number(amount.value);
    if (Number.isFinite(value))
      act({ type: "setWagerFor", playerId: player.id, amount: value });
  };
  amount.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });

  container.append(
    h(
      "div",
      { class: "field" },
      amount,
      button({ text: "Lock it in", primary: true, onClick: submit }),
    ),
  );
  return container;
}
