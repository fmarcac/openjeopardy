/**
 * The button.
 *
 * It is the entire screen, and its state is carried by colour rather than by
 * words: the player is watching the television, not this, so what has to reach
 * them is a change at the edge of vision and a buzz in the hand.
 */

import { audio } from "../audio/cues.js";
import { arrivals, h, isNew } from "../client/dom.js";
import { bindCountdown } from "../client/countdown.js";
import { haptic } from "./haptics.js";
import { place } from "../client/format.js";
import type { RenderContext } from "../client/surface.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  MAX_EARLY_PENALTY_MS,
  PICK_WINDOW_MS,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { armsAt, COPY, standbySub, type Mode } from "./modes.js";

/** The live button, so an early press can be answered without a re-render. */
let buzzer: HTMLButtonElement | null = null;

/**
 * The one finger that owns the button.
 *
 * A phone reports every finger separately, so a hand flat on the screen used to
 * fire `pointerdown` five times - five presses, five handicap steps, from one
 * gesture nobody would describe as spamming. Worse, it was the *fastest* way to
 * buzz, which is precisely backwards.
 *
 * So the button takes one pointer at a time: the first one down owns it until
 * it lifts, and every other finger is ignored outright - not knocked, not
 * counted, not sent. Tracked at module scope rather than per-render because the
 * button is rebuilt underneath a finger that is still on the glass.
 */
let holdingPointerId: number | null = null;

/**
 * Which finger this is. Synthetic events - tests, and the odd assistive tool -
 * carry no `pointerId`, so they all collapse onto one id rather than each
 * looking like a fresh finger that the guard would then refuse.
 */
function pointerKey(event: PointerEvent): number {
  return Number.isFinite(event.pointerId) ? event.pointerId : 0;
}

function releasePointer(event: PointerEvent): void {
  if (holdingPointerId === pointerKey(event)) holdingPointerId = null;
}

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

  // The card slides in when this player's own standing first appears.
  const shown = arrivals("phone-race", [me.id]).has(me.id);
  const card = h(
    "div",
    { class: ["race", index === 0 && "race--won", shown && "race--enter"] },
    h(
      "div",
      { class: "race__headline" },
      // `index` is zero-based here; `place` speaks in finishing positions.
      h("span", { class: "race__place", text: place(index + 1) }),
      h("span", {
        class: "race__time",
        text: `${Math.round(mine.offsetMs)}ms`,
      }),
    ),
    // Nothing under the number when it is this player's turn. They are being
    // looked at by a room and asked to say something out loud; a line telling
    // them how they did on a buzzer they have already won is the last thing
    // that screen needs.
    mode === "won"
      ? null
      : h("div", {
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
  onPress: (event?: Event) => void,
  handicapMs = 0,
): HTMLElement {
  const copy = COPY[mode];
  const beatenBy = view.me?.beatenBy ?? "";

  const label = h("span", {
    class: "buzzer__label",
    text: mode === "beaten" ? beatenBy : copy.label,
  });
  const sub = h("span", {
    class: "buzzer__sub",
    text:
      mode === "queue" && beatenBy
        ? `${beatenBy} is answering - ${copy.sub}`
        : ((mode === "standby" ? standbySub(view) : null) ?? copy.sub),
  });
  // The draining bar lives on the button so the time left is where the thumb is.
  const meter = h("span", { class: "buzzer__meter" });

  /*
   * The state flash plays when the button *enters* that state.
   *
   * The phone rebuilds on any change it can see - somebody else's score, the
   * race strip filling up - so an animation left on `.buzzer--open` re-flashed
   * the whole screen gold every time another player rang in, long after this
   * one's moment had passed.
   */
  const entering = isNew("buzz-mode", mode);

  const button = h(
    "button",
    {
      class: [`buzzer buzzer--${mode}`, entering && "buzzer--enter"],
      type: "button",
      "aria-live": "assertive",
      "aria-label": `${copy.label} ${copy.sub}`,
      onpointerdown: (event: PointerEvent) => {
        event.preventDefault();
        // A second finger on the glass is not a second press.
        if (holdingPointerId !== null) return;
        holdingPointerId = pointerKey(event);
        // The event carries when the finger actually landed, which is earlier
        // than now if the phone was busy. `press()` subtracts the difference.
        onPress(event);
      },
      // Both endings, and `lostpointercapture` besides: a finger that slides
      // off the button, or a browser that takes the pointer away mid-gesture,
      // must still release it. A stuck id would leave the buzzer dead for the
      // rest of the night, which is a far worse bug than the one this fixes.
      onpointerup: releasePointer,
      onpointercancel: releasePointer,
      onlostpointercapture: releasePointer,
      onkeydown: (event: KeyboardEvent) => {
        // Held keys autorepeat, which is a spam exploit with no thumb involved.
        if (event.repeat) return;
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          onPress(event);
        }
      },
    },
    label,
    sub,
    meter,
  );

  buzzer = button;

  /*
   * The cues that reach a player who is looking at the television.
   *
   * Gated on *entering* the state for the same reason the flash is: the phone
   * rebuilds on every push it can see, and a rebuild is not a new moment. Left
   * ungated, every one of these would fire again each time somebody else rang
   * in, which is how a pocket full of phones becomes noise.
   */
  if (mode === "open" && entering) {
    audio.buzzersOpen();
    haptic("buzzersOpen");
  }
  // Their press left the phone. Without it a player who buzzed and did not win
  // has no evidence anything happened at all.
  if (mode === "sent" && entering) haptic("gotIn");
  // Winning gets the longest pattern in the app. A player whose eyes are on the
  // television has to learn it is their turn from their hand alone.
  if (mode === "won" && entering) haptic("yourTurn");
  if (mode === "locked" && entering) haptic("lockedOut");


  /*
   * Whichever clock this state is subject to, written into the button itself.
   *
   * The number is the label or the sub-label rather than a subtree of its own -
   * the button is the whole screen, and a clock beside it would be a rival. So
   * these bind to nodes that already exist instead of building any.
   *
   * `urgentAt: 0` throughout: the button already carries its state in colour,
   * and a red number on a gold field would be saying the same thing twice.
   */
  const clock = (nodes: { value: HTMLElement }, options: Parameters<typeof bindCountdown>[2]) =>
    bindCountdown(context, { ...nodes, fill: meter }, { urgentAt: 0, ...options });

  if (mode === "arming") {
    // The count-in, plus whatever this phone has added to its own by pressing
    // during it. Watching the number you are waiting on get *bigger* under your
    // thumb is the entire explanation of the handicap, delivered at the moment
    // it is earned and to nobody who did not earn it.
    clock(
      { value: label },
      {
        deadline: armsAt(view, handicapMs) ?? view.buzzOpensAt,
        windowMs: BUZZ_ARM_MS + MAX_EARLY_PENALTY_MS,
        // Whole seconds counting down: 3, 2, 1. A player glancing down gets a
        // number, not a bar they have to interpret.
        format: (left) => String(Math.max(1, Math.ceil(left))),
        expired: "1",
      },
    );
  } else if (mode === "held") {
    // Tenths, not whole seconds. What is left is under two of them, and a
    // number sitting on "1" for a second reads as frozen.
    clock(
      { value: label },
      {
        deadline: armsAt(view, handicapMs),
        windowMs: MAX_EARLY_PENALTY_MS,
        expired: "0.0s",
      },
    );
  } else if (mode === "open") {
    // The bar alone was not a clock. Ten seconds is long enough that a player
    // cannot tell four from eight by looking at it, and the number is the
    // difference between hurrying and assuming there is time.
    clock(
      { value: sub },
      {
        deadline: view.buzzClosesAt,
        windowMs: BUZZ_WINDOW_MS,
        expired: "Closing",
      },
    );
  } else if (mode === "won") {
    clock(
      { value: sub },
      {
        deadline: view.answerDueAt,
        windowMs: ANSWER_WINDOW_MS,
        format: (left) => `${left.toFixed(1)}s - say it out loud`,
        expired: "Out of time",
      },
    );
  } else if (mode === "beaten" || mode === "locked" || mode === "queue" || mode === "queued") {
    /*
     * Somebody else's clock, on the phone of somebody who is out of this one.
     *
     * Worth showing rather than leaving blank: a wrong answer hands the clue to
     * the next player in the queue and a missed one reopens the buzzers, so
     * this number is how long until this player might be back in it. Without it
     * the screen reads as "you are done" when it means "wait".
     *
     * `queue` and `queued` were added to the button's states and left off this
     * chain, which was backwards: they are the two states where the number
     * matters most, because the clue actually falls to them if it runs out.
     */
    const who = mode === "beaten" || mode === "queue" ? beatenBy : "Answering";
    clock(
      { value: sub },
      {
        deadline: view.answerDueAt,
        windowMs: ANSWER_WINDOW_MS,
        format: (left) => `${who} - ${left.toFixed(1)}s`,
        expired: copy.sub,
      },
    );
  } else if (mode === "standby" && view.pickDueAt !== null) {
    // Whoever is choosing, and how long they have. Everybody watches the same
    // clock, which is the point of it running out and passing the board on.
    const picking = standbySub(view);
    clock(
      { value: sub },
      {
        deadline: view.pickDueAt,
        windowMs: PICK_WINDOW_MS,
        format: (left) => (picking ? `${picking} - ${left.toFixed(1)}s` : copy.sub),
        expired: copy.sub,
      },
    );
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
