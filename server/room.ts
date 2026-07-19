/**
 * The room: sockets, timers, and the single authoritative copy of the game.
 *
 * All rule reasoning lives in `src/shared/rules.ts`. This file's job is to
 * decide *when* to dispatch (timers, grace windows) and *who* may dispatch
 * (surface permissions), then push a redacted view to every connected client.
 */

import type { WebSocket } from "ws";

import { parseGame } from "../src/shared/schema.js";
import { generateGame, type DealtPart } from "../src/shared/bank.js";
import {
  bankCapacity,
  loadLedger,
  recordPart,
  reloadBank,
  startGame as openLedgerGame,
} from "./bank-store.js";
import { AUTO_QUICK_MS, nextAutoStep } from "./auto.js";
import { makePlayerId, makeRoomCode } from "./ids.js";
import { Simulation, type SimulationRoom } from "./simulation.js";
import {
  applyEarlyPress,
  initialState,
  isRevealPhase,
  isWritingPhase,
  PICK_WARNING_MS,
  reduce,
  EARLY_PRESS_SLOP_MS,
  NO_EARLY_PRESSES,
  type Action,
  type EarlyPressTally,
  type GameState,
  type Player,
} from "../src/shared/rules.js";
import { project } from "../src/shared/views.js";
import demoGame from "../games/demo.json" with { type: "json" };
import {
  BUZZ_ARM_MS,
  BUZZ_GRACE_MS,
  BUZZ_WINDOW_MS,
  type ClientMessage,
  type GameEvent,
  type HostAction,
  type ServerMessage,
  type Surface,
} from "../src/shared/protocol.js";

interface ClientInfo {
  surface: Surface;
  playerId: string | null;
  /** Set by the first `hello`; a socket may not change surface afterwards. */
  claimed?: boolean;
}

type TimerName =
  | "buzzArm"
  | "buzzWindow"
  | "buzzGrace"
  | "answer"
  | "finalThink"
  /** The player holding the board running out of time to choose. */
  | "pick"
  /** And the shout before it, while there is still time to act on it. */
  | "pickWarning"
  /** Auto mode's own beat: the next thing the room does to itself. */
  | "auto"
  /** The field running out of time to wager, in both modes. */
  | "wager";

export class Room {
  readonly code = makeRoomCode();

  private state: GameState = initialState(this.code);
  private readonly clients = new Map<WebSocket, ClientInfo>();
  private readonly timers = new Map<TimerName, NodeJS.Timeout>();
  /** Server time at which the buzzers opened, for converting presses to offsets. */
  private buzzOpenedAt = 0;
  /** The instant the current count-in is aimed at - what the room is watching. */
  private armedFor = 0;
  /**
   * What each player has spent pressing early, for the current count-in only.
   *
   * Deliberately *not* game state. The rule itself is pure and lives in
   * `rules.ts` with the other timings, but the running tally is per-press
   * bookkeeping, and a `Set` here is what stops it from being one full state
   * broadcast to every device per tap - which, against a thumb going at ten
   * hertz on six phones, is the whole room's wifi.
   *
   * Cleared at the start of every count-in, so a handicap can never follow a
   * player past the clue they earned it on.
   */
  private earlyPresses = new Map<string, EarlyPressTally>();
  /**
   * The board dealt from the bank, and how much of it has been spent.
   *
   * Spending happens part by part as the room reaches each one - round one at
   * the off, round two at the interval, Final when it begins - rather than all
   * at once when the game starts. A night that ends after the first board used
   * to burn its Double Jeopardy! questions and its Final without anybody having
   * seen them.
   */
  private dealt: {
    gameId: string;
    title: string;
    rounds: readonly DealtPart[];
    final: DealtPart;
    spent: Set<string>;
  } | null = null;
  /** Non-null while test mode is running. See `server/simulation.ts`. */
  private simulation: Simulation | null = null;
  /**
   * Auto mode. Not game state - it changes nothing about the rules, only who
   * has to press the buttons - so it lives here and rides to the host on the
   * projection, the same way test mode does.
   */
  private autoMode = false;
  /** When auto mode's next step fires, so the host can watch it come. */
  private autoDueAt: number | null = null;
  /**
   * The dev server has been told its own code changed underneath it.
   *
   * Vite hot-reloads the three browser surfaces but *not* this file: the game
   * server is imported once, when the config is first read, and then never
   * again. So a rule edited mid-session is live on every phone and absent from
   * the room, which looks exactly like a fix that did not work - and cost a
   * whole evening of chasing correct code before anybody thought to check the
   * process start time.
   *
   * Set by the Vite plugin only. In a built game (`npm run game`) the process
   * is the build, so this can never be true.
   */
  private stale = false;

  constructor(private joinUrl: string) {}

  /**
   * Spend one part of the dealt board, once and only once.
   *
   * Keyed by name rather than counted, so a duplicated dispatch - a host
   * double-clicking "next round", a reconnect replaying an intent - cannot
   * spend the same questions twice. Failure is logged and swallowed: losing a
   * ledger write costs a possible repeat weeks from now, and must never stop a
   * game that is in progress.
   */
  private spendPart(key: string): void {
    const dealt = this.dealt;
    if (!dealt || dealt.spent.has(key)) return;

    const part =
      key === "final"
        ? dealt.final
        : dealt.rounds[Number(key.replace("round-", ""))];
    if (!part) return;

    dealt.spent.add(key);
    try {
      openLedgerGame(dealt.gameId, dealt.title);
      recordPart(
        dealt.gameId,
        key === "final" ? { final: true } : { round: Number(key.slice(6)) },
        part,
      );
    } catch (error) {
      console.error("[room] could not record bank usage", error);
    }
  }

  /**
   * The handful of things the simulation may do to the room. Deliberately the
   * same doors a phone comes through, so a bot buzz is arbitrated exactly like
   * a real one rather than being waved into the reducer.
   */
  private simulationRoom(): SimulationRoom {
    const room = this;
    return {
      // A getter, not a snapshot: a bot that wakes up 800ms later must decide
      // against the room as it is by then, not as it was when it went to sleep.
      get state() {
        return room.state;
      },
      addBot: (name) => this.addPhonePlayer(name),
      removePlayer: (playerId) =>
        this.dispatch({ type: "removePlayer", playerId }),
      buzz: (playerId, pressedAt) => this.registerBuzz(playerId, pressedAt),
      // `at` matters here too: a bot wagering on a Daily Double starts the same
      // answer clock a person does.
      wager: (playerId, amount) =>
        this.dispatch({
          type: "submitWager",
          playerId,
          amount,
          at: Date.now(),
        }),
      finalResponse: (playerId, response) =>
        this.dispatch({ type: "submitWrittenResponse", playerId, response }),
      // The same check a phone's pick goes through: the board belongs to
      // whoever holds it, and a bot is not exempt from that.
      pickClue: (playerId, clueId) => {
        if (this.state.phase !== "board") return;
        if (this.state.controlPlayerId !== playerId) return;
        this.handleHostAction(null, { type: "pickClue", clueId });
      },
    };
  }

  /** Who this socket is talking to, and where a phone should point its camera. */
  private sendWelcome(socket: WebSocket, info: ClientInfo): void {
    this.send(socket, {
      type: "welcome",
      surface: info.surface,
      playerId: info.playerId,
      joinUrl: this.joinUrl,
      roomCode: this.code,
    });
  }

  setJoinUrl(url: string): void {
    this.joinUrl = url;
  }

  /**
   * Vite noticed that server-side code changed on disk. Say so on the cockpit,
   * where somebody is actually looking, rather than only in a terminal.
   */
  markStale(): void {
    if (this.stale) return;
    this.stale = true;
    this.broadcastState();
  }

  // --- Connection lifecycle -------------------------------------------------

  connect(socket: WebSocket): void {
    this.clients.set(socket, { surface: "board", playerId: null });

    socket.on("message", (raw: Buffer | string) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return this.send(socket, {
          type: "error",
          message: "Malformed message",
        });
      }
      try {
        this.handle(socket, message);
      } catch (error) {
        console.error("[room] failed to handle message", message, error);
        this.send(socket, {
          type: "error",
          message: "Something went wrong handling that",
        });
      }
    });

    socket.on("close", () => {
      const info = this.clients.get(socket);
      this.clients.delete(socket);
      // Keep the seat and the score - phones sleep, tabs get backgrounded, and
      // a dropped socket should never cost anyone their money.
      if (info?.playerId && !this.hasLiveSocketFor(info.playerId)) {
        this.dispatch({
          type: "setConnected",
          playerId: info.playerId,
          connected: false,
        });
      }
    });

    socket.on("error", () => socket.close());
  }

  private hasLiveSocketFor(playerId: string): boolean {
    for (const info of this.clients.values()) {
      if (info.playerId === playerId) return true;
    }
    return false;
  }

  // --- Message handling -----------------------------------------------------

  private handle(socket: WebSocket, message: ClientMessage): void {
    const info = this.clients.get(socket);
    if (!info) return;

    switch (message.type) {
      case "hello": {
        /*
         * A socket declares its surface once, and cannot promote itself later.
         *
         * `hello` is repeated on every reconnect, so it has to be idempotent -
         * but it was also the only thing setting `surface`, with no check. A
         * phone that had already joined as a player could send a second
         * `hello` claiming `host`, keep its seat, and from that point receive
         * the host projection: the text and the correct response for every
         * clue on the board, which is the exact thing `views.ts` exists to
         * withhold. It could then send host actions with them.
         *
         * Re-announcing the same surface is fine and is what a reconnect does.
         * Changing it is not, so the socket keeps what it first claimed. That
         * is not authentication - anyone on the wifi can still open `/host` -
         * but it stops a seated player from turning their own phone into one.
         */
        if (info.claimed && info.surface !== message.surface) {
          return this.send(socket, {
            type: "error",
            message: "This connection is already a different surface",
          });
        }
        info.surface = message.surface;
        info.claimed = true;
        if (message.surface === "buzz") {
          const existing = message.playerId
            ? this.state.players.find(
                (player) => player.id === message.playerId,
              )
            : undefined;
          if (existing) {
            info.playerId = existing.id;
            this.dispatch({
              type: "setConnected",
              playerId: existing.id,
              connected: true,
            });
          } else if (message.name?.trim()) {
            info.playerId = this.addPhonePlayer(message.name);
          }
        }
        this.sendWelcome(socket, info);
        this.sendState(socket, info);
        return;
      }

      case "ping":
        this.send(socket, {
          type: "pong",
          sentAt: message.sentAt,
          serverTime: Date.now(),
        });
        return;

      case "setName": {
        const name = message.name.trim().slice(0, 16);
        if (!name) return;
        if (info.playerId) {
          this.dispatch({
            type: "renamePlayer",
            playerId: info.playerId,
            name,
          });
        } else {
          info.playerId = this.addPhonePlayer(name);
          this.sendWelcome(socket, info);
        }
        return;
      }

      case "buzz":
        if (info.playerId) this.registerBuzz(info.playerId, message.pressedAt);
        return;

      case "earlyBuzz":
        if (info.playerId)
          this.registerEarlyPress(info.playerId, message.pressedAt);
        return;

      /*
       * The board belongs to whoever won the last clue, so the pick belongs on
       * their phone rather than on the host's screen. Checked against control
       * here rather than trusted from the client: a phone claiming the board is
       * the one message in the game worth being strict about, because it steals
       * a turn rather than merely misreporting one.
       */
      case "pickClue":
        if (
          info.playerId &&
          info.playerId === this.state.controlPlayerId &&
          this.state.phase === "board"
        ) {
          this.handleHostAction(null, {
            type: "pickClue",
            clueId: message.clueId,
          });
        }
        return;

      case "keyboardBuzz": {
        // Trusted only from the screen everyone can see...
        if (info.surface !== "board" && info.surface !== "host") return;
        /*
         * ...and only for the players it is actually the buzzer for.
         *
         * The board takes a key press on behalf of somebody sitting at it, so
         * the id comes from the client. Without this check any client claiming
         * the board surface could ring in a *phone* player who was nowhere near
         * a button - and then watch them get locked out for not answering.
         */
        const target = this.state.players.find(
          (player) => player.id === message.playerId,
        );
        if (target?.kind !== "keyboard") return;
        this.registerBuzz(message.playerId, message.pressedAt);
        return;
      }

      case "submitWager":
        if (info.playerId)
          this.dispatch({
            type: "submitWager",
            playerId: info.playerId,
            amount: message.amount,
            at: Date.now(),
          });
        return;

      case "submitWrittenResponse":
        if (info.playerId) {
          this.dispatch({
            type: "submitWrittenResponse",
            playerId: info.playerId,
            response: message.response.trim().slice(0, 120),
          });
        }
        return;

      case "host":
        if (info.surface !== "host") {
          return this.send(socket, {
            type: "error",
            message: "Only the host can do that",
          });
        }
        this.handleHostAction(socket, message.action);
        return;
    }
  }

  private addPhonePlayer(name: string): string {
    const id = makePlayerId();
    const player: Player = {
      id,
      name: name.trim().slice(0, 16),
      score: 0,
      connected: true,
      kind: "phone",
      colorIndex: this.state.players.length,
    };
    this.dispatch({ type: "addPlayer", player });
    return id;
  }

  private handleHostAction(socket: WebSocket | null, action: HostAction): void {
    switch (action.type) {
      case "loadGame": {
        const result = parseGame(action.file);
        if (!result.ok) {
          return this.send(socket, {
            type: "error",
            message: result.errors.join("\n"),
          });
        }
        this.clearTimers();
        // A hand-loaded game isn't from the bank, so nothing to record.
        this.dealt = null;
        this.dispatch({ type: "loadGame", game: result.game });
        return;
      }

      case "generateGame": {
        try {
          const bank = reloadBank();
          // Prefer fact-checked questions; fall back to the whole bank when
          // they can no longer fill a board. An unchecked question is better
          // than no game - as long as nobody is told it was checked.
          const { verifiedOnly } = bankCapacity();
          const dealt = generateGame(bank, loadLedger(), {
            seed: Date.now() % 2 ** 31,
            verifiedOnly,
            title: `Kviz ${new Date().toLocaleDateString("hr-HR")}`,
          });
          const result = parseGame(dealt.game);
          if (!result.ok) {
            return this.send(socket, {
              type: "error",
              message: `The bank produced an invalid game:\n${result.errors.join("\n")}`,
            });
          }
          this.clearTimers();
          // Held, not written: nothing is spent until the room reaches it, so
          // browsing generated boards doesn't burn through the bank.
          this.dealt = {
            gameId: `g${Date.now().toString(36)}`,
            title: dealt.game.title,
            rounds: dealt.rounds,
            final: dealt.final,
            spent: new Set(),
          };
          this.dispatch({ type: "loadGame", game: result.game });
        } catch (error) {
          this.send(socket, {
            type: "error",
            message: (error as Error).message,
          });
        }
        return;
      }

      case "addKeyboardPlayer": {
        const player: Player = {
          id: makePlayerId(),
          name: action.name.trim().slice(0, 16) || "Player",
          score: 0,
          connected: true,
          kind: "keyboard",
          key: action.key,
          colorIndex: this.state.players.length,
        };
        this.dispatch({ type: "addPlayer", player });
        return;
      }

      case "setWagerFor":
        // The host entering a wager on behalf of a player whose phone died.
        this.dispatch({
          type: "submitWager",
          playerId: action.playerId,
          amount: action.amount,
          at: Date.now(),
        });
        return;

      case "startGame": {
        // Draw the opening picker at random from whoever is in the room.
        const contenders = this.state.players;
        const first = contenders[Math.floor(Math.random() * contenders.length)];
        const before = this.state.phase;
        this.dispatch({
          type: "startGame",
          ...(first ? { firstPickerId: first.id } : {}),
        });

        // The game is genuinely being played now, so the first board is spent.
        // The rest is not - see `spendPart`.
        if (before === "lobby" && this.state.phase === "intro") {
          this.spendPart("round-0");
        }
        return;
      }

      case "startTestMode": {
        // Deal a known board so the room is reproducible, then seat the bots.
        const parsed = parseGame(demoGame);
        if (!parsed.ok) {
          return this.send(socket, {
            type: "error",
            message: `The demo game is invalid:\n${parsed.errors.join("\n")}`,
          });
        }
        this.clearTimers();
        this.dealt = null;
        this.dispatch({ type: "loadGame", game: parsed.game });

        this.simulation ??= new Simulation(this.simulationRoom());
        this.simulation.start(action.players ?? 4);
        this.broadcastState();
        return;
      }

      case "stopTestMode":
        this.simulation?.stop();
        this.simulation = null;
        this.broadcastState();
        return;

      case "setAutoMode":
        this.autoMode = action.on;
        // Turning it on mid-game has to pick the room up wherever it is, not
        // wait for the next transition to notice - the host has just put the
        // controls down and expects it to carry on without them.
        this.scheduleAuto();
        this.broadcastState();
        return;

      case "openBuzzers":
        this.dispatch({ type: "openBuzzers", at: Date.now() });
        return;

      case "openBuzzersNow":
        this.clearTimer("buzzArm");
        this.dispatch({ type: "openBuzzersNow", at: Date.now() });
        return;

      case "judge":
        this.clearTimer("answer");
        this.dispatch({
          type: "judge",
          correct: action.correct,
          at: Date.now(),
        });
        return;

      case "pickClue":
        // `at` matters here now: uncovering a Daily Double opens a buy-in
        // window, and the deadline for it is set by the reducer.
        this.dispatchFresh({
          type: "pickClue",
          clueId: action.clueId,
          at: Date.now(),
        });
        return;

      case "closeBuyIn":
        this.clearTimer("buzzWindow");
        this.dispatch({ type: "closeBuyIn" });
        return;

      case "beginWrittenReveal":
        // The writing clock is over the moment the reveal starts, so its sting
        // must not go off over the top of somebody's card being turned.
        this.clearTimer("finalThink");
        this.dispatch({ type: "beginWrittenReveal" });
        return;

      case "revealWrittenClue":
        this.dispatch({ type: "revealWrittenClue", at: Date.now() });
        return;

      // The host has finished reading the clue out. This is the written round's
      // "open the buzzers", and it is theirs in both modes for the same reason.
      case "startWriting":
        this.dispatch({ type: "startWriting", at: Date.now() });
        return;

      case "resetGame":
        // The bots stay seated, but they forget last match's wagers.
        this.simulation?.resetRound();
        this.dispatchFresh(action as Action);
        return;

      case "backToBoard":
        this.dispatchFresh({
          type: "backToBoard",
          at: Date.now(),
          ...this.drawNextPicker(),
        });
        return;

      // A Daily Double goes back to the board in one step, so it needs the
      // same draw for the same reason.
      case "finishWrittenReveal":
        this.dispatchFresh({
          type: "finishWrittenReveal",
          at: Date.now(),
          ...this.drawNextPicker(),
        });
        return;

      case "nextRound": {
        const before = this.state.roundIndex;
        this.dispatchFresh(action as Action);
        // The room has actually reached the second board, so now it is spent.
        if (this.state.roundIndex !== before)
          this.spendPart(`round-${this.state.roundIndex}`);
        return;
      }

      case "startFinal": {
        const before = this.state.phase;
        this.dispatchFresh(action as Action);
        // Final Jeopardy! is spent when it begins, not when the game is dealt -
        // a night that stops at the interval never touches it.
        if (before !== this.state.phase && this.state.phase !== "roundEnd")
          this.spendPart("final");
        return;
      }

      default:
        /*
         * Every remaining host action maps one-to-one onto a rules action.
         *
         * `at` goes on all of them rather than only the ones that need it: the
         * reducer defaults it to 0, which for a deadline means 1970 - a clock
         * that has already expired the instant it is set. Cheaper to always
         * stamp than to remember which actions arm one.
         */
        this.dispatch({ ...(action as Action), at: Date.now() } as Action);
    }
  }

  /**
   * Roll the board on to somebody else, because it ran out of time.
   *
   * Drawn here rather than in the reducer, which stays pure - the same shape
   * `startGame.firstPickerId` and `backToBoard.nextPickerId` already use. With
   * nobody to roll to the clock simply stops: a player alone in the room is not
   * holding anybody up, and passing the board to themselves would spin.
   */
  private passTheBoard(): void {
    if (this.state.phase !== "board") return;
    const { nextPickerId } = this.drawNextPicker();
    if (!nextPickerId) return;
    this.dispatch({ type: "passPick", nextPickerId, at: Date.now() });
    // Announced, not just done. Taking a turn away silently is how an argument
    // starts; every surface gets to mark it.
    this.broadcastEvent({ kind: "pickPassed", playerId: nextPickerId });
  }

  // --- Auto mode ------------------------------------------------------------

  /**
   * Line up whatever the room does to itself next.
   *
   * Called after every transition, so it is always working from the state that
   * is actually on screen. `nextAutoStep` is pure and decides *what* and *when*;
   * this only owns the timer, which is the same split the reducer has with the
   * rest of this file.
   */
  private scheduleAuto(): void {
    this.clearTimer("auto");
    this.autoDueAt = null;
    if (!this.autoMode) return;

    const step = nextAutoStep(this.state);
    if (!step) return;
    // Published so the host sees the number rather than guessing whether the
    // room is about to move or has quietly stopped.
    this.autoDueAt = Date.now() + step.delayMs;
    this.setTimer("auto", step.delayMs, () => {
      // The room may have moved since this was scheduled - a player buzzing, a
      // host ruling. Only fire if the step still makes sense.
      const current = nextAutoStep(this.state);
      if (!current || current.action.type !== step.action.type) {
        // The room moved without a dispatch reaching us. Pick the beat up
        // again rather than leaving auto mode quietly stopped.
        return this.scheduleAuto();
      }
      // Through the same door the host's own click comes in by, so a step
      // gets the timer clearing and the ledger writes a click would have.
      this.handleHostAction(null, step.action as HostAction);
    });
  }

  /**
   * Somebody other than whoever holds the board, drawn at random.
   *
   * Drawn here rather than in the reducer, which stays pure. Used only when the
   * player who held the board got their own pick wrong.
   */
  private drawNextPicker(): { nextPickerId?: string } {
    const others = this.state.players.filter(
      (player) => player.id !== this.state.controlPlayerId,
    );
    const drawn = others[Math.floor(Math.random() * others.length)];
    return drawn ? { nextPickerId: drawn.id } : {};
  }

  // --- Buzzing --------------------------------------------------------------

  /**
   * A press during the count-in. Silent, and it never reaches the reducer.
   *
   * No sound and no broadcast: an early press must not make a noise over the
   * host reading the clue, which is the one moment the room needs quiet. The
   * phone renders its own handicap from the same shared rule, so nothing has to
   * be pushed back to it either - see `applyEarlyPress`.
   */
  private registerEarlyPress(playerId: string, pressedAt: number): void {
    if (!this.state.buzzArming) return;
    // The handicap prices jumping the gun on a *race*. A Daily Double's buy-in
    // has no winner, so hammering it gains nothing - and charging for it could
    // push somebody past the window and out of a clue they meant to play.
    if (this.state.phase !== "clue") return;

    /*
     * Timed by when the thumb moved, not by when the packet landed.
     *
     * The rule is about the *spacing* of presses and it turns on a 750ms
     * boundary, so folding arrival times here while the phone folds press times
     * meant the two sides reached different numbers. Two presses 760ms apart
     * whose second packet was 50ms slower arrive 710ms apart: the phone forgave
     * and showed a live gold button, the room charged a full quarter-second
     * step, and the press that followed was discarded with no sound, no event
     * and nothing on screen to explain it.
     *
     * Clamped into the count-in that is actually running, so a modified client
     * cannot claim presses spread further apart than the window allows and dodge
     * the rule that way. `min` with now, because a press from the future is not
     * a press.
     */
    const now = Date.now();
    const floor = (this.state.buzzOpensAt ?? now) - BUZZ_ARM_MS;
    const at = Math.min(now, Math.max(floor, pressedAt));

    this.earlyPresses.set(
      playerId,
      applyEarlyPress(this.earlyPresses.get(playerId) ?? NO_EARLY_PRESSES, at),
    );
  }

  private registerBuzz(playerId: string, pressedAt: number): void {
    const now = Date.now();

    /*
     * Until the buzzers are live, the button is simply inert here: no cue, no
     * sound, no reducer traffic. What an early press *does* cost is handled by
     * `registerEarlyPress`, and only during the count-in.
     *
     * Once they *have* been live, a press still counts even though the winner
     * is already decided - it joins the back of the queue, which is what the
     * clue falls to if the player on the hook misses. The reducer is what
     * decides whether it is allowed; this only refuses presses on a clue whose
     * buzzers never opened at all.
     */
    /*
     * A press that beats this process to the deadline still counts.
     *
     * The phone arms itself against `buzzOpensAt` rather than waiting to be
     * told the buzzers are open - otherwise the go-signal is delivered by
     * broadcast and the whole race is decided by who is nearest the router.
     * So a press can legitimately arrive before the `buzzArm` timer has run.
     * Open the buzzers now rather than dropping it: the instant was reached,
     * and this process being a few milliseconds behind its own clock is not
     * the player's fault.
     */
    if (
      !this.state.buzzersOpen &&
      this.state.buzzArming &&
      this.state.buzzOpensAt !== null &&
      pressedAt >= this.state.buzzOpensAt - EARLY_PRESS_SLOP_MS &&
      /*
       * And the instant has genuinely arrived here, too.
       *
       * Without this the check is on a number the client chose: a phone could
       * claim a press two seconds in the future and end the count-in early for
       * the entire room. The clamp below would still score that press as zero,
       * so it gains nothing by it - but everybody else's count-in would have
       * been cut short, which is a worse thing to be able to do than to win a
       * clue. This path exists only to forgive *this process* being late.
       */
      now >= this.state.buzzOpensAt - EARLY_PRESS_SLOP_MS
    ) {
      this.clearTimer("buzzArm");
      this.dispatch({ type: "openBuzzersNow", at: this.state.buzzOpensAt });
    }

    if (!this.state.buzzersOpen && this.state.answeringPlayerId === null)
      return;

    // Clamp the client's claimed press time into the window that has actually
    // elapsed, so a clock-skewed (or dishonest) phone can't buzz in the past.
    const elapsed = now - this.buzzOpenedAt;
    const offsetMs = Math.min(
      Math.max(pressedAt - this.buzzOpenedAt, 0),
      elapsed,
    );

    // This player's buzzer arms late if they spent the count-in pressing it.
    // The phone holds itself to the same number and shows it counting down, so
    // by the time this rejects anything the player has already watched it
    // happen; this is only here to keep an edited client honest.
    const handicap = this.earlyPresses.get(playerId)?.penaltyMs ?? 0;
    if (offsetMs < handicap - EARLY_PRESS_SLOP_MS) return;

    const before = this.state;
    this.dispatch({ type: "buzz", playerId, offsetMs });
    if (this.state === before) return;

    // First buzz of this window starts the grace timer that picks the winner.
    // A Daily Double buy-in has no winner to pick, so it never starts one.
    if (this.state.phase === "clue" && before.buzzQueue.length === 0) {
      this.setTimer("buzzGrace", BUZZ_GRACE_MS, () => {
        this.dispatch({ type: "resolveBuzz", at: Date.now() });
        const answering = this.state.answeringPlayerId;
        if (answering) {
          this.clearTimer("buzzWindow");
          this.broadcastEvent({ kind: "buzz", playerId: answering });
          // The answer clock is armed by `afterTransition`, off the deadline
          // itself, so that a Daily Double - which never comes through here -
          // gets one too.
        }
      });
    }
  }

  // --- Dispatch and side effects -------------------------------------------

  /**
   * Dispatch, and clear every timer first *if* the action is going to land.
   *
   * Several host actions used to call `clearTimers()` and then dispatch. When
   * the reducer rejected the action - which a double-click does routinely, the
   * second one arriving out of phase - the clocks were already gone and nothing
   * re-armed them, because `afterTransition` only runs on a real change. Two
   * clicks on "Back to the board" therefore left the pick clock ticking down on
   * every screen with no timer behind it: it reached zero, the board never
   * passed, and the night stopped on exactly the failure `PICK_WINDOW_MS`
   * exists to prevent. The same two clicks on "Next round" killed auto mode.
   */
  private dispatchFresh(action: Action): void {
    this.dispatch(action, true);
  }

  private dispatch(action: Action, clearFirst = false): void {
    const before = this.state;
    /*
     * Every action carries the server's clock, whether it asked for one or not.
     *
     * The reducer defaults `at` to 0, which for a deadline means 1970 - a clock
     * that has already expired the instant it is set. That has now cost two
     * bugs (the pick clock firing immediately, then the wager clock about to do
     * the same), both from one call site forgetting to stamp. Stamping here
     * instead means it cannot be forgotten: this is the only door into the
     * reducer, and tests still pass their own `at` for determinism.
     */
    const stamped =
      (action as { at?: number }).at === undefined
        ? ({ ...action, at: Date.now() } as Action)
        : action;
    const next = reduce(before, stamped);
    if (next === before) return;
    if (clearFirst) this.clearTimers();
    this.state = next;
    this.afterTransition(before, next);
    // After the room's own timers, so auto mode is always deciding against the
    // state that is actually on screen - and its beat can never fight a clock
    // `afterTransition` just set.
    this.scheduleAuto();
    // After the room's own side effects, so the bots react to a settled state
    // and to the same events every other client just saw.
    this.simulation?.react(before, next);
    this.broadcastState();
  }

  /** Timers and cues that follow from a state change. */
  private afterTransition(before: GameState, after: GameState): void {
    /*
     * The pick clock. The board sat on a player's phone with nothing hurrying
     * it, so a night could stop because somebody put theirs down - and the host
     * has no button for "get on with it" that would not be rude.
     *
     * Running out rolls the board on to somebody else. Choosing a square for
     * them instead would leave the turn with a player who is not at their
     * phone, and the room would then wait on the same person to answer it.
     */
    if (before.pickDueAt !== after.pickDueAt) {
      this.clearTimer("pick");
      // Both halves of one clock. Left armed on its own, the "you are about to
      // lose the board" cue fires over the top of a live clue.
      this.clearTimer("pickWarning");
      if (after.pickDueAt !== null) {
        const left = Math.max(0, after.pickDueAt - Date.now());
        this.setTimer("pick", left, () => this.passTheBoard());
        // Telegraphed: the room is told it is about to happen while there is
        // still time to do something about it.
        this.setTimer("pickWarning", Math.max(0, left - PICK_WARNING_MS), () =>
          this.broadcastEvent({ kind: "pickWarning" }),
        );
      }
    }

    /*
     * The think cue, and the sting that ends it.
     *
     * Armed when the writing clock *starts*, not when the phase changes. A
     * written clue now goes up with no clock while the host reads it out, so
     * arming on the phase change meant `finalDueAt` was still null: the window
     * computed as zero, the sting fired instantly over the top of the host, and
     * in auto mode the two-second follow-up jumped straight to the reveal - the
     * whole writing round skipped with nobody having answered.
     *
     * The same shape the answer clock already uses, and for the same reason:
     * drive a cue off the deadline it belongs to rather than off a phase that
     * may or may not have one yet.
     */
    if (
      before.finalDueAt === null &&
      after.finalDueAt !== null &&
      isWritingPhase(after.phase)
    ) {
      this.broadcastEvent({ kind: "finalThink" });
      this.setTimer(
        "finalThink",
        Math.max(0, after.finalDueAt - Date.now()),
        () => {
          this.broadcastEvent({ kind: "timeUp" });
          // Out of time is a transition in auto mode, not just a noise. It
          // cannot come from `nextAutoStep`, which has no clock to see the
          // deadline pass with.
          if (this.autoMode) {
            this.setTimer("auto", AUTO_QUICK_MS, () =>
              this.handleHostAction(null, { type: "beginWrittenReveal" }),
            );
          }
        },
      );
    }

    /*
     * The wager clock.
     *
     * A written round cannot start until every wager is in, so one player
     * looking at their drink used to stop the night - and the only thing that
     * ever unstuck it was a 45-second rescue that existed in auto mode alone,
     * which meant a manually-hosted room could deadlock outright. This is the
     * same idea made visible and made universal: everybody watches the same
     * clock, and running it out bets you the minimum.
     */
    if (before.wagerDueAt !== after.wagerDueAt) {
      this.clearTimer("wager");
      if (after.wagerDueAt !== null) {
        this.setTimerAt("wager", after.wagerDueAt, () =>
          this.dispatch({ type: "wagerWindowExpired", at: Date.now() }),
        );
      }
    }

    // A new clue wipes every handicap. The buy-in on a Daily Double opens with
    // no count-in at all, so without this a handicap earned on the clue before
    // could quietly refuse somebody's buy-in.
    if (before.activeClueId !== after.activeClueId) this.earlyPresses.clear();

    // The host called for buzzers: run the three-count, then open them.
    if (!before.buzzArming && after.buzzArming) {
      // Every count-in starts everybody clean. A clue that reopens after a
      // wrong answer is a fresh race, so a handicap earned on the first one
      // must not follow anybody into it.
      this.earlyPresses.clear();
      this.armedFor = after.buzzOpensAt ?? 0;
      this.broadcastEvent({ kind: "buzzArming" });
      /*
       * Recomputed from the deadline, not trusted as a raw delay.
       *
       * Every other timer in this file already does this. These two were the
       * exceptions and they are the two on the buzz path: `setTimeout` fires
       * late under load - a Vite rebuild, a GC pause, a browser tab on the host
       * laptop doing work - and the board and every phone are counting down to
       * `buzzOpensAt`, an absolute instant. A late flip means the room says
       * "GO" before the server is listening.
       */
      this.setTimerAt("buzzArm", after.buzzOpensAt ?? Date.now(), () =>
        this.dispatch({ type: "openBuzzersNow", at: Date.now() }),
      );
    }

    /*
     * The answer clock just started, so arm the sting that ends it.
     *
     * Driven off the deadline appearing rather than off the buzz path, because
     * there are two ways to get on the hook and only one of them involves a
     * buzzer. A Daily Double is wagered, not rung in, so it never passed
     * through `registerBuzz` - its clock ran down to zero in silence with
     * nothing to mark the end of it.
     *
     * Advisory, like the clock itself: it makes a noise, it does not dock
     * anybody. The ruling stays the host's.
     */
    /*
     * Any change, not just null → set.
     *
     * A wrong answer hands the clue to the next player in the queue with a
     * fresh 25 seconds, while the old deadline is still non-null - so an
     * arming condition of "was null" was false and the second player's clock
     * ran out in complete silence. Every surface counted it down; the room was
     * never told it had expired. The queue survives a miss now, so this is the
     * ordinary path rather than a corner of one.
     */
    if (before.answerDueAt !== after.answerDueAt) {
      this.clearTimer("answer");
    }
    if (
      after.answerDueAt !== null &&
      before.answerDueAt !== after.answerDueAt
    ) {
      this.setTimerAt("answer", after.answerDueAt, () =>
        this.broadcastEvent({ kind: "timeUp" }),
      );
    }

    if (!before.buzzersOpen && after.buzzersOpen) {
      /*
       * Presses are measured from the instant the room was counted down to,
       * not from the instant this process got round to flipping the flag.
       *
       * Those differ by however late `setTimeout` was, which under load is
       * tens of milliseconds. Measuring from the late flip pushed every fast
       * reaction below zero, where the clamp in `registerBuzz` piles them all
       * onto `offsetMs: 0` - and a stable sort then breaks that tie by packet
       * arrival order, which is exactly "best wifi wins" and exactly what the
       * grace window exists to prevent.
       *
       * `min` because the host can cut the count short: then the real open is
       * now, and the scheduled instant is still in the future.
       */
      this.buzzOpenedAt = Math.min(this.armedFor || Date.now(), Date.now());
      this.armedFor = 0;
      this.broadcastEvent({ kind: "buzzersOpen" });
      this.setTimer("buzzWindow", BUZZ_WINDOW_MS, () =>
        this.dispatch({ type: "buzzWindowExpired" }),
      );
    }

    if (before.phase !== after.phase) {
      // The sting plays when the square is uncovered, which is now the moment
      // the buy-in opens rather than the moment one player is asked to wager.
      if (after.phase === "dailyDoubleBuzz")
        this.broadcastEvent({ kind: "dailyDouble" });
      if (after.phase === "clue" && before.phase === "board")
        this.broadcastEvent({ kind: "clueOpened" });
      if (after.phase === "roundEnd") this.broadcastEvent({ kind: "roundEnd" });
      if (after.phase === "podium") this.broadcastEvent({ kind: "gameOver" });

      /*
       * Left the writing phase, so the sting that ends it must not still be
       * armed.
       *
       * Cleared here rather than only in the host action that starts a reveal,
       * because that is no longer the only way out: the reducer begins the
       * reveal itself the moment the last response lands. The timer outlived
       * that transition and fired "time up" over the top of the reveal, which
       * is how a room got told it had run out of time after everybody had
       * already answered.
       */
      if (isWritingPhase(before.phase)) {
        this.clearTimer("finalThink");
      }

      if (after.phase === "clueResolved") {
        this.clearTimer("buzzWindow");
        this.clearTimer("answer");
      }
    }

    // Announce the scoring outcome so every surface can react in sync.
    for (const player of after.players) {
      const previous = before.players.find(
        (candidate) => candidate.id === player.id,
      );
      if (!previous || previous.score === player.score) continue;
      const delta = player.score - previous.score;
      /*
       * A written round's ruling counts too - both of them.
       *
       * The test was `finalReveal` alone, so a Daily Double was scored in
       * silence: no chime, no groan, and no green or red flash on the phone of
       * the player it happened to. Every other ruling in the game makes a
       * noise; the one where somebody has just bet their score should not be
       * the exception.
       */
      if (
        before.answeringPlayerId === player.id ||
        isRevealPhase(after.phase)
      ) {
        this.broadcastEvent({
          kind: delta > 0 ? "correct" : "wrong",
          playerId: player.id,
          delta,
        });
      }
    }
  }

  // --- Timers ---------------------------------------------------------------

  /**
   * Arm a timer for an absolute instant rather than a delay.
   *
   * Every deadline in the game is an absolute time on the server's clock, and
   * the conversion was written out at five call sites. The two that got it
   * wrong are both fixed bugs now - the count-in that fired late enough to bias
   * every fast reaction toward zero, and the think cue armed off a phase rather
   * than its own deadline - so the arithmetic is worth having in one place
   * where it cannot be forgotten again.
   */
  private setTimerAt(name: TimerName, deadline: number, fn: () => void): void {
    this.setTimer(name, Math.max(0, deadline - Date.now()), fn);
  }

  private setTimer(name: TimerName, ms: number, fn: () => void): void {
    this.clearTimer(name);
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        fn();
      }, ms),
    );
  }

  private clearTimer(name: TimerName): void {
    const timer = this.timers.get(name);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(name);
    }
  }

  private clearTimers(): void {
    for (const name of [...this.timers.keys()]) this.clearTimer(name);
  }

  // --- Sending --------------------------------------------------------------

  /**
   * `null` is not an error: auto mode drives host actions with no socket behind
   * them, and an error meant for a click nobody made has nowhere to go.
   */
  private send(socket: WebSocket | null, message: ServerMessage): void {
    if (!socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify(message));
  }

  private sendState(socket: WebSocket, info: ClientInfo): void {
    // Only the host is told how much the bank has left; it is a setup detail,
    // and computing it is wasted work for the board and the phones.
    let bank: { gamesLeft: number; verifiedOnly: boolean } | undefined;
    if (info.surface === "host") {
      try {
        bank = bankCapacity();
      } catch {
        bank = { gamesLeft: 0, verifiedOnly: false };
      }
    }
    this.send(socket, {
      type: "state",
      view: project(this.state, info.surface, info.playerId, this.joinUrl, {
        ...(bank ? { bank } : {}),
        ...(this.simulation
          ? { botIds: this.simulation.playerIds, testMode: true }
          : {}),
        autoMode: this.autoMode,
        autoDueAt: this.autoDueAt,
        serverStale: this.stale,
      }),
    });
  }

  private broadcastState(): void {
    for (const [socket, info] of this.clients) this.sendState(socket, info);
  }

  private broadcastEvent(event: GameEvent): void {
    for (const socket of this.clients.keys())
      this.send(socket, { type: "event", event });
  }
}
