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

/**
 * Where this player came in the race, and by how much.
 *
 * Losing a buzz is the most frustrating thing that happens to a player, and
 * "nothing happened" is the worst possible explanation for it. Forty
 * milliseconds is a reason. It stays on screen through the answer, so there is
 * time to actually read it.
 */
function renderRace(view: ClientView): HTMLElement | null {
  const me = view.me;
  if (!me || view.buzzRace.length === 0) return null;

  const list = h("div", { class: "race" });
  view.buzzRace.forEach((entry, index) => {
    const mine = entry.playerId === me.id;
    list.append(
      h(
        "div",
        { class: ["race__row", mine && "race__row--me"] },
        h("span", { class: "race__place", text: `${index + 1}` }),
        h("span", { class: "race__name", text: mine ? "You" : entry.name }),
        h("span", {
          class: "race__time",
          text: `${Math.round(entry.offsetMs)}ms`,
        }),
        h("span", {
          class: "race__gap",
          // The winner's gap is the only one that isn't a gap.
          text: index === 0 ? "won it" : `+${Math.round(entry.deltaMs)}ms`,
        }),
      ),
    );
  });

  return list;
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
    renderRace(view),
  );
}
