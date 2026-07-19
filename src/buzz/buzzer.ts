/**
 * The button.
 *
 * It is the entire screen, and its state is carried by colour rather than by
 * words: the player is watching the television, not this, so what has to reach
 * them is a change at the edge of vision and a buzz in the hand.
 */

import { audio } from "../audio/cues.js";
import { vibrate } from "../client/clock.js";
import { h } from "../client/dom.js";
import type { RenderContext } from "../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { COPY, type Mode } from "./modes.js";

/** The live button, so an early press can be answered without a re-render. */
let buzzer: HTMLButtonElement | null = null;

/**
 * Acknowledge a press that came too early: a short visual knock, and nothing
 * else. Silent by design - the whole point of the count-in is that the host can
 * be heard - but visibly alive, so the player knows the phone registered them
 * and simply is not open yet.
 *
 * Making an early press wholly inert was a real regression: players pressed
 * during the count-in, felt nothing at all, and reasonably concluded the buzzer
 * was broken. Silence and unresponsiveness look identical from their side.
 */
export function nudgeTooEarly(): void {
  if (!buzzer) return;
  buzzer.classList.remove("buzzer--too-early");
  // Force a reflow so the class re-applies even on rapid repeat presses.
  void buzzer.offsetWidth;
  buzzer.classList.add("buzzer--too-early");
}

const PLACE = ["1st", "2nd", "3rd"] as const;
const place = (index: number) => PLACE[index] ?? `${index + 1}th`;

/**
 * How this player did on the buzz, on their own phone.
 *
 * The first version of this was a four-column table of everybody's reaction
 * times laid over the button. On a phone that is unreadable and it fights the
 * one thing the screen is for - the button is the whole screen, and a data grid
 * dumped on top of it belongs to a different design.
 *
 * So it answers one question instead: where did *you* come, and by how much.
 * The gap is the part worth knowing - losing by 40ms is a completely different
 * experience from losing by half a second, and "nothing happened" is the worst
 * possible account of either. Everyone else's times are one quiet line
 * underneath, because at a party they are fun, not important.
 *
 * Shown only to players who actually rang in. A leaderboard of other people's
 * reflexes is noise on the phone of somebody who never pressed anything.
 */
function renderRace(view: ClientView, mode: Mode): HTMLElement | null {
  const me = view.me;
  if (!me) return null;

  const index = view.buzzRace.findIndex((entry) => entry.playerId === me.id);
  if (index === -1) return null;

  const mine = view.buzzRace[index]!;
  const winner = view.buzzRace[0]!;
  const others = view.buzzRace.filter((entry) => entry.playerId !== me.id);

  const card = h(
    "div",
    { class: ["race", index === 0 && "race--won"] },
    h(
      "div",
      { class: "race__headline" },
      h("span", { class: "race__place", text: place(index) }),
      h("span", {
        class: "race__time",
        text: `${Math.round(mine.offsetMs)}ms`,
      }),
    ),
    h("div", {
      class: "race__gap",
      text:
        index === 0
          ? "Fastest on the buzzer"
          : `${Math.round(mine.deltaMs)}ms behind ${winner.name}`,
    }),
  );

  // When it is this player's turn, the screen has one job. The others' times
  // can wait - they are still on the board behind them.
  if (mode !== "won" && others.length > 0) {
    card.append(
      h("div", {
        class: "race__others",
        text: others
          .map((entry) => `${entry.name} ${Math.round(entry.offsetMs)}ms`)
          .join("  ·  "),
      }),
    );
  }

  return card;
}

export function renderBuzzer(
  view: ClientView,
  mode: Mode,
  context: RenderContext,
  onPress: () => void,
): HTMLElement {
  const copy = COPY[mode];
  const beatenBy = view.me?.beatenBy ?? "";

  const label = h("span", {
    class: "buzzer__label",
    text: mode === "beaten" ? beatenBy : copy.label,
  });
  const sub = h("span", { class: "buzzer__sub", text: copy.sub });
  // The draining bar lives on the button so the time left is where the thumb is.
  const meter = h("span", { class: "buzzer__meter" });

  const button = h(
    "button",
    {
      class: `buzzer buzzer--${mode}`,
      type: "button",
      "aria-live": "assertive",
      "aria-label": `${copy.label} ${copy.sub}`,
      onpointerdown: (event: PointerEvent) => {
        event.preventDefault();
        onPress();
      },
      onkeydown: (event: KeyboardEvent) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          onPress();
        }
      },
    },
    label,
    sub,
    meter,
  );

  buzzer = button;

  // The cues that reach a player who is looking at the television.
  if (mode === "open") {
    audio.buzzersOpen();
    vibrate(70);
  }
  // Winning gets the longest pattern in the app. A player whose eyes are on the
  // television has to learn it is their turn from their hand alone.
  if (mode === "won") vibrate([60, 50, 60, 50, 180]);
  if (mode === "locked") vibrate(220);

  const fill = (progress: number) =>
    meter.style.setProperty("--fill", String(progress));

  if (mode === "arming") {
    context.countdown(view.buzzOpensAt, BUZZ_ARM_MS, (left, progress) => {
      // Whole seconds counting down: 3, 2, 1. A player glancing down gets a
      // number, not a bar they have to interpret.
      label.textContent = String(Math.max(1, Math.ceil(left)));
      fill(progress);
    });
  } else if (mode === "open") {
    context.countdown(view.buzzClosesAt, BUZZ_WINDOW_MS, (_left, progress) =>
      fill(progress),
    );
  } else if (mode === "won") {
    context.countdown(view.answerDueAt, ANSWER_WINDOW_MS, (left, progress) => {
      sub.textContent =
        left > 0 ? `${left.toFixed(1)}s  -  say it out loud` : "Out of time";
      fill(progress);
    });
  }

  // The race sits over the foot of the button rather than beside it: the button
  // is the whole screen by design, and this is a caption on it, not a rival.
  return h(
    "div",
    { class: ["buzz-stage", mode === "won" && "buzz-stage--mine"] },
    button,
    renderRace(view, mode),
  );
}
