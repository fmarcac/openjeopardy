/**
 * The whole game, as a pure reducer.
 *
 * Nothing in this file touches the network, the DOM, timers, or the clock. That
 * is deliberate: every rule worth arguing about on game night - what a Daily
 * Double wager may be, whether a negative score can play Final Jeopardy!, who
 * picks next after a wrong answer - lives here and is unit-testable in
 * isolation. `server/room.ts` wraps this with sockets and timers and does no
 * rule reasoning of its own.
 */

import type { Clue, Game, Round } from "./schema.js";

// --- Timing -----------------------------------------------------------------
// These are game rules, so they live with the rules rather than the transport.

/**
 * The three-count between the host calling for buzzers and the buzzers going
 * live. It exists for clarity: without it a player has to guess the moment from
 * the host's body language, and the fastest thumb loses to the best guess.
 */
export const BUZZ_ARM_MS = 2_000;
/** How long players have to ring in once the buzzers are live. */
export const BUZZ_WINDOW_MS = 10_000;
/**
 * After the first buzz lands, the server waits this long before deciding who
 * won. Phones on the same wifi vary by a few tens of milliseconds in delivery,
 * so resolving on the first packet would reward signal strength over reflexes.
 */
export const BUZZ_GRACE_MS = 150;
/** How long the player who rang in has to answer. */
export const ANSWER_WINDOW_MS = 25_000;

// --- The early-press handicap ------------------------------------------------

/**
 * Hammering the button through the count-in was the strongest strategy on the
 * phone. Whoever happened to be mid-jab when the buzzers went live won, and
 * their reaction time never entered into it - which is the one thing the buzzer
 * is supposed to measure.
 *
 * The fix has to survive being argued about at a party, so it is built to be
 * *seen coming*: an extra press during the count-in pushes back **your own**
 * buzzer, and the number you are already watching count down gets bigger as you
 * do it. Nobody is ever told after the fact that a press they made did not
 * count. Three properties make it hard to complain about:
 *
 *   - **The first press is always free.** Pressing once early is what an eager
 *     player does, not what a cheat does, and it costs nothing.
 *   - **It is a rate, not a tally.** Wait `EARLY_PRESS_FORGIVE_MS` and you get a
 *     step back. Two impatient taps a second apart are free; eight in a second
 *     are not. Only the actual exploit is priced.
 *   - **It is capped, and it never removes you from the clue.** At worst you
 *     start `MAX_EARLY_PENALTY_MS` late into a ten-second window. You always get
 *     to play; you just do not get to skip your own reflexes.
 *
 * A quarter second is the same handicap the real show gives for ringing in
 * early, which is a decent argument to have already won.
 */
export const EARLY_PRESS_PENALTY_MS = 250;
/** Quiet long enough to hand one step back - the line between eager and spam. */
export const EARLY_PRESS_FORGIVE_MS = 750;
/** The worst it can ever get. A tenth of the window is still a whole window. */
export const MAX_EARLY_PENALTY_MS = 1_500;
/**
 * Slack allowed when the server enforces the handicap.
 *
 * The phone holds itself to the same rule and will not send until its own
 * handicap is served, so the server's check is a backstop against a modified
 * client rather than the thing players actually feel. Clock sync is good to a
 * few milliseconds but not exact, and rejecting an honest press that landed
 * 2ms early would be exactly the silent, unexplainable loss this whole design
 * exists to avoid. Far below a human reaction time, so it buys nothing.
 */
export const EARLY_PRESS_SLOP_MS = 30;

/** What one player has spent pressing early, within one count-in. */
export interface EarlyPressTally {
  readonly penaltyMs: number;
  readonly lastPressAt: number | null;
}

export const NO_EARLY_PRESSES: EarlyPressTally = {
  penaltyMs: 0,
  lastPressAt: null,
};

/**
 * Fold one early press into a tally. Pure, and deliberately shared: the phone
 * runs it to show the player what they are doing to themselves *as* they do it,
 * and the room runs it to decide when that phone's buzzer actually arms. Both
 * sides reaching the same number from the same rule is what keeps the screen
 * honest.
 */
export function applyEarlyPress(
  tally: EarlyPressTally,
  at: number,
): EarlyPressTally {
  const quiet = tally.lastPressAt === null ? Infinity : at - tally.lastPressAt;
  // Waited it out: this press is free, and one earlier step is handed back.
  if (quiet >= EARLY_PRESS_FORGIVE_MS) {
    return {
      penaltyMs: Math.max(0, tally.penaltyMs - EARLY_PRESS_PENALTY_MS),
      lastPressAt: at,
    };
  }
  return {
    penaltyMs: Math.min(
      MAX_EARLY_PENALTY_MS,
      tally.penaltyMs + EARLY_PRESS_PENALTY_MS,
    ),
    lastPressAt: at,
  };
}
/** The Final Jeopardy! think cue. */
export const FINAL_THINK_MS = 30_000;

export type Phase =
  | "lobby"
  | "intro"
  | "categoryReveal"
  | "board"
  | "clue"
  | "dailyDoubleWager"
  | "clueResolved"
  | "roundEnd"
  | "finalWager"
  | "finalClue"
  | "finalReveal"
  | "podium";

export interface Player {
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly connected: boolean;
  /** Phone players joined via QR; keyboard players are seated at the board. */
  readonly kind: "phone" | "keyboard";
  /** For keyboard players: the key that buzzes them in. */
  readonly key?: string;
  /** Index into the podium palette, assigned on join and never reused. */
  readonly colorIndex: number;
}

export interface BuzzEntry {
  readonly playerId: string;
  /** Milliseconds after the buzzers opened, on the server's normalized timeline. */
  readonly offsetMs: number;
}

export interface GameState {
  readonly phase: Phase;
  readonly roomCode: string;
  readonly game: Game | null;
  readonly roundIndex: number;
  readonly players: readonly Player[];

  /**
   * How many categories the opening showcase has walked through.
   *
   * The show reads the categories out one at a time before a clue is picked,
   * and doing the same here is what turns the start of a round from "press
   * Continue twice" into something the room actually watches. It indexes the
   * *current* category during `categoryReveal`; once it runs past the last one
   * the phase moves to `board`.
   */
  readonly categoryRevealIndex: number;

  readonly playedClueIds: readonly string[];
  readonly activeClueId: string | null;
  /** True once the host has opened the buzzers for the clue on screen. */
  readonly buzzersOpen: boolean;
  /** The host has called for the buzzers; they open when `buzzOpensAt` passes. */
  readonly buzzArming: boolean;
  /**
   * Deadlines, as absolute times on the server's clock.
   *
   * Absolute rather than "seconds remaining" so that every surface counts down
   * against the same instant, and a client that reconnects mid-clue picks the
   * countdown up exactly where the room is rather than restarting it.
   */
  readonly buzzOpensAt: number | null;
  readonly buzzClosesAt: number | null;
  readonly answerDueAt: number | null;
  /**
   * When the Final Jeopardy! think music runs out.
   *
   * Advisory, like the answer clock: it turns the screen red and the sting
   * plays, but nothing is scored on it. A response typed at 30.4 seconds while
   * the host was still talking is the host's call, not the clock's.
   */
  readonly finalDueAt: number | null;
  readonly buzzQueue: readonly BuzzEntry[];
  /** Whoever is currently on the hook to answer - the head of the queue. */
  readonly answeringPlayerId: string | null;
  /**
   * Who plays Final Jeopardy!, in reveal order, frozen when Final begins.
   * It has to be frozen: judging the trailing player can drop them to $0, and a
   * recomputed "who is eligible" list would drop them out of their own reveal.
   */
  readonly finalOrder: readonly string[];
  /** Players who have already answered this clue wrong and cannot buzz again. */
  readonly lockedOutPlayerIds: readonly string[];
  readonly answerRevealed: boolean;
  /** Who picks the next clue: the last player to answer correctly. */
  readonly controlPlayerId: string | null;

  /** Daily Double and Final Jeopardy! wagers, by player id. */
  readonly wagers: Readonly<Record<string, number>>;
  readonly finalResponses: Readonly<Record<string, string>>;
  /** How many Final Jeopardy! responses the host has revealed so far. */
  readonly finalRevealCount: number;
}

export function initialState(roomCode: string): GameState {
  return {
    phase: "lobby",
    roomCode,
    game: null,
    roundIndex: 0,
    players: [],
    categoryRevealIndex: 0,
    playedClueIds: [],
    activeClueId: null,
    buzzersOpen: false,
    buzzArming: false,
    buzzOpensAt: null,
    buzzClosesAt: null,
    answerDueAt: null,
    finalDueAt: null,
    buzzQueue: [],
    answeringPlayerId: null,
    lockedOutPlayerIds: [],
    answerRevealed: false,
    controlPlayerId: null,
    finalOrder: [],
    wagers: {},
    finalResponses: {},
    finalRevealCount: 0,
  };
}

// --- Derived helpers --------------------------------------------------------

export function currentRound(state: GameState): Round | null {
  return state.game?.rounds[state.roundIndex] ?? null;
}

export function findClue(state: GameState, clueId: string): Clue | null {
  const round = currentRound(state);
  if (!round) return null;
  for (const category of round.categories) {
    for (const clue of category.clues) {
      if (clue.id === clueId) return clue;
    }
  }
  return null;
}

export function activeClue(state: GameState): Clue | null {
  return state.activeClueId ? findClue(state, state.activeClueId) : null;
}

export function findPlayer(state: GameState, playerId: string): Player | null {
  return state.players.find((player) => player.id === playerId) ?? null;
}

/** Every clue on the current board has been played. */
export function isRoundComplete(state: GameState): boolean {
  const round = currentRound(state);
  if (!round) return false;
  const total = round.categories.reduce(
    (sum, category) => sum + category.clues.length,
    0,
  );
  return state.playedClueIds.length >= total;
}

export function hasNextRound(state: GameState): boolean {
  return state.game !== null && state.roundIndex + 1 < state.game.rounds.length;
}

/**
 * A Daily Double wager runs from $5 to the greater of the player's score and
 * the biggest value on the board - so a player at $0 or in the red can still
 * bet up to the board maximum, exactly as on the show.
 */
export function dailyDoubleWagerBounds(
  score: number,
  roundTopValue: number,
): { min: number; max: number } {
  return { min: 5, max: Math.max(score, roundTopValue) };
}

/** Final Jeopardy!: bet anything from nothing up to everything you have. */
export function finalWagerBounds(score: number): { min: number; max: number } {
  return { min: 0, max: Math.max(0, score) };
}

/** Only players in the black get to play Final Jeopardy!. */
export function isFinalEligible(player: Player): boolean {
  return player.score > 0;
}

/**
 * Who is playing Final Jeopardy!. Before the round starts this is whoever is
 * currently in the black; once it starts it is the frozen roster, so that
 * judging cannot change the field mid-round.
 */
export function finalists(state: GameState): readonly Player[] {
  if (state.finalOrder.length > 0) {
    return state.finalOrder
      .map((id) => findPlayer(state, id))
      .filter((player): player is Player => player !== null);
  }
  return state.players.filter(isFinalEligible);
}

/** Responses are revealed lowest score first, the way the show builds tension. */
export function finalRevealOrder(state: GameState): readonly Player[] {
  if (state.finalOrder.length > 0) return finalists(state);
  return [...finalists(state)].sort(
    (a, b) => a.score - b.score || a.name.localeCompare(b.name),
  );
}

/** What's at stake for the player on the hook right now. */
export function stakeFor(state: GameState, playerId: string): number {
  const clue = activeClue(state);
  if (!clue) return 0;
  if (clue.dailyDouble) return state.wagers[playerId] ?? 0;
  return clue.value;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// --- Actions ----------------------------------------------------------------

export type Action =
  | { type: "loadGame"; game: Game }
  | { type: "addPlayer"; player: Player }
  | { type: "removePlayer"; playerId: string }
  | { type: "setConnected"; playerId: string; connected: boolean }
  | { type: "renamePlayer"; playerId: string; name: string }
  | { type: "adjustScore"; playerId: string; delta: number }
  /** `firstPickerId` is drawn at random by the server - see the reducer. */
  | { type: "startGame"; firstPickerId?: string }
  | { type: "advanceIntro" }
  /** Jump straight to a live board, skipping the rest of the showcase. */
  | { type: "skipReveal" }
  | { type: "pickClue"; clueId: string }
  | { type: "submitWager"; playerId: string; amount: number; at?: number }
  // `at` is the server's clock at dispatch. It's passed in rather than read so
  // this file stays pure and the tests stay deterministic; it defaults to 0.
  | { type: "openBuzzers"; at?: number }
  | { type: "openBuzzersNow"; at?: number }
  | { type: "buzz"; playerId: string; offsetMs: number }
  | { type: "resolveBuzz"; at?: number }
  | { type: "buzzWindowExpired" }
  | { type: "judge"; correct: boolean; at?: number }
  | { type: "revealAnswer" }
  /**
   * `nextPickerId` is drawn at random by the server, and used only if whoever
   * held the board got their own pick wrong - see the reducer.
   */
  | { type: "backToBoard"; nextPickerId?: string }
  | { type: "nextRound" }
  | { type: "startFinal" }
  | { type: "submitFinalResponse"; playerId: string; response: string }
  | { type: "revealFinalClue"; at?: number }
  | { type: "beginFinalReveal" }
  | { type: "judgeFinal"; correct: boolean }
  | { type: "resetGame" };

function mapPlayer(
  state: GameState,
  playerId: string,
  update: (player: Player) => Player,
): readonly Player[] {
  return state.players.map((player) =>
    player.id === playerId ? update(player) : player,
  );
}

/** Clear everything scoped to a single clue, including every clock. */
function clueReset(): Pick<
  GameState,
  | "activeClueId"
  | "buzzersOpen"
  | "buzzArming"
  | "buzzOpensAt"
  | "buzzClosesAt"
  | "answerDueAt"
  | "buzzQueue"
  | "answeringPlayerId"
  | "lockedOutPlayerIds"
  | "answerRevealed"
> {
  return {
    activeClueId: null,
    buzzersOpen: false,
    buzzArming: false,
    buzzOpensAt: null,
    buzzClosesAt: null,
    answerDueAt: null,
    buzzQueue: [],
    answeringPlayerId: null,
    lockedOutPlayerIds: [],
    answerRevealed: false,
  };
}

/** Every clock off, without disturbing anything else about the clue. */
const clocksOff = {
  buzzArming: false,
  buzzOpensAt: null,
  buzzClosesAt: null,
  answerDueAt: null,
} as const;

/**
 * Apply an action. Unknown or out-of-phase actions return the state unchanged
 * rather than throwing - a stray click from a reconnecting client should never
 * be able to crash the room.
 */
export function reduce(state: GameState, action: Action): GameState {
  switch (action.type) {
    case "loadGame":
      // Loading a game resets the match but keeps whoever is already in the room.
      return {
        ...initialState(state.roomCode),
        game: action.game,
        players: state.players.map((player) => ({ ...player, score: 0 })),
      };

    case "addPlayer": {
      if (state.players.some((player) => player.id === action.player.id)) {
        return {
          ...state,
          players: mapPlayer(state, action.player.id, (p) => ({
            ...p,
            connected: true,
          })),
        };
      }
      return { ...state, players: [...state.players, action.player] };
    }

    case "removePlayer":
      return {
        ...state,
        players: state.players.filter(
          (player) => player.id !== action.playerId,
        ),
        buzzQueue: state.buzzQueue.filter(
          (entry) => entry.playerId !== action.playerId,
        ),
        answeringPlayerId:
          state.answeringPlayerId === action.playerId
            ? null
            : state.answeringPlayerId,
        controlPlayerId:
          state.controlPlayerId === action.playerId
            ? null
            : state.controlPlayerId,
      };

    case "setConnected":
      return {
        ...state,
        players: mapPlayer(state, action.playerId, (p) => ({
          ...p,
          connected: action.connected,
        })),
      };

    case "renamePlayer":
      return {
        ...state,
        players: mapPlayer(state, action.playerId, (p) => ({
          ...p,
          name: action.name,
        })),
      };

    case "adjustScore":
      // The host's override. Always allowed, in any phase - real hosts reverse
      // rulings, and a game you can't correct is a game you stop playing.
      return {
        ...state,
        players: mapPlayer(state, action.playerId, (p) => ({
          ...p,
          score: p.score + action.delta,
        })),
      };

    case "startGame": {
      if (!state.game || state.phase !== "lobby") return state;
      // Somebody has to choose the opening clue. On the show that is decided
      // off-air; here it is drawn at random, which is fairer than "whoever the
      // host looks at first" and gives the board someone to name from the off.
      const firstPicker = state.players.some(
        (player) => player.id === action.firstPickerId,
      )
        ? (action.firstPickerId ?? null)
        : null;
      return { ...state, phase: "intro", controlPlayerId: firstPicker };
    }

    case "advanceIntro": {
      // The opening title gives way to the showcase, which then walks the
      // categories one at a time before anybody picks anything.
      if (state.phase === "intro")
        return { ...state, phase: "categoryReveal", categoryRevealIndex: 0 };

      if (state.phase === "categoryReveal") {
        const count = currentRound(state)?.categories.length ?? 0;
        const next = state.categoryRevealIndex + 1;
        // Past the last category, the board is live.
        if (next >= count) return { ...state, phase: "board" };
        return { ...state, categoryRevealIndex: next };
      }

      return state;
    }

    case "skipReveal":
      // Everyone has seen this board already - get on with it.
      if (state.phase !== "intro" && state.phase !== "categoryReveal")
        return state;
      return { ...state, phase: "board" };

    case "pickClue": {
      if (state.phase !== "board") return state;
      if (state.playedClueIds.includes(action.clueId)) return state;
      const clue = findClue(state, action.clueId);
      if (!clue) return state;

      // A Daily Double is played only by whoever uncovered it, and they wager
      // before seeing the clue. With nobody in control yet (first pick of the
      // round), the host assigns it by picking on someone's behalf.
      if (clue.dailyDouble) {
        return {
          ...state,
          ...clueReset(),
          phase: "dailyDoubleWager",
          activeClueId: clue.id,
          answeringPlayerId:
            state.controlPlayerId ?? state.players[0]?.id ?? null,
        };
      }

      return { ...state, ...clueReset(), phase: "clue", activeClueId: clue.id };
    }

    case "submitWager": {
      const player = findPlayer(state, action.playerId);
      if (!player) return state;

      if (state.phase === "dailyDoubleWager") {
        const round = currentRound(state);
        if (!round) return state;

        /*
         * Anyone may take the Daily Double, not only whoever held the board.
         *
         * The show gives it to the player who uncovered it, but that assumes
         * the board knows who that was. Here control can be stale - the host
         * picked on someone's behalf, or the previous clue went unanswered -
         * and a wager prompt stuck on the wrong phone stops the game dead.
         * Whoever wagers takes the clue, and the bounds are computed from
         * *their* score.
         */
        const { min, max } = dailyDoubleWagerBounds(
          player.score,
          round.topValue,
        );

        /*
         * The answer clock starts now, not when the buzzers would have opened.
         *
         * Nobody rings in on a Daily Double, so `resolveBuzz` - which is what
         * sets `answerDueAt` on an ordinary clue - never runs. Without this the
         * clue arrived with a clock reading 0.0s and the player had no idea how
         * long they had. It begins the moment the wager is locked in, which is
         * the moment they first see the question.
         */
        return {
          ...state,
          phase: "clue",
          answeringPlayerId: action.playerId,
          answerDueAt: (action.at ?? 0) + ANSWER_WINDOW_MS,
          wagers: {
            ...state.wagers,
            [action.playerId]: clamp(Math.round(action.amount), min, max),
          },
        };
      }

      if (state.phase === "finalWager") {
        if (!isFinalEligible(player)) return state;
        const { min, max } = finalWagerBounds(player.score);
        return {
          ...state,
          wagers: {
            ...state.wagers,
            [action.playerId]: clamp(Math.round(action.amount), min, max),
          },
        };
      }

      return state;
    }

    case "openBuzzers": {
      if (state.phase !== "clue") return state;
      if (state.buzzArming || state.buzzersOpen || state.answeringPlayerId)
        return state;
      const clue = activeClue(state);
      // Nobody buzzes on a Daily Double - it belongs to the player who found it.
      if (!clue || clue.dailyDouble) return state;
      // Arm rather than open. Everyone gets a visible three-count to the exact
      // instant the buzzers go live, so nobody has to win by watching the
      // host's hand - and nobody is left guessing whether they may buzz yet.
      return {
        ...state,
        buzzArming: true,
        buzzersOpen: false,
        buzzOpensAt: (action.at ?? 0) + BUZZ_ARM_MS,
        buzzClosesAt: null,
        buzzQueue: [],
      };
    }

    case "openBuzzersNow": {
      if (state.phase !== "clue" || !state.buzzArming) return state;
      return {
        ...state,
        buzzArming: false,
        buzzersOpen: true,
        buzzOpensAt: null,
        buzzClosesAt: (action.at ?? 0) + BUZZ_WINDOW_MS,
      };
    }

    case "buzz": {
      if (state.phase !== "clue" || !state.buzzersOpen) return state;
      if (state.answeringPlayerId !== null) return state;
      if (state.lockedOutPlayerIds.includes(action.playerId)) return state;
      if (state.buzzQueue.some((entry) => entry.playerId === action.playerId))
        return state;
      if (!findPlayer(state, action.playerId)) return state;

      // Only queue here - do NOT pick a winner yet. Packets from a phone on
      // weak wifi arrive late even when its owner pressed first, so the server
      // collects for a short grace window (BUZZ_GRACE_MS) and then dispatches
      // `resolveBuzz`. Ranking by arrival order would hand the game to whoever
      // has the best signal.
      const queue = [
        ...state.buzzQueue,
        { playerId: action.playerId, offsetMs: action.offsetMs },
      ].sort((a, b) => a.offsetMs - b.offsetMs);
      return { ...state, buzzQueue: queue };
    }

    case "resolveBuzz": {
      if (state.phase !== "clue" || state.answeringPlayerId !== null)
        return state;
      const winner = state.buzzQueue[0];
      if (!winner) return state;
      // The rest stay ranked behind so the host can see how close it was.
      return {
        ...state,
        answeringPlayerId: winner.playerId,
        buzzersOpen: false,
        buzzArming: false,
        buzzOpensAt: null,
        buzzClosesAt: null,
        answerDueAt: (action.at ?? 0) + ANSWER_WINDOW_MS,
      };
    }

    case "buzzWindowExpired": {
      if (state.phase !== "clue" || state.answeringPlayerId !== null)
        return state;
      // A buzz landing right on the horn still counts: if anyone is queued when
      // the window closes, resolve it in their favour rather than timing out.
      if (state.buzzQueue.length > 0)
        return reduce(state, { type: "resolveBuzz" });
      // Nobody rang in. Show the answer; scores are untouched.
      return {
        ...state,
        ...clocksOff,
        phase: "clueResolved",
        buzzersOpen: false,
        answerRevealed: true,
      };
    }

    case "judge": {
      if (state.phase !== "clue" || !state.answeringPlayerId) return state;
      const clue = activeClue(state);
      const player = findPlayer(state, state.answeringPlayerId);
      if (!clue || !player) return state;

      const stake = stakeFor(state, player.id);

      if (action.correct) {
        return {
          ...state,
          ...clocksOff,
          phase: "clueResolved",
          players: mapPlayer(state, player.id, (p) => ({
            ...p,
            score: p.score + stake,
          })),
          controlPlayerId: player.id,
          answeringPlayerId: null,
          buzzersOpen: false,
          answerRevealed: true,
        };
      }

      const docked = mapPlayer(state, player.id, (p) => ({
        ...p,
        score: p.score - stake,
      }));
      const lockedOut = [...state.lockedOutPlayerIds, player.id];

      // A missed Daily Double ends the clue - no one else was ever in for it.
      if (clue.dailyDouble) {
        return {
          ...state,
          ...clocksOff,
          phase: "clueResolved",
          players: docked,
          lockedOutPlayerIds: lockedOut,
          answeringPlayerId: null,
          answerRevealed: true,
        };
      }

      /*
       * Work down the queue this clue already has before reopening to the room.
       *
       * Several people usually ring in within a few tens of milliseconds of
       * each other, and only the fastest gets asked. If they miss, the person
       * who was a hair behind them has already earned the next go - making them
       * race again from a standing start against players who never buzzed at
       * all throws away the thing the buzz arbitration exists to measure.
       */
      const waiting = state.buzzQueue.filter(
        (entry) => !lockedOut.includes(entry.playerId),
      );
      const next = waiting[0];
      if (next) {
        return {
          ...state,
          ...clocksOff,
          players: docked,
          lockedOutPlayerIds: lockedOut,
          buzzQueue: waiting,
          answeringPlayerId: next.playerId,
          buzzersOpen: false,
          answerDueAt: (action.at ?? 0) + ANSWER_WINDOW_MS,
        };
      }

      // Nobody from the original race is left. Anyone who never rang in still
      // could - unless there is nobody like that either.
      const remaining = state.players.filter((p) => !lockedOut.includes(p.id));
      if (remaining.length === 0) {
        return {
          ...state,
          ...clocksOff,
          phase: "clueResolved",
          players: docked,
          lockedOutPlayerIds: lockedOut,
          answeringPlayerId: null,
          buzzersOpen: false,
          answerRevealed: true,
        };
      }

      // Back to a live board, but not instantly. Reopening the moment the host
      // rules against someone dropped the buzz-in straight on top of the
      // ruling, so the room heard neither cleanly. The same count-in as the
      // first opening gives the ruling air before anyone can ring in again.
      return {
        ...state,
        players: docked,
        lockedOutPlayerIds: lockedOut,
        answeringPlayerId: null,
        buzzQueue: [],
        buzzersOpen: false,
        buzzArming: true,
        buzzOpensAt: (action.at ?? 0) + BUZZ_ARM_MS,
        buzzClosesAt: null,
        answerDueAt: null,
      };
    }

    case "revealAnswer":
      if (state.phase !== "clue") return state;
      return {
        ...state,
        ...clocksOff,
        phase: "clueResolved",
        buzzersOpen: false,
        answeringPlayerId: null,
        answerRevealed: true,
      };

    case "backToBoard": {
      if (state.phase !== "clueResolved") return state;
      const played = state.activeClueId
        ? [...state.playedClueIds, state.activeClueId]
        : state.playedClueIds;

      /*
       * Getting your own pick wrong costs you the board.
       *
       * Control otherwise only moves on a correct answer, so a player who picks
       * a clue and misses it keeps picking - and a player on a cold streak can
       * hold the board for a whole column while everybody else watches. If the
       * holder rang in and was wrong, the next pick goes to somebody else,
       * drawn at random by the caller (`nextPickerId`), because there is no
       * fair way to derive it and no way to draw it in here without making this
       * file impure.
       *
       * A clue nobody rang in on is not a miss: control stays where it was.
       */
      const holder = state.controlPlayerId;
      const holderMissed =
        holder !== null && state.lockedOutPlayerIds.includes(holder);
      const drawn = action.nextPickerId;
      const drawnIsUsable =
        drawn !== undefined &&
        drawn !== holder &&
        state.players.some((player) => player.id === drawn);

      const next: GameState = {
        ...state,
        ...clueReset(),
        playedClueIds: played,
        phase: "board",
        controlPlayerId:
          holderMissed && drawnIsUsable ? drawn : state.controlPlayerId,
      };
      return isRoundComplete(next) ? { ...next, phase: "roundEnd" } : next;
    }

    case "nextRound": {
      if (state.phase !== "roundEnd" || !hasNextRound(state)) return state;
      return {
        ...state,
        ...clueReset(),
        phase: "categoryReveal",
        // The new board gets its own showcase, same as the first.
        categoryRevealIndex: 0,
        roundIndex: state.roundIndex + 1,
        playedClueIds: [],
        wagers: {},
        // Control carries into the new round with the returning champion of the
        // last one; the show gives it to the trailing player, but carrying over
        // is simpler to follow at a party and the host can override by picking.
      };
    }

    case "startFinal": {
      if (state.phase !== "roundEnd") return state;
      const field = [...state.players.filter(isFinalEligible)].sort(
        (a, b) => a.score - b.score || a.name.localeCompare(b.name),
      );
      // With nobody in the black there is no Final Jeopardy! to play.
      if (field.length === 0) return { ...state, phase: "podium" };
      return {
        ...state,
        ...clueReset(),
        phase: "finalWager",
        finalOrder: field.map((player) => player.id),
        wagers: {},
        finalResponses: {},
        finalRevealCount: 0,
      };
    }

    case "revealFinalClue":
      if (state.phase !== "finalWager") return state;
      // Every finalist must have locked in a wager before the clue is shown.
      if (
        finalists(state).some((player) => state.wagers[player.id] === undefined)
      )
        return state;
      // The clue and the think music start together, so the deadline is set
      // here rather than by the server's timer - every surface then counts down
      // against the same instant.
      return {
        ...state,
        phase: "finalClue",
        finalDueAt: (action.at ?? 0) + FINAL_THINK_MS,
      };

    case "submitFinalResponse": {
      if (state.phase !== "finalClue") return state;
      const player = findPlayer(state, action.playerId);
      if (!player || !isFinalEligible(player)) return state;
      return {
        ...state,
        finalResponses: {
          ...state.finalResponses,
          [action.playerId]: action.response,
        },
      };
    }

    case "beginFinalReveal":
      if (state.phase !== "finalClue") return state;
      // The clock is done the moment the reveal starts, whatever it said.
      return {
        ...state,
        phase: "finalReveal",
        finalRevealCount: 0,
        finalDueAt: null,
      };

    case "judgeFinal": {
      if (state.phase !== "finalReveal") return state;
      const order = finalRevealOrder(state);
      const player = order[state.finalRevealCount];
      if (!player) return state;

      const wager = state.wagers[player.id] ?? 0;
      const delta = action.correct ? wager : -wager;
      const revealed = state.finalRevealCount + 1;

      return {
        ...state,
        players: mapPlayer(state, player.id, (p) => ({
          ...p,
          score: p.score + delta,
        })),
        finalRevealCount: revealed,
        phase: revealed >= order.length ? "podium" : "finalReveal",
      };
    }

    case "resetGame":
      return {
        ...initialState(state.roomCode),
        game: state.game,
        players: state.players.map((player) => ({ ...player, score: 0 })),
      };

    default:
      return state;
  }
}
