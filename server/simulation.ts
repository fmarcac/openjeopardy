/**
 * Test mode: a room full of simulated players.
 *
 * The point is to be able to exercise the whole game alone - the buzz race, the
 * photo finish, Daily Double wagers, Final Jeopardy!, the podium - without
 * gathering five people and five phones. So the bots do exactly and only what a
 * player does: they ring in, they wager, they write a Final response. They do
 * not judge themselves and they do not pick clues. Those are the host's, and
 * the host is the thing being tested.
 *
 * They also go through the *same* entry points a phone does, rather than
 * dispatching straight into the reducer. A bot buzz is clamped, queued and
 * raced against the grace window like any other, which is what makes test mode
 * worth anything: if the arbitration is broken, the bots reveal it.
 */

import type { GameState } from "../src/shared/rules.js";
import {
  currentRound,
  dailyDoubleWagerBounds,
  finalWagerBounds,
} from "../src/shared/rules.js";

/** What the simulation is allowed to do to the room. */
export interface SimulationRoom {
  readonly state: GameState;
  addBot(name: string): string;
  removePlayer(playerId: string): void;
  buzz(playerId: string, pressedAt: number): void;
  wager(playerId: string, amount: number): void;
  finalResponse(playerId: string, response: string): void;
  /** Choose a square, the way the phone holding the board does. */
  pickClue(playerId: string, clueId: string): void;
}

/**
 * A bot's character, drawn once when it joins.
 *
 * `reactionMs` and `keenness` exist so the buzz race is not a coin flip: over a
 * game the same player tends to get in first, the margins land in the tens of
 * milliseconds the real arbitration is built to resolve, and the host screen
 * has something meaningful to show in its `+0.31s` column.
 */
interface Bot {
  readonly id: string;
  readonly name: string;
  /** Base thumb speed once the buzzers go live. */
  readonly reactionMs: number;
  /** How often they bother ringing in at all, 0..1. */
  readonly keenness: number;
}

const NAMES = [
  "Ana",
  "Ivan",
  "Marija",
  "Luka",
  "Petra",
  "Tomislav",
  "Nina",
  "Josip",
] as const;

const FINAL_GUESSES = [
  "What is Madagascar?",
  "Who is Shakespeare?",
  "What is Pariz?",
  "Tko je Tesla?",
  "Što je Jupiter?",
  "",
] as const;

const between = (min: number, max: number): number =>
  min + Math.random() * (max - min);

export class Simulation {
  private bots: Bot[] = [];
  private timers = new Set<NodeJS.Timeout>();
  /** The clue the bots have already raced, so a re-render never re-buzzes. */
  private racedClueId: string | null = null;
  /** The turn a pick has already been scheduled for: `holder:deadline`. */
  private pickedFor: string | null = null;
  private wageredFor = new Set<string>();
  private respondedFor = new Set<string>();

  constructor(private readonly room: SimulationRoom) {}

  get playerIds(): ReadonlySet<string> {
    return new Set(this.bots.map((bot) => bot.id));
  }

  get size(): number {
    return this.bots.length;
  }

  /** Seat `count` bots, up to the number of names we have. */
  start(count: number): void {
    const wanted = Math.max(1, Math.min(count, NAMES.length));
    for (let i = this.bots.length; i < wanted; i += 1) {
      const name = NAMES[i]!;
      this.bots.push({
        id: this.room.addBot(name),
        name,
        reactionMs: between(220, 850),
        keenness: between(0.55, 0.95),
      });
    }
  }

  /** Clear every pending action and take the bots out of the room. */
  stop(): void {
    this.clearTimers();
    for (const bot of this.bots) this.room.removePlayer(bot.id);
    this.bots = [];
    this.racedClueId = null;
    this.wageredFor.clear();
    this.respondedFor.clear();
  }

  /** Pending actions only - used when the room resets under the bots' feet. */
  clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  /** Driven from the room's own transition hook, after every state change. */
  react(before: GameState, after: GameState): void {
    if (this.bots.length === 0) return;

    // The buzzers just went live: everybody who fancies it races. On a Daily
    // Double that is a buy-in rather than a race, which needs no special case
    // here - it is the same press through the same door.
    if (!before.buzzersOpen && after.buzzersOpen) this.race(after);

    /*
     * A bot holding the board has to choose a square.
     *
     * Checked before the phase guard below, because the board can change hands
     * without the phase changing at all: running the pick clock out rolls it on
     * to somebody else. Without this, test mode stalls the moment a bot is
     * given the board - the clock rolls it from bot to bot forever and no clue
     * is ever played.
     */
    if (after.phase === "board") this.pickFor(after);
    else this.pickedFor = null;

    // A clue ended - forget the race so the next one runs fresh, and forget
    // last round's wagers and answers: a Daily Double is a written round now,
    // so there can be several of them in one game.
    if (before.activeClueId !== after.activeClueId) {
      this.racedClueId = null;
      this.wageredFor.clear();
      this.respondedFor.clear();
    }

    /*
     * The writing clock just started, so the field may write.
     *
     * Keyed on the deadline appearing rather than on the phase changing: a
     * written clue now goes up with no clock while the host reads it out, and a
     * bot that wrote during that beat would have its response rejected and then
     * never try again - which stalls the round with nothing on screen to say
     * why. The same rule a phone follows.
     */
    if (
      before.finalDueAt === null &&
      after.finalDueAt !== null &&
      (after.phase === "finalClue" || after.phase === "dailyDoubleClue")
    )
      this.answerFinal(after);

    if (before.phase === after.phase) return;

    // A Daily Double is a written round now, so the bots play it exactly the
    // way they play Final: buy in, wager, write. Same three entry points a
    // phone uses, so if any of it is broken, test mode shows it.
    if (after.phase === "dailyDoubleWager") this.wagerDailyDouble(after);
    if (after.phase === "finalWager") this.wagerFinal(after);
  }

  /**
   * Choose a square, if the bot holding the board has not been asked to yet.
   *
   * Keyed on the holder *and* their deadline, so a board rolled on to the next
   * player schedules a fresh pick rather than being mistaken for the same turn.
   */
  private pickFor(state: GameState): void {
    const holder = state.controlPlayerId;
    if (!holder || !this.bots.some((bot) => bot.id === holder)) return;

    const turn = `${holder}:${state.pickDueAt}`;
    if (this.pickedFor === turn) return;
    this.pickedFor = turn;

    // Comfortably inside the pick clock: a bot that let it run out would be
    // testing the timeout rather than the game.
    this.later(between(1200, 4000), () => {
      const now = this.room.state;
      if (now.phase !== "board" || now.controlPlayerId !== holder) return;

      const round = now.game?.rounds[now.roundIndex];
      if (!round) return;
      const unplayed = round.categories
        .flatMap((category) => category.clues)
        .filter((clue) => !now.playedClueIds.includes(clue.id));
      const clue = unplayed[Math.floor(Math.random() * unplayed.length)];
      if (clue) this.room.pickClue(holder, clue.id);
    });
  }

  private race(state: GameState): void {
    const clueId = state.activeClueId;
    if (!clueId || this.racedClueId === clueId) return;
    this.racedClueId = clueId;

    const openedAt = Date.now();
    for (const bot of this.bots) {
      if (Math.random() > bot.keenness) continue;
      if (state.lockedOutPlayerIds.includes(bot.id)) continue;

      // Jitter around the bot's own reaction time, so the ordering is stable
      // across a game without being identical clue to clue.
      const delay = Math.max(60, bot.reactionMs + between(-90, 260));
      this.later(delay, () => {
        // Re-check rather than trust the snapshot: by now the window may have
        // closed, somebody may be in, or this bot may be locked out.
        const now = this.room.state;
        if (!now.buzzersOpen || now.answeringPlayerId) return;
        if (now.lockedOutPlayerIds.includes(bot.id)) return;
        this.room.buzz(bot.id, openedAt + delay);
      });
    }
  }

  private wagerDailyDouble(state: GameState): void {
    const round = currentRound(state);
    if (!round) return;

    // Everyone who bought in owes a wager, not just whoever picked the square.
    for (const bot of this.bots) {
      if (!state.writtenField.includes(bot.id)) continue;
      const player = state.players.find((candidate) => candidate.id === bot.id);
      if (!player) continue;

      const { min, max } = dailyDoubleWagerBounds(player.score, round.topValue);
      // Somewhere between a hedge and the lot, rounded to something a person
      // would actually say out loud.
      const amount = Math.max(min, Math.round(between(min, max) / 100) * 100);

      this.later(between(700, 1800), () => {
        if (this.room.state.phase !== "dailyDoubleWager") return;
        this.room.wager(bot.id, amount);
      });
    }
  }

  private wagerFinal(state: GameState): void {
    for (const bot of this.bots) {
      const player = state.players.find((candidate) => candidate.id === bot.id);
      if (!player || player.score <= 0) continue;
      if (this.wageredFor.has(bot.id)) continue;
      this.wageredFor.add(bot.id);

      const { min, max } = finalWagerBounds(player.score);
      const amount = Math.max(
        min,
        Math.round(between(max * 0.35, max) / 100) * 100,
      );

      this.later(between(600, 2200), () => {
        if (this.room.state.phase !== "finalWager") return;
        this.room.wager(bot.id, Math.min(amount, max));
      });
    }
  }

  private answerFinal(state: GameState): void {
    for (const bot of this.bots) {
      // The frozen field is the authority on who writes. On a Daily Double a
      // bot in the red may well have bought in, and "score > 0" would have it
      // sitting out a round it is actually playing.
      if (!state.writtenField.includes(bot.id)) continue;
      if (this.respondedFor.has(bot.id)) continue;
      this.respondedFor.add(bot.id);

      const guess =
        FINAL_GUESSES[Math.floor(Math.random() * FINAL_GUESSES.length)] ?? "";

      this.later(between(1500, 6000), () => {
        const phase = this.room.state.phase;
        if (phase !== "finalClue" && phase !== "dailyDoubleClue") return;
        this.room.finalResponse(bot.id, guess);
      });
    }
  }

  /** A new match: the bots forget what they wagered and wrote last time. */
  resetRound(): void {
    this.clearTimers();
    this.racedClueId = null;
    this.wageredFor.clear();
    this.respondedFor.clear();
  }
}
