/**
 * Everything that crosses the socket.
 *
 * Clients never mutate state; they send intents and re-render whatever the
 * server sends back. The server is the only writer, so a laggy phone or a
 * reopened tab can never disagree with the room about the score.
 */

import type { GameFile } from "./schema.js";
import type { GameState } from "./rules.js";
import type { ClientView } from "./views.js";

export type Surface = "board" | "host" | "buzz";

// --- Client → server --------------------------------------------------------

export type ClientMessage =
  /** First message on every connection. `playerId` resumes an existing seat. */
  | { type: "hello"; surface: Surface; playerId?: string; name?: string }
  /** Round-trip used to estimate this client's clock offset. */
  | { type: "ping"; sentAt: number }
  /** `pressedAt` is already converted to server time by the client's clock sync. */
  | { type: "buzz"; pressedAt: number }
  /**
   * A press that landed during the count-in, before the buzzers were live.
   *
   * Carries no timestamp on purpose: the handicap prices the *rate* of pressing,
   * so the server times it by arrival and there is nothing for a client to lie
   * about. Sent only while arming - a press with no clue up is not worth a
   * packet.
   */
  | { type: "earlyBuzz" }
  /** Sent by the board on behalf of a player seated at its keyboard. */
  | { type: "keyboardBuzz"; playerId: string; pressedAt: number }
  /**
   * The player who holds the board choosing the next clue, from their phone.
   *
   * Rejected from anybody else: the server checks it against `controlPlayerId`
   * rather than trusting whichever phone sent it.
   */
  | { type: "pickClue"; clueId: string }
  | { type: "submitWager"; amount: number }
  | { type: "submitWrittenResponse"; response: string }
  | { type: "setName"; name: string }
  // Host-only intents. The server rejects these from any other surface.
  | { type: "host"; action: HostAction };

export type HostAction =
  | { type: "loadGame"; file: GameFile }
  /** Deal a fresh board from the question bank, skipping anything already played. */
  | { type: "generateGame" }
  | { type: "addKeyboardPlayer"; name: string; key: string }
  | { type: "removePlayer"; playerId: string }
  | { type: "renamePlayer"; playerId: string; name: string }
  | { type: "adjustScore"; playerId: string; delta: number }
  | { type: "startGame" }
  | { type: "advanceIntro" }
  /** Jump straight to a live board, skipping the rest of the category showcase. */
  | { type: "skipReveal" }
  | { type: "pickClue"; clueId: string }
  /** Fill the room with simulated players and deal the demo game. */
  | { type: "startTestMode"; players?: number }
  | { type: "stopTestMode" }
  /**
   * Hand the pacing to the room. With this on the host is never asked to press
   * Continue, Reveal or Back to the board - only to pick a square and to rule
   * on a spoken answer, which no server can do for them.
   */
  | { type: "setAutoMode"; on: boolean }
  | { type: "openBuzzers" }
  /** Stop taking buy-ins on a Daily Double and get on with the wagers. */
  | { type: "closeBuyIn" }
  /** Cut the count-in short and go live now. */
  | { type: "openBuzzersNow" }
  | { type: "judge"; correct: boolean }
  | { type: "revealAnswer" }
  | { type: "backToBoard" }
  | { type: "nextRound" }
  | { type: "startFinal" }
  /** Put the clue up for the host to read out. No writing clock yet. */
  | { type: "revealWrittenClue" }
  /** Done reading it. Start the writing clock - the written round's "go". */
  | { type: "startWriting" }
  | { type: "beginWrittenReveal" }
  | { type: "judgeWritten"; correct: boolean }
  /** Leave the beat where the correct response is showing. */
  | { type: "finishWrittenReveal" }
  | { type: "setWagerFor"; playerId: string; amount: number }
  | { type: "resetGame" };

// --- Server → client --------------------------------------------------------

export type ServerMessage =
  /** Sent once on connect, before the first state push. */
  | {
      type: "welcome";
      surface: Surface;
      playerId: string | null;
      joinUrl: string;
      roomCode: string;
    }
  | { type: "pong"; sentAt: number; serverTime: number }
  /** The full view for this surface. Small enough to resend wholesale. */
  | { type: "state"; view: ClientView }
  /** Fire-and-forget cues the client should play or animate. */
  | { type: "event"; event: GameEvent }
  | { type: "error"; message: string };

export type GameEvent =
  | { kind: "buzz"; playerId: string }
  | { kind: "correct"; playerId: string; delta: number }
  | { kind: "wrong"; playerId: string; delta: number }
  | { kind: "dailyDouble" }
  | { kind: "clueOpened" }
  | { kind: "buzzArming" }
  | { kind: "buzzersOpen" }
  | { kind: "timeUp" }
  | { kind: "roundEnd" }
  | { kind: "finalThink" }
  | { kind: "lockout"; playerId: string }
  /**
   * The board was taken off somebody who ran the pick clock out, and handed to
   * `playerId`. Worth an event rather than being left to the state push: it is
   * the one thing in the game that takes a turn away, and a turn that vanishes
   * without a noise is a turn somebody argues about.
   */
  | { kind: "pickPassed"; playerId: string }
  /** The pick clock is nearly out. Fired once, a few seconds before it is. */
  | { kind: "pickWarning" }
  | { kind: "gameOver" };

// --- Shared timing ----------------------------------------------------------
// Defined with the rules; re-exported here so clients have one import for
// everything that crosses the wire.

export {
  applyEarlyPress,
  EARLY_PRESS_FORGIVE_MS,
  EARLY_PRESS_PENALTY_MS,
  EARLY_PRESS_SLOP_MS,
  MAX_EARLY_PENALTY_MS,
  NO_EARLY_PRESSES,
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_GRACE_MS,
  BUZZ_WINDOW_MS,
  DAILY_DOUBLE_WAGER_MS,
  FINAL_THINK_MS,
  FINAL_WAGER_MS,
  PICK_WARNING_MS,
  PICK_WINDOW_MS,
  wagerWindowMs,
  writingWindowMs,
} from "./rules.js";

export type { EarlyPressTally } from "./rules.js";
export type { GameState };
