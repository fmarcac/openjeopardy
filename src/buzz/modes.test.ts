/**
 * What the button is at any moment.
 *
 * The phone's whole design rests on there being exactly one unambiguous state
 * at a time, and the *ordering* inside `currentMode` is what guarantees it: the
 * first matching branch wins. So these tests are mostly about precedence -
 * deliberately constructing states where two conditions are true at once and
 * pinning down which one the player is shown.
 */

import { describe, expect, it } from "vitest";

import type { ClientView, MeView } from "../shared/views.js";
import { BUZZ_WINDOW_MS } from "../shared/protocol.js";
import {
  armsAt,
  COPY,
  currentMode,
  currentPanel,
  waitingMessage,
} from "./modes.js";

function view(
  me: Partial<MeView> | null,
  rest: Partial<ClientView> = {},
): ClientView {
  const base: ClientView = {
    surface: "buzz",
    phase: "clue",
    roomCode: "TEST",
    joinUrl: "http://test.local/buzz",
    title: "Demo",
    hasGame: true,
    roundIndex: 0,
    roundCount: 2,
    categoryRevealIndex: 0,
    testMode: false,
    players: [],
    board: null,
    clue: null,
    buzzersOpen: false,
    buzzArming: false,
    buzzOpensAt: null,
    buzzClosesAt: null,
    answerDueAt: null,
    pickDueAt: null,
    wagerDueAt: null,
    finalDueAt: null,
    buzzRace: [],
    written: null,
    me: me
      ? {
          id: "p1",
          name: "Marc",
          score: 0,
          colorIndex: 0,
          rank: 1,
          fieldSize: 1,
          canBuzz: false,
          isAnswering: false,
          lockedOut: false,
          hasControl: false,
          beatenBy: null,
          isFinalist: true,
          inWrittenRound: false,
          awaitingFinalResponse: false,
          ...me,
        }
      : null,
    ...rest,
  };
  return base;
}

const clue = { id: "c1" } as NonNullable<ClientView["clue"]>;

describe("currentMode", () => {
  it("stands by when there is no seat yet", () => {
    expect(currentMode(view(null), null)).toBe("standby");
  });

  it("stands by between clues", () => {
    expect(currentMode(view({}, { phase: "board" }), null)).toBe("standby");
  });

  it("wakes up when a clue is live but the buzzers are not", () => {
    expect(currentMode(view({}, { phase: "clue" }), null)).toBe("ready");
  });

  it("counts in while the buzzers are arming", () => {
    expect(currentMode(view({}, { buzzArming: true }), null)).toBe("arming");
  });

  it("goes live once this player may buzz", () => {
    expect(
      currentMode(view({ canBuzz: true }, { buzzersOpen: true }), null),
    ).toBe("open");
  });

  /**
   * The optimistic state: set the instant we send, before the server has
   * ranked anybody. Without it the button stays gold after a press and the
   * player taps again, which is how double-buzzes happen.
   */
  it("shows the press as sent for the clue it was sent on", () => {
    const live = view({ canBuzz: true }, { buzzersOpen: true, clue });
    expect(currentMode(live, "c1")).toBe("sent");
  });

  it("forgets a send that belonged to a different clue", () => {
    const live = view({ canBuzz: true }, { buzzersOpen: true, clue });
    expect(currentMode(live, "an-older-clue")).toBe("open");
  });

  // --- Precedence ---------------------------------------------------------
  // Each of these is a state where more than one branch could match.

  it("winning beats everything, including being locked out", () => {
    const state = view(
      { isAnswering: true, lockedOut: true, canBuzz: true },
      { buzzersOpen: true, buzzArming: true },
    );
    expect(currentMode(state, null)).toBe("won");
  });

  it("being locked out beats being beaten", () => {
    const state = view({ lockedOut: true, beatenBy: "Priya" });
    expect(currentMode(state, null)).toBe("locked");
  });

  /**
   * Someone else got in during our own count-in. The phone must name them
   * rather than keep counting down to a buzzer that will never open.
   */
  it("being beaten beats the count-in", () => {
    const state = view({ beatenBy: "Priya" }, { buzzArming: true });
    expect(currentMode(state, null)).toBe("beaten");
  });

  /*
   * The phone arms itself against the deadline now rather than waiting to be
   * told the buzzers are open, so a real press can land while the count-in is
   * still what the room's last push said. It has to be visible: ranked under
   * the count-in it produced no feedback at all, and a good press looked
   * exactly like one that had been knocked back as early.
   *
   * A press from *before* this count-in cannot leak in - `main.ts` clears the
   * flag whenever a fresh count-in starts, which is what the next test pins.
   */
  it("shows a press made during the count-in as sent", () => {
    const state = view({}, { buzzArming: true, clue });
    expect(currentMode(state, "c1")).toBe("sent");
  });

  it("still counts in when nothing has been sent", () => {
    const state = view({}, { buzzArming: true, clue });
    expect(currentMode(state, null)).toBe("arming");
  });

  /*
   * The early-press handicap, from the button's point of view. The room's
   * buzzers are live in every one of these; the only question is whether this
   * particular phone is.
   */
  describe("holding a phone back for pressing early", () => {
    const live = (closesInMs = BUZZ_WINDOW_MS) =>
      view(
        { canBuzz: true },
        { buzzersOpen: true, buzzClosesAt: 10_000 + closesInMs, clue },
      );

    it("goes straight to open when nothing was spent", () => {
      expect(currentMode(live(), null, { handicapMs: 0, now: 10_000 })).toBe(
        "open",
      );
    });

    it("holds a phone that is still serving its handicap", () => {
      expect(currentMode(live(), null, { handicapMs: 500, now: 10_200 })).toBe(
        "held",
      );
    });

    it("opens the moment the handicap is served", () => {
      expect(currentMode(live(), null, { handicapMs: 500, now: 10_500 })).toBe(
        "open",
      );
    });

    it("never drags a player who already got their buzz away back into waiting", () => {
      // `sent` outranks `held`: whatever this phone owed, the press landed.
      expect(currentMode(live(), "c1", { handicapMs: 500, now: 10_200 })).toBe(
        "sent",
      );
    });

    it("does not hold anybody when no clock has been offered", () => {
      // Callers without a clock get the old two-state answer rather than a
      // phone stuck amber forever.
      expect(currentMode(live(), null)).toBe("open");
    });
  });
});

describe("armsAt", () => {
  it("adds the handicap to the room's open during the count-in", () => {
    const state = view({}, { buzzArming: true, buzzOpensAt: 5_000 });
    expect(armsAt(state, 0)).toBe(5_000);
    expect(armsAt(state, 750)).toBe(5_750);
  });

  it("recovers the room's open from the close once the buzzers are live", () => {
    // `buzzOpensAt` is cleared when they actually open, so the only remaining
    // anchor is the far end of a fixed-length window.
    const state = view(
      { canBuzz: true },
      { buzzersOpen: true, buzzClosesAt: 20_000 },
    );
    expect(armsAt(state, 0)).toBe(20_000 - BUZZ_WINDOW_MS);
    expect(armsAt(state, 250)).toBe(20_000 - BUZZ_WINDOW_MS + 250);
  });

  it("has no answer when the buzzers are not in play at all", () => {
    expect(armsAt(view({}), 250)).toBeNull();
  });
});

describe("waitingMessage", () => {
  it("says nothing while there is a clue to play", () => {
    expect(waitingMessage(view({}, { phase: "clue" }))).toBeNull();
  });

  it("confirms a wager is in rather than leaving the screen blank", () => {
    const state = view({ wager: 500 }, { phase: "finalWager" });
    expect(waitingMessage(state)).toBe("Wager is in");
  });

  it("confirms a locked-in Final response", () => {
    const state = view(
      { finalResponse: "What is Paris?" },
      { phase: "finalClue" },
    );
    expect(waitingMessage(state)).toBe("Locked in");
  });

  it("tells a player in the black to watch the board", () => {
    const state = view({ isFinalist: true }, { phase: "finalReveal" });
    expect(waitingMessage(state)).toBe("Watch the board");
  });

  /** Being out of Final Jeopardy! is a thing to be *told*, not left to infer. */
  it("tells a player who did not qualify that they are out", () => {
    const state = view({ isFinalist: false }, { phase: "finalReveal" });
    expect(waitingMessage(state)).toBe("You're out of this one");
  });
});

describe("currentPanel", () => {
  it("shows the buzzer by default", () => {
    expect(currentPanel(view({}, { phase: "clue" }))).toBe("buzzer");
  });

  it("interrupts with a wager when one is owed", () => {
    const state = view(
      { wagerPrompt: { min: 5, max: 1000, label: "Daily Double" } },
      { phase: "dailyDoubleWager" },
    );
    expect(currentPanel(state)).toBe("wager");
  });

  it("interrupts with the Final response form", () => {
    const state = view({ awaitingFinalResponse: true }, { phase: "finalClue" });
    expect(currentPanel(state)).toBe("final");
  });

  /** A wager still owed outranks the waiting screen it would otherwise show. */
  it("prefers the wager over the waiting message", () => {
    const state = view(
      {
        wagerPrompt: { min: 0, max: 900, label: "Final Jeopardy!" },
        wager: undefined,
      },
      { phase: "finalWager" },
    );
    expect(currentPanel(state)).toBe("wager");
  });

  it("falls back to waiting once there is nothing left to do", () => {
    const state = view({ isFinalist: true }, { phase: "podium" });
    expect(currentPanel(state)).toBe("waiting");
  });
});

/**
 * Buying into a Daily Double.
 *
 * The square's finder is in automatically - making somebody race for their own
 * Daily Double is how an evening ends - so their button has nothing left to do.
 * It has to *say* so: an inert button at the one moment a player is watching
 * for it to react reads as a broken buzzer, and this is the state that gets
 * reported as "I could not buzz in".
 */
describe("the Daily Double buy-in", () => {
  it("tells the player who is already in that they are in", () => {
    const state = view(
      { inWrittenRound: true, canBuzz: false },
      { phase: "dailyDoubleBuzz", buzzersOpen: true },
    );
    expect(currentMode(state, null)).toBe("boughtIn");
    expect(COPY.boughtIn.sub).not.toContain("first");
  });

  it("leaves everybody else able to press", () => {
    const state = view(
      { inWrittenRound: false, canBuzz: true },
      { phase: "dailyDoubleBuzz", buzzersOpen: true },
    );
    expect(currentMode(state, null)).toBe("open");
  });

  it("counts the room in before the window opens", () => {
    const state = view(
      { inWrittenRound: false, canBuzz: false },
      { phase: "dailyDoubleBuzz", buzzArming: true },
    );
    expect(currentMode(state, null)).toBe("arming");
  });
});
