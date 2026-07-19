/**
 * Per-surface projections of the game state.
 *
 * The server holds answers for every clue in the game. Sending that blob to
 * every connected client would put the answer key in the DOM of the phone
 * sitting in a player's hand - so each surface gets only what it needs:
 *
 *   host  - everything, including answers, always.
 *   board - the board and the live clue; the answer only once it's revealed.
 *   buzz  - no clue text at all except Final Jeopardy!, and never an answer.
 */

import type { Surface } from "./protocol.js";
import {
  activeClue,
  currentRound,
  dailyDoubleWagerBounds,
  finalRevealOrder,
  finalWagerBounds,
  isFinalEligible,
  type GameState,
  type Phase,
  type Player,
} from "./rules.js";

export interface PlayerView {
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly connected: boolean;
  readonly kind: "phone" | "keyboard";
  readonly key?: string;
  readonly colorIndex: number;
  /** A simulated player, driven by the server's test mode. */
  readonly isBot?: boolean;
  readonly hasControl: boolean;
  readonly isAnswering: boolean;
  readonly lockedOut: boolean;
  /** Milliseconds behind the player who rang in first, or null if they didn't. */
  readonly buzzDeltaMs: number | null;
  /** Present on the host's view only, once wagers are locked in. */
  readonly wager?: number;
  readonly hasWagered?: boolean;
  readonly finalResponse?: string;
  readonly hasResponded?: boolean;
  readonly isFinalist?: boolean;
}

export interface TileView {
  readonly id: string;
  readonly value: number;
  readonly played: boolean;
  /** Host only - so the minimap can warn where the Daily Doubles are hiding. */
  readonly dailyDouble?: boolean;
  readonly clue?: string;
  readonly answer?: string;
}

export interface BoardView {
  readonly roundName: string;
  readonly categories: readonly {
    readonly name: string;
    readonly tiles: readonly TileView[];
  }[];
}

export interface ClueView {
  readonly id: string;
  readonly category: string;
  readonly value: number;
  readonly dailyDouble: boolean;
  readonly text: string;
  readonly image?: string;
  readonly audio?: string;
  /** Withheld until the host reveals it, and never sent to phones. */
  readonly answer?: string;
  /** Grid position, so the board can zoom the clue out of its own tile. */
  readonly categoryIndex: number;
  readonly rowIndex: number;
}

export interface FinalView {
  readonly category: string;
  /** Only present once the clue is on screen. */
  readonly text?: string;
  readonly answer?: string;
  readonly image?: string;
  readonly audio?: string;
  readonly revealCount: number;
  readonly revealOrder: readonly string[];
  /** Whoever is being revealed right now, during `finalReveal`. */
  readonly spotlightPlayerId: string | null;
}

export interface MeView {
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly colorIndex: number;
  readonly canBuzz: boolean;
  readonly isAnswering: boolean;
  readonly lockedOut: boolean;
  readonly hasControl: boolean;
  /** Somebody else got in first - the phone says who, so nobody is guessing. */
  readonly beatenBy: string | null;
  /** Set when this player owes a wager right now. */
  readonly wagerPrompt?: {
    readonly min: number;
    readonly max: number;
    readonly label: string;
  };
  readonly wager?: number;
  readonly finalResponse?: string;
  readonly isFinalist: boolean;
  readonly awaitingFinalResponse: boolean;
}

export interface ClientView {
  readonly surface: Surface;
  readonly phase: Phase;
  readonly roomCode: string;
  readonly joinUrl: string;
  readonly title: string | null;
  readonly hasGame: boolean;
  /** How many more fresh games the question bank can still deal. Host only. */
  readonly bankGamesLeft?: number;
  /** Whether those games come from fact-checked questions only. Host only. */
  readonly bankVerifiedOnly?: boolean;
  readonly roundIndex: number;
  readonly roundCount: number;
  /** Which category the opening showcase is on, during `categoryReveal`. */
  readonly categoryRevealIndex: number;
  /** The room is full of simulated players. Shown so nobody mistakes it for a game. */
  readonly testMode: boolean;
  readonly players: readonly PlayerView[];
  readonly board: BoardView | null;
  readonly clue: ClueView | null;
  readonly buzzersOpen: boolean;
  /** The host has called for buzzers; they go live at `buzzOpensAt`. */
  readonly buzzArming: boolean;
  /**
   * Deadlines on the server's clock. Clients subtract their own measured offset
   * and count down locally, so the number ticks smoothly at 60fps without the
   * server having to push a frame per tick.
   */
  readonly buzzOpensAt: number | null;
  readonly buzzClosesAt: number | null;
  readonly answerDueAt: number | null;
  readonly final: FinalView | null;
  readonly me: MeView | null;
}

function buzzDeltas(state: GameState): Map<string, number> {
  const deltas = new Map<string, number>();
  const first = state.buzzQueue[0];
  if (!first) return deltas;
  for (const entry of state.buzzQueue) {
    deltas.set(entry.playerId, entry.offsetMs - first.offsetMs);
  }
  return deltas;
}

function projectPlayer(
  state: GameState,
  player: Player,
  deltas: Map<string, number>,
  includePrivate: boolean,
  isBot: boolean,
): PlayerView {
  const base: PlayerView = {
    id: player.id,
    name: player.name,
    score: player.score,
    connected: player.connected,
    kind: player.kind,
    ...(player.key ? { key: player.key } : {}),
    colorIndex: player.colorIndex,
    ...(isBot ? { isBot: true } : {}),
    hasControl: state.controlPlayerId === player.id,
    isAnswering: state.answeringPlayerId === player.id,
    lockedOut: state.lockedOutPlayerIds.includes(player.id),
    buzzDeltaMs: deltas.get(player.id) ?? null,
  };

  // Whether someone has *submitted* is public - it's the "waiting on Priya"
  // signal the room needs. What they submitted is not, until the reveal.
  const hasWagered = state.wagers[player.id] !== undefined;
  const hasResponded = state.finalResponses[player.id] !== undefined;

  if (!includePrivate) {
    return {
      ...base,
      hasWagered,
      hasResponded,
      isFinalist: isFinalEligible(player),
    };
  }

  return {
    ...base,
    hasWagered,
    hasResponded,
    isFinalist: isFinalEligible(player),
    ...(state.wagers[player.id] !== undefined
      ? { wager: state.wagers[player.id] }
      : {}),
    ...(state.finalResponses[player.id] !== undefined
      ? { finalResponse: state.finalResponses[player.id] }
      : {}),
  };
}

function projectBoard(state: GameState, surface: Surface): BoardView | null {
  const round = currentRound(state);
  if (!round) return null;
  const isHost = surface === "host";

  return {
    roundName: round.name,
    categories: round.categories.map((category) => ({
      name: category.name,
      tiles: category.clues.map(
        (clue): TileView => ({
          id: clue.id,
          value: clue.value,
          played: state.playedClueIds.includes(clue.id),
          ...(isHost
            ? {
                dailyDouble: clue.dailyDouble,
                clue: clue.clue,
                answer: clue.answer,
              }
            : {}),
        }),
      ),
    })),
  };
}

function projectClue(state: GameState, surface: Surface): ClueView | null {
  const clue = activeClue(state);
  if (!clue) return null;
  const round = currentRound(state);
  const category = round?.categories[clue.categoryIndex];

  // Phones get the shape of the clue but never its text - the clue is on the
  // big screen, and a phone that knows the clue early is a phone that cheats.
  const wagering = state.phase === "dailyDoubleWager";
  const showText = surface === "host" || (surface === "board" && !wagering);
  const showAnswer =
    surface === "host" || (surface === "board" && state.answerRevealed);

  return {
    id: clue.id,
    category: category?.name ?? "",
    value: clue.value,
    dailyDouble: clue.dailyDouble,
    text: showText ? clue.clue : "",
    ...(showText && clue.image ? { image: clue.image } : {}),
    ...(showText && clue.audio ? { audio: clue.audio } : {}),
    ...(showAnswer ? { answer: clue.answer } : {}),
    categoryIndex: clue.categoryIndex,
    rowIndex: clue.rowIndex,
  };
}

const FINAL_PHASES = new Set<Phase>([
  "finalWager",
  "finalClue",
  "finalReveal",
  "podium",
]);

function projectFinal(state: GameState, surface: Surface): FinalView | null {
  if (!state.game || !FINAL_PHASES.has(state.phase)) return null;
  const final = state.game.final;
  const order = finalRevealOrder(state);

  // The clue itself appears on phones too - players type their response there,
  // and glancing between a phone and a screen 30 seconds is a bad 30 seconds.
  const showText =
    surface === "host" ||
    (state.phase !== "finalWager" &&
      (surface === "board" || surface === "buzz"));
  const showAnswer =
    surface === "host" ||
    (surface === "board" &&
      state.phase !== "finalClue" &&
      state.phase !== "finalWager");

  return {
    category: final.category,
    ...(showText ? { text: final.clue } : {}),
    ...(showAnswer ? { answer: final.answer } : {}),
    ...(showText && final.image ? { image: final.image } : {}),
    ...(showText && final.audio ? { audio: final.audio } : {}),
    revealCount: state.finalRevealCount,
    revealOrder: order.map((player) => player.id),
    spotlightPlayerId:
      state.phase === "finalReveal"
        ? (order[state.finalRevealCount]?.id ?? null)
        : null,
  };
}

function projectMe(state: GameState, playerId: string | null): MeView | null {
  if (!playerId) return null;
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return null;

  const round = currentRound(state);
  const owesDailyDouble =
    state.phase === "dailyDoubleWager" && state.answeringPlayerId === player.id;
  const owesFinalWager =
    state.phase === "finalWager" &&
    isFinalEligible(player) &&
    state.wagers[player.id] === undefined;

  let wagerPrompt: MeView["wagerPrompt"];
  if (owesDailyDouble && round) {
    wagerPrompt = {
      ...dailyDoubleWagerBounds(player.score, round.topValue),
      label: "Daily Double",
    };
  } else if (owesFinalWager) {
    wagerPrompt = {
      ...finalWagerBounds(player.score),
      label: "Final Jeopardy!",
    };
  }

  return {
    id: player.id,
    name: player.name,
    score: player.score,
    colorIndex: player.colorIndex,
    canBuzz:
      state.phase === "clue" &&
      state.buzzersOpen &&
      state.answeringPlayerId === null &&
      !state.lockedOutPlayerIds.includes(player.id),
    isAnswering: state.answeringPlayerId === player.id,
    lockedOut: state.lockedOutPlayerIds.includes(player.id),
    hasControl: state.controlPlayerId === player.id,
    beatenBy:
      state.answeringPlayerId && state.answeringPlayerId !== player.id
        ? (state.players.find((other) => other.id === state.answeringPlayerId)
            ?.name ?? null)
        : null,
    ...(wagerPrompt ? { wagerPrompt } : {}),
    ...(state.wagers[player.id] !== undefined
      ? { wager: state.wagers[player.id] }
      : {}),
    ...(state.finalResponses[player.id] !== undefined
      ? { finalResponse: state.finalResponses[player.id] }
      : {}),
    isFinalist: isFinalEligible(player),
    awaitingFinalResponse:
      state.phase === "finalClue" &&
      isFinalEligible(player) &&
      state.finalResponses[player.id] === undefined,
  };
}

/** Everything the projection needs that isn't in the game state itself. */
export interface ProjectionExtras {
  /** How much the question bank can still deal. Host only. */
  readonly bank?: { gamesLeft: number; verifiedOnly: boolean };
  /** Which players the server is driving itself. */
  readonly botIds?: ReadonlySet<string>;
  readonly testMode?: boolean;
}

export function project(
  state: GameState,
  surface: Surface,
  playerId: string | null,
  joinUrl: string,
  extras: ProjectionExtras = {},
): ClientView {
  const deltas = buzzDeltas(state);
  const includePrivate = surface === "host";
  const { bank, botIds, testMode = false } = extras;

  return {
    surface,
    phase: state.phase,
    roomCode: state.roomCode,
    joinUrl,
    title: state.game?.title ?? null,
    hasGame: state.game !== null,
    ...(surface === "host" && bank
      ? { bankGamesLeft: bank.gamesLeft, bankVerifiedOnly: bank.verifiedOnly }
      : {}),
    roundIndex: state.roundIndex,
    roundCount: state.game?.rounds.length ?? 0,
    categoryRevealIndex: state.categoryRevealIndex,
    testMode,
    players: state.players.map((player) =>
      projectPlayer(
        state,
        player,
        deltas,
        includePrivate,
        botIds?.has(player.id) ?? false,
      ),
    ),
    board: projectBoard(state, surface),
    clue: projectClue(state, surface),
    buzzersOpen: state.buzzersOpen,
    buzzArming: state.buzzArming,
    buzzOpensAt: state.buzzOpensAt,
    buzzClosesAt: state.buzzClosesAt,
    answerDueAt: state.answerDueAt,
    final: projectFinal(state, surface),
    me: surface === "buzz" ? projectMe(state, playerId) : null,
  };
}
