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
import type { Clue } from "./schema.js";
import {
  activeClue,
  currentRound,
  dailyDoubleWagerBounds,
  revealOrder,
  finalWagerBounds,
  isFinalEligible,
  isRevealPhase,
  isWagerPhase,
  isWritingPhase,
  isWrittenPhase,
  writtenKind,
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
  /**
   * How fast they were on the button: milliseconds from the buzzers going live
   * to the press. This is the number worth showing a room - a delta of `+0.02s`
   * says who won, but `184ms` says how quick somebody actually is.
   */
  readonly buzzOffsetMs: number | null;
  /** Standing by score, 1 = leading. Tied players share a place. */
  readonly rank: number;
  /** Present on the host's view only, once wagers are locked in. */
  readonly wager?: number;
  readonly hasWagered?: boolean;
  readonly finalResponse?: string;
  readonly hasResponded?: boolean;
  readonly isFinalist?: boolean;
  /**
   * How the host ruled on this player's written response, once it is public.
   *
   * Stays on screen after the spotlight moves on - the reveal walks the field
   * and the ticks and crosses accumulate behind it, which is what turns three
   * separate rulings into a scoreboard the room can read at a glance.
   */
  readonly writtenRuling?: boolean;
}

/**
 * One line of the buzz race for the clue on screen, fastest first.
 *
 * Not secret: the board already shows this to the whole room, so a phone
 * receiving it learns nothing it could not see by looking up. It exists because
 * the player who lost by 40ms deserves to know it was 40ms.
 */
export interface BuzzRaceEntry {
  readonly playerId: string;
  readonly name: string;
  /** Milliseconds from the buzzers going live to the press. */
  readonly offsetMs: number;
  /** Milliseconds behind the player who got in first. Zero for the winner. */
  readonly deltaMs: number;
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

/**
 * A round where the field writes: Final Jeopardy!, or a Daily Double.
 *
 * Both run identically - buy in, wager blind, write, reveal one at a time - so
 * both project into this one shape and every surface renders them with the same
 * code. `kind` exists only so the screen can be titled correctly and so a Daily
 * Double can show the square's value.
 */
export interface WrittenView {
  readonly kind: "dailyDouble" | "final";
  readonly category: string;
  /** The value of the square, for a Daily Double. */
  readonly value?: number;
  /** Only present once the clue is on screen. */
  readonly text?: string;
  /** Only present once every response has been revealed - the last beat. */
  readonly answer?: string;
  readonly image?: string;
  readonly audio?: string;
  readonly revealCount: number;
  readonly revealOrder: readonly string[];
  /** Whoever is being revealed right now. Null once the field is exhausted. */
  readonly spotlightPlayerId: string | null;
  /** The correct response is on the board, for the room to judge along with. */
  readonly answerShown: boolean;
}

export interface MeView {
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly colorIndex: number;
  /** Standing by score, 1 = leading. Tied players share a place. */
  readonly rank: number;
  /** How many players are in the game, so a rank can be read as "2 of 5". */
  readonly fieldSize: number;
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
  /** In the field of the written round on screen. */
  readonly inWrittenRound: boolean;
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
  /** The room is pacing itself. Host only - it changes nothing for a player. */
  readonly autoMode?: boolean;
  /**
   * The dev server is running code older than what is on disk.
   *
   * Only Vite ever sets this, and only the cockpit is shown it. The game server
   * is imported once when Vite boots and is *not* hot-reloaded, so editing a
   * rule or a timer leaves the room quietly running the version from whenever
   * the process started - which has already cost a whole evening of "that fix
   * did not land" against code that was correct. A terminal warning nobody is
   * looking at is not enough; the person is at the host screen.
   */
  readonly serverStale?: boolean;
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
  /** When whoever holds the board runs out of time to choose. */
  readonly pickDueAt: number | null;
  /** When the field runs out of time to wager and is bet the minimum. */
  readonly wagerDueAt: number | null;
  /** The Final Jeopardy! think clock. Advisory - nothing is scored on it. */
  readonly finalDueAt: number | null;
  /**
   * When auto mode does the next thing by itself. Host only, and only while it
   * is on - it is the one number that tells them whether to wait or to click.
   */
  readonly autoDueAt?: number | null;
  /** Who rang in on the clue on screen, fastest first. Empty between clues. */
  readonly buzzRace: readonly BuzzRaceEntry[];
  readonly written: WrittenView | null;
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

function buzzRace(state: GameState): BuzzRaceEntry[] {
  const first = state.buzzQueue[0];
  if (!first) return [];
  return state.buzzQueue.map((entry) => ({
    playerId: entry.playerId,
    name:
      state.players.find((player) => player.id === entry.playerId)?.name ?? "",
    offsetMs: entry.offsetMs,
    deltaMs: entry.offsetMs - first.offsetMs,
  }));
}

/**
 * Whose Final Jeopardy! response the host has already turned over.
 *
 * Responses are revealed one at a time, lowest score first, and each becomes
 * public the moment it is shown - that *is* the reveal. Anyone further down the
 * order stays hidden, because the tension of working up the field is the whole
 * point of the round.
 */
function revealedWriters(state: GameState): Set<string> {
  const REVEALING: Phase[] = [
    "finalReveal",
    "dailyDoubleReveal",
    "podium",
    // A Daily Double lands here with the correct response up and the whole
    // field's rulings still on screen; they must not blank out on the way.
    "clueResolved",
  ];
  if (!REVEALING.includes(state.phase)) return new Set();
  const order = revealOrder(state);
  // The spotlighted player counts as revealed - the board is showing them now.
  const upTo =
    isRevealPhase(state.phase)
      ? state.revealCount + 1
      : order.length;
  return new Set(order.slice(0, upTo).map((player) => player.id));
}

/**
 * Standing by score, 1 = leading, ties sharing a place.
 *
 * Competition ranking rather than dense: two players tied for first are both
 * 1st and the next is 3rd, because that is what a scoreboard means. Everyone is
 * ranked, including players in the red - the point is to know where you stand.
 */
function ranks(state: GameState): Map<string, number> {
  // Ties broken by name, the same way the reducer freezes a written field -
  // otherwise a tie ranks differently here than it draws on the podium.
  const ordered = [...state.players].sort(
    (a, b) => b.score - a.score || a.name.localeCompare(b.name),
  );
  const places = new Map<string, number>();
  let place = 0;
  let previousScore: number | null = null;

  ordered.forEach((player, index) => {
    if (previousScore === null || player.score !== previousScore) {
      place = index + 1;
      previousScore = player.score;
    }
    places.set(player.id, place);
  });

  return places;
}

function projectPlayer(
  state: GameState,
  player: Player,
  deltas: Map<string, number>,
  places: Map<string, number>,
  includePrivate: boolean,
  isBot: boolean,
  revealed: boolean,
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
    buzzOffsetMs:
      state.buzzQueue.find((entry) => entry.playerId === player.id)?.offsetMs ??
      null,
    rank: places.get(player.id) ?? 1,
  };

  // Whether someone has *submitted* is public - it's the "waiting on Priya"
  // signal the room needs. What they submitted is not, until the reveal.
  const hasWagered = state.wagers[player.id] !== undefined;
  const hasResponded = state.writtenResponses[player.id] !== undefined;
  const ruling = state.writtenRulings[player.id];

  if (!includePrivate) {
    return {
      ...base,
      hasWagered,
      hasResponded,
      isFinalist: isFinalEligible(player),
      /*
       * Once the host reveals a player, what they wrote becomes public - that
       * *is* the reveal, and the board is where the room watches it happen.
       *
       * Without this the board rendered "-" for everybody: `finalResponse` was
       * gated behind `includePrivate`, which only the host has, so the single
       * moment the whole game builds to showed nothing at all.
       */
      ...(revealed
        ? {
            wager: state.wagers[player.id] ?? 0,
            ...(state.writtenResponses[player.id] !== undefined
              ? { finalResponse: state.writtenResponses[player.id] }
              : {}),
            ...(ruling !== undefined ? { writtenRuling: ruling } : {}),
          }
        : {}),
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
    ...(state.writtenResponses[player.id] !== undefined
      ? { finalResponse: state.writtenResponses[player.id] }
      : {}),
    ...(ruling !== undefined ? { writtenRuling: ruling } : {}),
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
      tiles: category.clues.map((clue): TileView => ({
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
      })),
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
  //
  // A Daily Double is held back through its whole buy-in and wager: betting on
  // a clue you can already read is not a bet, and the room is looking at the
  // same board the field is.
  const unbet =
    state.phase === "dailyDoubleBuzz" || state.phase === "dailyDoubleWager";
  const showText = surface === "host" || (surface === "board" && !unbet);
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

/**
 * The written round on screen - Final Jeopardy!, or a Daily Double.
 *
 * One shape for both, because they are now the same round: a field of players
 * wagers blind, writes an answer, and is revealed one at a time. The surfaces
 * render it from `kind` and never have to know which phase they are in.
 *
 * `podium` is included so the board can still show the Final answer behind the
 * standings, and `clueResolved` so a Daily Double's rulings survive the beat
 * where the room is looking at the correct response.
 */
const WRITTEN_VIEW_PHASES = new Set<Phase>([
  "dailyDoubleBuzz",
  "dailyDoubleWager",
  "dailyDoubleClue",
  "dailyDoubleReveal",
  "finalWager",
  "finalClue",
  "finalReveal",
  "podium",
]);

function projectWritten(
  state: GameState,
  surface: Surface,
): WrittenView | null {
  if (!state.game || !WRITTEN_VIEW_PHASES.has(state.phase)) return null;
  const kind = writtenKind(state.phase) ?? "final";
  const clue = kind === "final" ? state.game.final : activeClue(state);
  if (!clue) return null;

  const round = currentRound(state);
  const category =
    kind === "final"
      ? state.game.final.category
      : (round?.categories[(clue as Clue).categoryIndex]?.name ?? "");

  const order = revealOrder(state);
  const revealing =
    isRevealPhase(state.phase);

  // The clue itself appears on phones too - players type their response there,
  // and glancing between a phone and a screen for thirty seconds is a bad
  // thirty seconds. Not before the wagers are in, though: a wager placed after
  // seeing the question is not a wager.
  const wagering =
    isWagerPhase(state.phase) || state.phase === "dailyDoubleBuzz";
  const showText =
    surface === "host" ||
    (!wagering && (surface === "board" || surface === "buzz"));

  /*
   * The correct response goes up when the reveal starts, and stays up.
   *
   * The room is being asked to judge along - a card is turned, and the whole
   * point is that everybody can see at once whether it was right. Holding the
   * answer back until the end turned that into three rulings nobody could
   * follow, then an answer arriving after the reaction it was meant to cause.
   * This is also what the show does, and for the same reason.
   *
   * Never before the reveal, though: not while the field is still writing, and
   * not while a wager is owed. The host is the exception throughout - they are
   * the one ruling on it.
   */
  const showAnswer =
    surface === "host" ||
    (surface === "board" && (revealing || state.phase === "podium"));

  return {
    kind,
    category,
    ...(kind === "dailyDouble" ? { value: (clue as Clue).value } : {}),
    ...(showText ? { text: clue.clue } : {}),
    ...(showAnswer ? { answer: clue.answer } : {}),
    ...(showText && clue.image ? { image: clue.image } : {}),
    ...(showText && clue.audio ? { audio: clue.audio } : {}),
    revealCount: state.revealCount,
    revealOrder: order.map((player) => player.id),
    spotlightPlayerId: revealing
      ? (order[state.revealCount]?.id ?? null)
      : null,
    answerShown: showAnswer,
  };
}

function projectMe(
  state: GameState,
  playerId: string | null,
  places: Map<string, number>,
): MeView | null {
  if (!playerId) return null;
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return null;

  const round = currentRound(state);
  // A written round asks its whole field for a wager, not one player. On a
  // Daily Double the field is whoever bought in; in Final it is whoever was in
  // the black when the round was frozen.
  const inField = state.writtenField.includes(player.id);
  const owesWager = inField && state.wagers[player.id] === undefined;

  let wagerPrompt: MeView["wagerPrompt"];
  if (state.phase === "dailyDoubleWager" && owesWager && round) {
    wagerPrompt = {
      ...dailyDoubleWagerBounds(player.score, round.topValue),
      label: "Daily Double",
    };
  } else if (state.phase === "finalWager" && owesWager) {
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
    rank: places.get(player.id) ?? 1,
    fieldSize: state.players.length,
    canBuzz:
      // A Daily Double's buzzer buys you in rather than winning you the clue,
      // so it stays live for anybody who has not already bought in.
      (state.phase === "dailyDoubleBuzz" &&
        state.buzzersOpen &&
        !state.writtenField.includes(player.id)) ||
      /*
       * On an ordinary clue the buzzer stays live while somebody else answers.
       *
       * Pressing then does not steal the clue - the winner was decided in the
       * first 150ms and nothing can take it off them - it puts you in the queue
       * the clue falls to if they miss. Before this, a press after the winner
       * was picked was thrown away, which made every miss reopen the buzzers
       * from scratch and left the board's race strip showing a single name.
       */
      (state.phase === "clue" &&
        (state.buzzersOpen || state.answeringPlayerId !== null) &&
        !state.answerRevealed &&
        state.answeringPlayerId !== player.id &&
        !state.lockedOutPlayerIds.includes(player.id) &&
        !state.buzzQueue.some((entry) => entry.playerId === player.id)),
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
    ...(state.writtenResponses[player.id] !== undefined
      ? { finalResponse: state.writtenResponses[player.id] }
      : {}),
    // "Am I in this round at all?" - the question the phone answers with either
    // a screen to type on or "you're out of this one".
    isFinalist: isWrittenPhase(state.phase) ? inField : isFinalEligible(player),
    inWrittenRound: inField,
    awaitingFinalResponse:
      isWritingPhase(state.phase) &&
      inField &&
      state.writtenResponses[player.id] === undefined,
  };
}

/** Everything the projection needs that isn't in the game state itself. */
export interface ProjectionExtras {
  /** How much the question bank can still deal. Host only. */
  readonly bank?: { gamesLeft: number; verifiedOnly: boolean };
  /** Which players the server is driving itself. */
  readonly botIds?: ReadonlySet<string>;
  readonly testMode?: boolean;
  /** The room is pacing itself, so the host is not asked to press Continue. */
  readonly autoMode?: boolean;
  /** Vite noticed server-side source change under a running room. Dev only. */
  readonly serverStale?: boolean;
  /** When its next step fires, so the host can see whether to wait. */
  readonly autoDueAt?: number | null;
}

export function project(
  state: GameState,
  surface: Surface,
  playerId: string | null,
  joinUrl: string,
  extras: ProjectionExtras = {},
): ClientView {
  const deltas = buzzDeltas(state);
  const places = ranks(state);
  const revealed = revealedWriters(state);
  const includePrivate = surface === "host";
  const {
    bank,
    botIds,
    testMode = false,
    autoMode = false,
    serverStale = false,
    autoDueAt = null,
  } = extras;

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
    ...(surface === "host" ? { autoMode, autoDueAt, serverStale } : {}),
    players: state.players.map((player) =>
      projectPlayer(
        state,
        player,
        deltas,
        places,
        includePrivate,
        botIds?.has(player.id) ?? false,
        // The reveal is a *board* moment. A phone has no use for what somebody
        // else wrote, and the surface's rule is that it gets only what it needs.
        surface === "board" && revealed.has(player.id),
      ),
    ),
    board: projectBoard(state, surface),
    clue: projectClue(state, surface),
    buzzersOpen: state.buzzersOpen,
    buzzArming: state.buzzArming,
    buzzOpensAt: state.buzzOpensAt,
    buzzClosesAt: state.buzzClosesAt,
    answerDueAt: state.answerDueAt,
    pickDueAt: state.pickDueAt,
    wagerDueAt: state.wagerDueAt,
    finalDueAt: state.finalDueAt,
    buzzRace: buzzRace(state),
    written: projectWritten(state, surface),
    me: surface === "buzz" ? projectMe(state, playerId, places) : null,
  };
}
