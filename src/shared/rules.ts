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
/**
 * How long the player holding the board has to choose a square.
 *
 * The pick sits on a player's phone now, which means the night can stop dead
 * because somebody put theirs down. Twenty seconds is long enough to read six
 * categories and pick one without being rushed - the board moves between
 * players far more often now, so it is read fresh far more often too. Running
 * out
 * rolls the board on to somebody else (`passPick`) rather than choosing a
 * square for them, which would only leave the turn with a player who is not at
 * their phone and make the room wait on them twice.
 */
export const PICK_WINDOW_MS = 20_000;
/**
 * How long before the pick clock runs out that the room is warned.
 *
 * Five seconds is enough to react to and short enough that it is not simply a
 * second clock. The warning exists because losing a turn is the only thing in
 * the game that takes something away without the player doing anything, and
 * that must never arrive from nowhere.
 */
export const PICK_WARNING_MS = 5_000;

/**
 * How long the field has to place a wager.
 *
 * This was the one phase in the game with no clock on it at all. A written
 * round cannot start until every wager is in, so one player looking at their
 * drink stopped the night - and the only thing that ever unstuck it was a
 * 45-second grace that existed in auto mode alone. A clock everybody can see is
 * a better answer than a rescue nobody was told about: run it out and you are
 * wagered the minimum, which is the safe bet rather than a punishment.
 *
 * Final gets longer because there is more to weigh - it is the last decision of
 * the night and the arithmetic is the whole round. A Daily Double is one square
 * in the middle of a board and should not stop it for half a minute.
 */
export const DAILY_DOUBLE_WAGER_MS = 20_000;
export const FINAL_WAGER_MS = 30_000;

export function wagerWindowMs(phase: Phase): number {
  return phase === "finalWager" ? FINAL_WAGER_MS : DAILY_DOUBLE_WAGER_MS;
}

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
 *   - **The first two presses are always free.** A slip, a bounce, or one eager
 *     jab is an accident, not a strategy, and accidents cost nothing.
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
/**
 * Presses that cost nothing, however they are spaced.
 *
 * A finger slips. A phone is held tightly and the glass registers a tap nobody
 * meant. Somebody is excited and jabs the button twice. None of that is the
 * behaviour this exists to price, and charging for it produced the complaint
 * the whole design is meant to avoid: a player who did nothing deliberate
 * finding their buzzer held back and being unable to say why.
 *
 * So the first two presses are free outright, and the rate rule below only
 * starts from the third. Two is the number of accidents one person makes in a
 * two-second count-in; sustained hammering reaches double figures.
 */
export const EARLY_PRESS_FREE = 2;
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
  /** How many presses this count-in has seen, for the free allowance. */
  readonly presses: number;
}

export const NO_EARLY_PRESSES: EarlyPressTally = {
  penaltyMs: 0,
  lastPressAt: null,
  presses: 0,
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
  const presses = tally.presses + 1;
  const quiet = tally.lastPressAt === null ? Infinity : at - tally.lastPressAt;

  // Waited it out: this press is free, and one earlier step is handed back.
  if (quiet >= EARLY_PRESS_FORGIVE_MS) {
    return {
      presses,
      penaltyMs: Math.max(0, tally.penaltyMs - EARLY_PRESS_PENALTY_MS),
      lastPressAt: at,
    };
  }

  // Inside the allowance: an accident, and accidents are free however they land.
  if (presses <= EARLY_PRESS_FREE) {
    return { presses, penaltyMs: tally.penaltyMs, lastPressAt: at };
  }

  return {
    presses,
    penaltyMs: Math.min(
      MAX_EARLY_PENALTY_MS,
      tally.penaltyMs + EARLY_PRESS_PENALTY_MS,
    ),
    lastPressAt: at,
  };
}

/** The Final Jeopardy! think cue, and the thirty seconds it runs for. */
export const FINAL_THINK_MS = 30_000;

/**
 * How long a written round gets to write.
 *
 * Final gets its full thirty seconds - the think music is the clock, and the
 * round is the end of the night. A Daily Double is a clue in the middle of a
 * board, so it gets the same window any other clue gets: thirty seconds of
 * silence mid-round lands very differently from thirty seconds at the end.
 */
export function writingWindowMs(phase: Phase): number {
  return phase === "dailyDoubleClue" ? ANSWER_WINDOW_MS : FINAL_THINK_MS;
}

export type Phase =
  | "lobby"
  | "intro"
  | "categoryReveal"
  | "board"
  | "clue"
  /*
   * A Daily Double is a written round now, and runs the same four beats Final
   * Jeopardy! does: buy in, wager blind, write, reveal. The show gives it to
   * whoever uncovered the square alone; here anybody may buy in, which turns
   * the one clue nobody else could play into the one everybody plays at once.
   */
  | "dailyDoubleBuzz"
  | "dailyDoubleWager"
  | "dailyDoubleClue"
  | "dailyDoubleReveal"
  | "clueResolved"
  | "roundEnd"
  | "finalWager"
  | "finalClue"
  | "finalReveal"
  | "podium";

/** The phases where a field of players is wagering, writing, or being revealed. */
export function isWrittenPhase(phase: Phase): boolean {
  return (
    phase === "dailyDoubleBuzz" ||
    phase === "dailyDoubleWager" ||
    phase === "dailyDoubleClue" ||
    phase === "dailyDoubleReveal" ||
    phase === "finalWager" ||
    phase === "finalClue" ||
    phase === "finalReveal"
  );
}

/** The two phases where the field owes a blind wager. */
export function isWagerPhase(phase: Phase): boolean {
  return phase === "dailyDoubleWager" || phase === "finalWager";
}

/** The two phases where the field's responses are being turned over. */
export function isRevealPhase(phase: Phase): boolean {
  return phase === "dailyDoubleReveal" || phase === "finalReveal";
}

/** The two phases where the field is writing - or about to be. */
export function isWritingPhase(phase: Phase): boolean {
  return phase === "dailyDoubleClue" || phase === "finalClue";
}

/**
 * The clue is up and the host is reading it out; nobody may write yet.
 *
 * The beat exists because a written round used to put the question on screen
 * and start a 25-second clock in the same frame, so the host was reading over
 * the top of a countdown the room was already watching drain. Every other clue
 * in the game separates "here is the question" from "go" - that is what opening
 * the buzzers is - and this is the same separation for the rounds that are
 * written rather than rung in.
 *
 * Marked by the writing clock being absent rather than by a phase of its own:
 * the deadline is already the thing every surface reads to decide what to draw,
 * and a phase that differs only in whether a clock is running is two names for
 * one screen.
 */
export function isReadingWritten(state: {
  readonly phase: Phase;
  readonly finalDueAt: number | null;
}): boolean {
  return isWritingPhase(state.phase) && state.finalDueAt === null;
}

/** Which written round is on screen, for the surfaces that have to title it. */
export function writtenKind(phase: Phase): "dailyDouble" | "final" | null {
  if (phase.startsWith("dailyDouble")) return "dailyDouble";
  if (phase.startsWith("final")) return "final";
  return null;
}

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
   * When the player holding the board runs out of time to choose.
   *
   * Null whenever nobody holds it - the opening pick of a round is the host's,
   * and hurrying the host is not what this is for.
   */
  readonly pickDueAt: number | null;
  /**
   * When the field runs out of time to wager.
   *
   * Stamped by `armWagerClock` on arrival at a wager phase, the same way the
   * pick clock is - three actions can land on a wager and a transition that
   * forgets to set the deadline is a clock that silently never runs.
   */
  readonly wagerDueAt: number | null;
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
   * Who is playing the written round on screen, in reveal order.
   *
   * Frozen when the round begins, and it has to be: judging the trailing player
   * can drop them to $0, and a recomputed "who is eligible" list would drop
   * them out of their own reveal. Shared by Final Jeopardy! and the Daily
   * Double, which is the whole reason a Daily Double now needs it - it is the
   * set of players who bought in, and everyone else sits the clue out.
   */
  readonly writtenField: readonly string[];
  /** Players who have already answered this clue wrong and cannot buzz again. */
  readonly lockedOutPlayerIds: readonly string[];
  readonly answerRevealed: boolean;
  /**
   * Somebody answered the clue on screen correctly.
   *
   * The board is kept by *winning*, so this is what `backToBoard` reads to
   * decide whether the pick moves on. Derived rather than inferred from
   * `controlPlayerId`, which cannot tell "nobody was right" from "the holder
   * was right" - both leave it where it was.
   */
  readonly clueWon: boolean;
  /** Who picks the next clue: the last player to answer correctly. */
  readonly controlPlayerId: string | null;

  /** Daily Double and Final Jeopardy! wagers, by player id. */
  readonly wagers: Readonly<Record<string, number>>;
  /** What each player wrote, in whichever written round is on screen. */
  readonly writtenResponses: Readonly<Record<string, string>>;
  /**
   * How the host ruled on each written response, once it has been revealed.
   *
   * Kept rather than folded straight into the score, because the board has to
   * go on showing the tick or the cross beside a name after the spotlight has
   * moved on - the whole field stays on screen while the reveal walks it.
   */
  readonly writtenRulings: Readonly<Record<string, boolean>>;
  /**
   * How many written responses the host has revealed and ruled on.
   *
   * Doubles as the index of whoever is in the spotlight, so once it reaches the
   * size of the field there is nobody left to show - which is the beat where
   * the correct response finally goes up.
   */
  readonly revealCount: number;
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
    pickDueAt: null,
    wagerDueAt: null,
    finalDueAt: null,
    buzzQueue: [],
    answeringPlayerId: null,
    lockedOutPlayerIds: [],
    answerRevealed: false,
    clueWon: false,
    controlPlayerId: null,
    writtenField: [],
    wagers: {},
    writtenResponses: {},
    writtenRulings: {},
    revealCount: 0,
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

function hasNextRound(state: GameState): boolean {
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
 * Who is playing the written round on screen, in reveal order.
 *
 * Once a round has begun this is the frozen roster, so judging cannot change
 * the field mid-round. Before it begins - which only happens for Final, where
 * the host needs to see the field while setting wagers - it falls back to
 * whoever is currently in the black.
 *
 * The *phase* decides which of those two it is, not the length of the roster.
 * Using the length conflated "no field" with "no round yet": a Daily Double
 * whose only buyer-in was removed fell through to the fallback and quietly
 * enrolled everybody in the black, who were then wagered the minimum by the
 * wager clock and scored on a clue they had never been offered.
 */
export function fieldPlayers(state: GameState): readonly Player[] {
  if (state.writtenField.length > 0) {
    return state.writtenField
      .map((id) => findPlayer(state, id))
      .filter((player): player is Player => player !== null);
  }
  // Frozen, and now empty. A round with nobody in it has nobody in it.
  if (isWrittenPhase(state.phase)) return [];
  return state.players.filter(isFinalEligible);
}

/** Responses are revealed lowest score first, the way the show builds tension. */
export function revealOrder(state: GameState): readonly Player[] {
  if (state.writtenField.length > 0) return fieldPlayers(state);
  return [...fieldPlayers(state)].sort(
    (a, b) => a.score - b.score || a.name.localeCompare(b.name),
  );
}

/** Lowest score first, ties by name - how a field is frozen into reveal order. */
function byScoreThenName(a: Player, b: Player): number {
  return a.score - b.score || a.name.localeCompare(b.name);
}

/** Everybody in the written round has locked something in. */
function allSubmitted(
  state: GameState,
  values: Readonly<Record<string, unknown>>,
): boolean {
  const field = fieldPlayers(state);
  return field.length > 0 && field.every((p) => values[p.id] !== undefined);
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
  | { type: "removePlayer"; playerId: string; at?: number }
  | { type: "setConnected"; playerId: string; connected: boolean }
  | { type: "renamePlayer"; playerId: string; name: string }
  | { type: "adjustScore"; playerId: string; delta: number }
  /** `firstPickerId` is drawn at random by the server - see the reducer. */
  | { type: "startGame"; firstPickerId?: string }
  | { type: "advanceIntro"; at?: number }
  /** Jump straight to a live board, skipping the rest of the showcase. */
  | { type: "skipReveal"; at?: number }
  | { type: "pickClue"; clueId: string; at?: number }
  | { type: "submitWager"; playerId: string; amount: number; at?: number }
  // `at` is the server's clock at dispatch. It's passed in rather than read so
  // this file stays pure and the tests stay deterministic; it defaults to 0.
  | { type: "openBuzzers"; at?: number }
  | { type: "openBuzzersNow"; at?: number }
  | { type: "buzz"; playerId: string; offsetMs: number; at?: number }
  | { type: "resolveBuzz"; at?: number }
  | { type: "buzzWindowExpired"; at?: number }
  | { type: "judge"; correct: boolean; at?: number }
  | { type: "revealAnswer" }
  /**
   * `nextPickerId` is drawn at random by the server, and used only if whoever
   * held the board got their own pick wrong - see the reducer.
   */
  | { type: "backToBoard"; nextPickerId?: string; at?: number }
  /**
   * The board moves on because whoever held it ran the clock out.
   *
   * `nextPickerId` is drawn by the server, like every other die roll here.
   */
  | { type: "passPick"; nextPickerId: string; at?: number }
  | { type: "nextRound"; at?: number }
  | { type: "startFinal"; at?: number }
  // --- Written rounds: Final Jeopardy!, and a Daily Double -------------------
  /** Stop taking buy-ins on a Daily Double and freeze the field. */
  | { type: "closeBuyIn"; at?: number }
  /** The wager clock ran out: whoever is missing is bet the minimum. */
  | { type: "wagerWindowExpired"; at?: number }
  | { type: "submitWrittenResponse"; playerId: string; response: string }
  /** Put the clue up for the host to read. No clock yet - see `startWriting`. */
  | { type: "revealWrittenClue"; at?: number }
  /** The host has finished reading it out. Now the writing clock runs. */
  | { type: "startWriting"; at?: number }
  | { type: "beginWrittenReveal"; at?: number }
  | { type: "judgeWritten"; correct: boolean }
  /** Leave the last reveal - where the correct response is showing - and move on. */
  | { type: "finishWrittenReveal"; nextPickerId?: string; at?: number }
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
  | "clueWon"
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
    clueWon: false,
  };
}

/** Clear everything scoped to one written round. */
function writtenReset(): Pick<
  GameState,
  | "writtenField"
  | "writtenResponses"
  | "writtenRulings"
  | "revealCount"
  | "wagers"
> {
  return {
    writtenField: [],
    writtenResponses: {},
    writtenRulings: {},
    revealCount: 0,
    wagers: {},
  };
}

/** Drop one key from a record, without mutating it. */
function without<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

/**
 * Take a player out of the game, and out of every index that points at them.
 *
 * Removal is deliberate - a phone that merely drops off keeps its seat through
 * `setConnected` - so this is the host taking somebody out, or test mode being
 * switched off with bots mid-clue. Either way the room has to be left in a
 * state it can be played out of, and that is more than filtering one array:
 * the leaver can be holding the board, on the hook for an answer, sitting in
 * the buzz queue, in a written round's frozen field, or in the middle of that
 * round's reveal.
 *
 * Every one of those was a live defect. The reveal one is the nastiest: the
 * spotlight is `revealOrder[revealCount]`, and `revealOrder` is *derived*, so
 * removing somebody earlier in the order shifted the list under the cursor and
 * the next player was silently never shown, never ruled on and never scored.
 */
function removePlayer(
  state: GameState,
  playerId: string,
  at: number,
): GameState {
  if (!findPlayer(state, playerId)) return state;

  const fieldIndex = revealOrder(state).findIndex(
    (player) => player.id === playerId,
  );

  const base: GameState = {
    ...state,
    players: state.players.filter((player) => player.id !== playerId),
    buzzQueue: state.buzzQueue.filter((entry) => entry.playerId !== playerId),
    lockedOutPlayerIds: state.lockedOutPlayerIds.filter(
      (id) => id !== playerId,
    ),
    writtenField: state.writtenField.filter((id) => id !== playerId),
    wagers: without(state.wagers, playerId),
    writtenResponses: without(state.writtenResponses, playerId),
    writtenRulings: without(state.writtenRulings, playerId),
    controlPlayerId:
      state.controlPlayerId === playerId ? null : state.controlPlayerId,
    // Nobody holds the board, so nothing is counting down on it. `armPickClock`
    // only stamps on *arrival*, so it would leave this one running.
    pickDueAt: state.controlPlayerId === playerId ? null : state.pickDueAt,
    /*
     * Keep the reveal cursor pointing at the same player it was pointing at.
     *
     * Only a removal from *behind* the cursor shifts the list; one from ahead
     * of it changes nothing that has already been shown.
     */
    revealCount:
      fieldIndex !== -1 && fieldIndex < state.revealCount
        ? state.revealCount - 1
        : state.revealCount,
  };

  // A written round with nobody left in it cannot be played out. Final has
  // nothing further to do; a Daily Double hands the board back the usual way.
  if (isWrittenPhase(base.phase) && base.writtenField.length === 0) {
    return writtenKind(base.phase) === "final"
      ? { ...base, ...clocksOff, phase: "podium" }
      : {
          ...base,
          ...clocksOff,
          ...writtenReset(),
          phase: "clueResolved",
          answerRevealed: true,
        };
  }

  if (state.answeringPlayerId !== playerId) return base;

  /*
   * They were on the hook. The clue goes to whoever is next in the queue, the
   * same way a wrong answer hands it on - minus the penalty, since leaving is
   * not a wrong answer.
   *
   * Left as it was, this nulled `answeringPlayerId` and stopped: the answer
   * clock kept running with nobody on it, `judge` became a no-op, the queued
   * player who should have inherited the clue never did, and auto mode had no
   * step for a live clue - so the room simply stopped.
   */
  const next = base.buzzQueue[0];
  if (next) {
    return {
      ...base,
      answeringPlayerId: next.playerId,
      buzzersOpen: false,
      buzzArming: false,
      buzzOpensAt: null,
      buzzClosesAt: null,
      answerDueAt: at + ANSWER_WINDOW_MS,
    };
  }

  // Nobody left to hand it to. Show the answer and let the room move on.
  return {
    ...base,
    ...clocksOff,
    phase: "clueResolved",
    answeringPlayerId: null,
    buzzersOpen: false,
    answerRevealed: true,
  };
}

/**
 * Freeze a Daily Double's field and move on to the wagers.
 *
 * Sorted lowest score first here, once, so the reveal builds the same way
 * Final's does rather than following the order thumbs landed in.
 */
function closeBuyIn(state: GameState): GameState {
  const field = [...fieldPlayers(state)].sort(byScoreThenName);
  return {
    ...state,
    ...clocksOff,
    phase: "dailyDoubleWager",
    buzzersOpen: false,
    writtenField: field.map((player) => player.id),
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
  const after = applyAction(state, action);
  return armWagerClock(state, armPickClock(state, after, action), action);
}

/** The server's clock at dispatch, or 0 in a test that did not care. */
function clockOf(action: Action): number {
  return "at" in action ? (action.at ?? 0) : 0;
}

/**
 * Keep the wager clock in step with the phase, in one place.
 *
 * Exactly the shape `armPickClock` uses, and for the same reason: a Daily
 * Double reaches its wagers from three different actions (the last buy-in, the
 * host closing the window, the window expiring) and Final reaches its own from
 * a fourth. Stamping inside the switch means four places to forget.
 */
function armWagerClock(
  before: GameState,
  after: GameState,
  action: Action,
): GameState {
  if (after === before) return after;

  if (isWagerPhase(after.phase)) {
    // Only on arrival. Re-stamping would hand the room a fresh window every
    // time somebody else's wager landed.
    if (isWagerPhase(before.phase)) return after;
    return {
      ...after,
      wagerDueAt: clockOf(action) + wagerWindowMs(after.phase),
    };
  }

  return after.wagerDueAt === null ? after : { ...after, wagerDueAt: null };
}

/**
 * Keep the pick clock in step with the phase, in one place.
 *
 * Wrapped around the switch rather than written into it because three different
 * actions can land on a live board and a fourth will be added one day. A
 * deadline that one transition forgets to set is a clock that silently does not
 * run, which is worse than not having one.
 */
function armPickClock(
  before: GameState,
  after: GameState,
  action: Action,
): GameState {
  if (after === before) return after;

  if (after.phase === "board") {
    // Only stamp on arrival: re-stamping on every action while the board is up
    // would hand a player a fresh ten seconds every time anybody's score
    // changed underneath them.
    if (before.phase === "board") return after;
    return {
      ...after,
      pickDueAt:
        after.controlPlayerId === null
          ? null
          : clockOf(action) + PICK_WINDOW_MS,
    };
  }

  return after.pickDueAt === null ? after : { ...after, pickDueAt: null };
}

function applyAction(state: GameState, action: Action): GameState {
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
      return removePlayer(state, action.playerId, clockOf(action));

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

      /*
       * A Daily Double opens for buy-ins rather than going straight to a wager.
       *
       * The show hands it to whoever uncovered the square and nobody else gets
       * to play, which on a night with five people at a table means four of
       * them watch. Here the buzzers open as an *opt-in* - press to be in, and
       * everyone who is in wagers blind and writes an answer, exactly as they
       * would in Final.
       *
       * Whoever picked is in automatically. They found it, and making somebody
       * race for their own Daily Double is the sort of rule that ends an
       * evening. With nobody in control yet - the first pick of a round - the
       * host has picked on someone's behalf and that player is the one seeded.
       */
      if (clue.dailyDouble) {
        const picker = state.controlPlayerId ?? state.players[0]?.id ?? null;
        return {
          ...state,
          ...clueReset(),
          ...writtenReset(),
          phase: "dailyDoubleBuzz",
          activeClueId: clue.id,
          /*
           * The same three-count every other clue gets.
           *
           * Not because the buy-in is a race - it is not, and there is still no
           * grace window and no winner - but because a player looking at their
           * drink should not miss the one chance to be in it. The count-in is
           * how the room is told to decide *now*, and the ten seconds after it
           * are the same ten seconds a buzz window always is.
           */
          buzzArming: true,
          buzzersOpen: false,
          buzzOpensAt: (action.at ?? 0) + BUZZ_ARM_MS,
          writtenField: picker ? [picker] : [],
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
        // Only the players who bought in are wagering, and each is bounded by
        // their *own* score - the same rule Final uses, and the reason the
        // wager has to be taken before anybody sees the clue.
        if (!state.writtenField.includes(action.playerId)) return state;

        const { min, max } = dailyDoubleWagerBounds(
          player.score,
          round.topValue,
        );

        return {
          ...state,
          wagers: {
            ...state.wagers,
            [action.playerId]: clamp(Math.round(action.amount), min, max),
          },
        };
      }

      if (state.phase === "finalWager") {
        /*
         * The field is whatever was frozen when the round began.
         *
         * Not "whoever is in the black right now": a host correction after
         * `startFinal` could drop somebody to zero, and this then refused their
         * wager while their phone went on showing the panel and the button.
         * They tapped it, nothing happened, and nothing said why - until the
         * clock ran out and bet nothing for them. The Daily Double already
         * checks the frozen field; Final was the odd one out.
         */
        if (!state.writtenField.includes(action.playerId)) return state;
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
      // Both kinds of count-in end here: a clue's race, and a Daily Double's
      // buy-in. They differ in what a press *means*, not in how they open.
      if (state.phase !== "clue" && state.phase !== "dailyDoubleBuzz")
        return state;
      if (!state.buzzArming) return state;
      return {
        ...state,
        buzzArming: false,
        buzzersOpen: true,
        buzzOpensAt: null,
        buzzClosesAt: (action.at ?? 0) + BUZZ_WINDOW_MS,
      };
    }

    case "buzz": {
      /*
       * On a Daily Double the buzzer buys you in rather than winning you the
       * clue. There is no race to arbitrate and nobody to beat, so the press
       * goes straight into the field: no queue, no grace window, no winner.
       * Pressing twice is not an error - you are simply already in.
       */
      if (state.phase === "dailyDoubleBuzz") {
        if (!state.buzzersOpen) return state;
        if (!findPlayer(state, action.playerId)) return state;
        if (state.writtenField.includes(action.playerId)) return state;
        const joined: GameState = {
          ...state,
          writtenField: [...state.writtenField, action.playerId],
        };
        // Everybody is in, so the rest of the window is dead time. Close it now
        // rather than making a room that has already decided watch a bar drain.
        return joined.writtenField.length >= joined.players.length
          ? closeBuyIn(joined)
          : joined;
      }

      /*
       * Late presses join the back of the queue rather than being dropped.
       *
       * The winner is still decided by `resolveBuzz` off the first 150ms, and
       * nothing here can steal a clue from whoever won it. What this fixes is
       * everything the queue was *already* supposed to do: a miss hands the
       * clue to the next player in line rather than reopening the buzzers, and
       * the race strip on the board shows the whole field rather than one name.
       *
       * Both were quietly dead. Human reaction spread is far wider than the
       * grace window, so once the winner was picked every other press was
       * discarded and the queue was almost always one player long - which made
       * the strip look broken and turned every miss into a reopened clue.
       */
      if (state.phase !== "clue") return state;
      if (!state.buzzersOpen && state.answeringPlayerId === null) return state;
      if (state.answerRevealed) return state;
      if (state.lockedOutPlayerIds.includes(action.playerId)) return state;
      if (state.buzzQueue.some((entry) => entry.playerId === action.playerId))
        return state;
      if (!findPlayer(state, action.playerId)) return state;

      // Only queue here - do NOT pick a winner yet. Packets from a phone on
      // weak wifi arrive late even when its owner pressed first, so the server
      // collects for a short grace window (BUZZ_GRACE_MS) and then dispatches
      // `resolveBuzz`. Ranking by arrival order would hand the game to whoever
      // has the best signal.
      const entry = { playerId: action.playerId, offsetMs: action.offsetMs };

      /*
       * Sorted only while the race is still being arbitrated.
       *
       * Inside the grace window the queue is ranked by press time, which is the
       * whole point - a slow packet must not cost somebody the clue. Once a
       * winner exists, a press joins the *back*: the race is settled, and a
       * late arrival claiming a small offset would otherwise sort itself to the
       * head and be drawn as the winner on the board's race strip while
       * somebody else was visibly answering. It would also jump the genuine
       * runner-up in the handoff queue, which is worth cheating for.
       */
      if (state.answeringPlayerId !== null)
        return { ...state, buzzQueue: [...state.buzzQueue, entry] };

      return {
        ...state,
        buzzQueue: [...state.buzzQueue, entry].sort(
          (a, b) => a.offsetMs - b.offsetMs,
        ),
      };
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

    case "closeBuyIn":
    case "buzzWindowExpired": {
      if (state.phase === "dailyDoubleBuzz") return closeBuyIn(state);
      if (action.type === "closeBuyIn") return state;

      if (state.phase !== "clue" || state.answeringPlayerId !== null)
        return state;
      /*
       * A buzz landing right on the horn still counts: if anyone is queued when
       * the window closes, resolve it in their favour rather than timing out.
       *
       * `at` has to be forwarded. Every deadline in this file is stamped from
       * the action's clock, so an inner action without one sets its deadline at
       * `0 + window` - which is 1970, already expired. Here that handed the
       * player who rang in on the horn an answer clock that had run out before
       * they were told it was their turn.
       */
      if (state.buzzQueue.length > 0)
        return reduce(state, { type: "resolveBuzz", at: clockOf(action) });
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
          clueWon: true,
        };
      }

      const docked = mapPlayer(state, player.id, (p) => ({
        ...p,
        score: p.score - stake,
      }));
      const lockedOut = [...state.lockedOutPlayerIds, player.id];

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
       * The board is held by winning, and only by winning.
       *
       * A correct answer takes it - `judge` has already moved
       * `controlPlayerId` to whoever was right, so they simply keep it and pick
       * again. Everything else hands it to somebody new, drawn at random by the
       * caller (`nextPickerId`), because there is no fair way to derive it and
       * no way to draw it in here without making this file impure.
       *
       * "Everything else" is deliberately broad: the holder missing it, another
       * player missing it, and nobody ringing in at all. It used to be only the
       * first of those, so a clue the room drew a blank on left the board with
       * whoever happened to have picked it - and a player who picked badly
       * could sit on it for a whole column while everybody watched. Passing it
       * on is also the only thing that gives a quiet table a reason to buzz.
       */
      const holder = state.controlPlayerId;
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
          !state.clueWon && drawnIsUsable ? drawn : state.controlPlayerId,
      };
      return isRoundComplete(next) ? { ...next, phase: "roundEnd" } : next;
    }

    case "passPick": {
      if (state.phase !== "board") return state;
      if (action.nextPickerId === state.controlPlayerId) return state;
      if (!findPlayer(state, action.nextPickerId)) return state;
      /*
       * Skipped, not picked for.
       *
       * The alternative - choosing a square on their behalf - keeps the turn
       * with somebody who is not at their phone, and the room then waits again
       * on the same person to answer it. Rolling on gets the night moving and
       * the board comes back round soon enough.
       *
       * The clock is restamped here rather than by `armPickClock`, which only
       * fires on arriving at a board: this never leaves one.
       */
      return {
        ...state,
        controlPlayerId: action.nextPickerId,
        pickDueAt: (action.at ?? 0) + PICK_WINDOW_MS,
      };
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
        ...writtenReset(),
        phase: "finalWager",
        writtenField: field.map((player) => player.id),
      };
    }

    /*
     * From here on, Final Jeopardy! and a Daily Double are the same round and
     * run on the same four actions. Only the phase names differ, and only
     * because the surfaces need to know which one to title.
     */
    case "revealWrittenClue": {
      const isFinal = state.phase === "finalWager";
      if (!isFinal && state.phase !== "dailyDoubleWager") return state;
      // Nobody sees the clue until every wager is in. That is what makes the
      // wager a real bet rather than a reaction to the question.
      if (!allSubmitted(state, state.wagers)) return state;
      /*
       * The clue goes up with no clock on it.
       *
       * The host has a question to read out and the room has not heard it yet,
       * so starting the writing window here meant reading aloud over a bar the
       * room was already watching drain. `startWriting` is the "go" - the same
       * split every buzzed clue already has between showing the question and
       * opening the buzzers, and the host owns it in both modes for the same
       * reason: only they know when they have finished the sentence.
       */
      return {
        ...state,
        phase: isFinal ? "finalClue" : "dailyDoubleClue",
        finalDueAt: null,
      };
    }

    case "startWriting": {
      if (!isWritingPhase(state.phase)) return state;
      // Already running. A second press is not an error, it is just late.
      if (state.finalDueAt !== null) return state;
      return {
        ...state,
        finalDueAt: clockOf(action) + writingWindowMs(state.phase),
      };
    }

    case "wagerWindowExpired": {
      if (!isWagerPhase(state.phase)) return state;
      const round = currentRound(state);
      /*
       * Whoever is holding the room up is bet the minimum.
       *
       * The least you could have bet is a bad outcome and deliberately so - it
       * is still a better one than a night that cannot start. It is also never
       * a surprise: the same clock has been counting down on the board and in
       * their hand for the whole window.
       */
      const wagers = { ...state.wagers };
      for (const player of fieldPlayers(state)) {
        if (wagers[player.id] !== undefined) continue;
        wagers[player.id] =
          state.phase === "finalWager"
            ? finalWagerBounds(player.score).min
            : dailyDoubleWagerBounds(player.score, round?.topValue ?? 0).min;
      }
      return { ...state, wagers };
    }

    case "submitWrittenResponse": {
      if (!isWritingPhase(state.phase)) return state;
      // Still being read out. Nothing may land yet - the last response starts
      // the reveal, so one early submission would cut the host off mid-clue.
      if (isReadingWritten(state)) return state;
      // Only the field writes. On a Daily Double that is whoever bought in; in
      // Final it is whoever was in the black when the round was frozen.
      if (!state.writtenField.includes(action.playerId)) return state;
      const answered: GameState = {
        ...state,
        writtenResponses: {
          ...state.writtenResponses,
          [action.playerId]: action.response,
        },
      };
      // The last response is in, so the clock has nothing left to count and the
      // think music has nothing left to think about. Straight to the reveal.
      return allSubmitted(answered, answered.writtenResponses)
        ? reduce(answered, { type: "beginWrittenReveal", at: clockOf(action) })
        : answered;
    }

    case "beginWrittenReveal": {
      const isFinal = state.phase === "finalClue";
      if (!isFinal && state.phase !== "dailyDoubleClue") return state;
      // The clock is done the moment the reveal starts, whatever it said.
      return {
        ...state,
        phase: isFinal ? "finalReveal" : "dailyDoubleReveal",
        revealCount: 0,
        finalDueAt: null,
      };
    }

    case "judgeWritten": {
      if (state.phase !== "finalReveal" && state.phase !== "dailyDoubleReveal")
        return state;
      const order = revealOrder(state);
      const player = order[state.revealCount];
      // Past the end of the field: the correct response is on screen and there
      // is nobody left to rule on. `finishWrittenReveal` is what leaves here.
      if (!player) return state;

      const wager = state.wagers[player.id] ?? 0;
      const delta = action.correct ? wager : -wager;

      return {
        ...state,
        players: mapPlayer(state, player.id, (p) => ({
          ...p,
          score: p.score + delta,
        })),
        writtenRulings: {
          ...state.writtenRulings,
          [player.id]: action.correct,
        },
        // Deliberately allowed to run one past the last player. That final
        // state - everyone ruled on, nobody spotlit - is the beat where the
        // board puts up the correct response, and it is the whole reason the
        // reveal no longer jumps straight to the podium.
        revealCount: state.revealCount + 1,
      };
    }

    case "finishWrittenReveal": {
      const isFinal = state.phase === "finalReveal";
      if (!isFinal && state.phase !== "dailyDoubleReveal") return state;
      // Not until every response has been ruled on.
      if (state.revealCount < revealOrder(state).length) return state;

      if (isFinal) return { ...state, phase: "podium" };

      /*
       * A Daily Double rejoins the ordinary run of play.
       *
       * Control goes to somebody who got it right, preferring whoever picked
       * the square - they found it, so a correct answer keeps their board. If
       * the picker missed it, the board goes to the first correct player in
       * reveal order, which is the lowest score of those who were right.
       *
       * Everyone who missed is marked locked out, which is not for this clue -
       * it is over - but so that `backToBoard` sees a holder who got their own
       * pick wrong and draws somebody new. That rule already exists and this
       * round should not be an exception to it.
       */
      const field = revealOrder(state);
      const correct = field.filter((p) => state.writtenRulings[p.id] === true);
      const keeper =
        correct.find((p) => p.id === state.controlPlayerId) ?? correct[0];
      const missed = field
        .filter((p) => state.writtenRulings[p.id] !== true)
        .map((p) => p.id);

      const resolved: GameState = {
        ...state,
        ...clocksOff,
        phase: "clueResolved",
        answerRevealed: true,
        // Somebody wagered and was right, so the board is theirs to keep. With
        // nobody right it passes on, exactly as an ordinary clue does.
        clueWon: correct.length > 0,
        lockedOutPlayerIds: [
          ...new Set([...state.lockedOutPlayerIds, ...missed]),
        ],
        ...(keeper ? { controlPlayerId: keeper.id } : {}),
      };

      /*
       * Straight back to the board, in one step.
       *
       * The reveal beat has just shown the correct response to the whole room,
       * so stopping at `clueResolved` would put the same answer on a second
       * screen and ask the host to click past it. Delegating rather than
       * duplicating means the clue is marked played and the "you lose the board
       * on your own pick" draw still happens, by the one rule that owns them.
       */
      /*
       * And the round itself is packed away.
       *
       * `backToBoard` runs `clueReset()`, which clears the clue - but not the
       * written round hung off it. Without this the finished Daily Double's
       * field, wagers, responses and rulings stayed in state for the rest of
       * the board: the cockpit reported every player as having wagered and
       * responded on every ordinary clue after it, phones kept `inWrittenRound`
       * and their old answer, and `fieldPlayers` - which reads a non-empty
       * `writtenField` as "a round is in progress" - would have handed Final
       * Jeopardy! the stale buy-in list instead of whoever was in the black.
       */
      return reduce(
        { ...resolved, ...writtenReset() },
        {
          type: "backToBoard",
          at: clockOf(action),
          ...(action.nextPickerId !== undefined
            ? { nextPickerId: action.nextPickerId }
            : {}),
        },
      );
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
