/**
 * When the think music plays.
 *
 * `musicFor` is pulled out and tested on its own because the alternative -
 * driving music from events - is the version that breaks silently. A board that
 * reloads mid-clue never receives the event that started the bed and would sit
 * in silence under a running clock; deriving it from state means the music can
 * be made to match the room from any starting point, including a cold one.
 */

import { describe, expect, it } from "vitest";

import { initialState, type GameState } from "../shared/rules.js";
import { project, type ClientView } from "../shared/views.js";
import { musicFor } from "./music.js";

function boardView(patch: Partial<GameState>): ClientView {
  const state: GameState = {
    ...initialState("TEST"),
    players: [
      {
        id: "p1",
        name: "Marc",
        score: 0,
        connected: true,
        kind: "phone",
        colorIndex: 0,
      },
    ],
    ...patch,
  };
  return project(state, "board", null, "http://test.local/buzz");
}

describe("musicFor", () => {
  it("is silent on the board between clues", () => {
    expect(musicFor(boardView({ phase: "board" }))).toBeNull();
  });

  it("is silent while a clue is being read", () => {
    expect(musicFor(boardView({ phase: "clue" }))).toBeNull();
  });

  /** The count-in has to be heard over, not under. */
  it("is silent during the count-in to the buzzers", () => {
    const view = boardView({ phase: "clue", buzzArming: true });
    expect(musicFor(view)).toBeNull();
  });

  it("is silent while the buzzers are open and nobody is in", () => {
    const view = boardView({ phase: "clue", buzzersOpen: true });
    expect(musicFor(view)).toBeNull();
  });

  /** Somebody rang in: the room now sits and waits, so the bed comes up. */
  it("plays under an answer clock", () => {
    const view = boardView({ phase: "clue", answeringPlayerId: "p1" });
    expect(musicFor(view)).toBe("answer");
  });

  it("plays under Final Jeopardy!", () => {
    expect(
      musicFor(boardView({ phase: "finalClue", finalDueAt: 30_000 })),
    ).toBe("final");
  });

  /*
   * The clue goes up before the clock starts, while the host reads it out. The
   * music *is* the clock, so it waits for it - starting the bed under somebody
   * reading a question aloud is the same mistake as starting the countdown
   * under them.
   */
  it("stays silent while the host is still reading the clue out", () => {
    expect(musicFor(boardView({ phase: "finalClue" }))).toBeNull();
    expect(musicFor(boardView({ phase: "dailyDoubleClue" }))).toBeNull();
  });

  it("stops the moment the clue is ruled on", () => {
    const view = boardView({ phase: "clueResolved", answerRevealed: true });
    expect(musicFor(view)).toBeNull();
  });

  /** Wagering happens in silence - there is nothing to think about yet. */
  it("is silent while Final wagers are still coming in", () => {
    expect(musicFor(boardView({ phase: "finalWager" }))).toBeNull();
  });

  it("stops once the reveal starts", () => {
    expect(musicFor(boardView({ phase: "finalReveal" }))).toBeNull();
  });

  it("is silent on the podium", () => {
    expect(musicFor(boardView({ phase: "podium" }))).toBeNull();
  });
});
