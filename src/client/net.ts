/**
 * The client half of the socket, plus the clock sync that makes buzzing fair.
 *
 * Every client estimates its offset from the server's clock, so when someone
 * hits the button we can send *when they pressed* rather than relying on when
 * the packet happens to land. Otherwise the player with the best wifi wins
 * every tie, which is the specific unfairness that makes phone buzzers feel bad.
 */

import type {
  ClientMessage,
  GameEvent,
  ServerMessage,
  Surface,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";

interface Handlers {
  onView?: (view: ClientView) => void;
  onEvent?: (event: GameEvent) => void;
  onWelcome?: (welcome: {
    playerId: string | null;
    joinUrl: string;
    roomCode: string;
  }) => void;
  onStatus?: (status: "connecting" | "open" | "closed") => void;
  onError?: (message: string) => void;
}

const SYNC_SAMPLES = 8;
const SYNC_INTERVAL_MS = 15_000;
/**
 * How many recent round trips the offset is chosen from.
 *
 * Wide enough that the opening burst settles it immediately, narrow enough that
 * a sample from twenty minutes ago cannot outlive a clock that has since moved.
 */
const SYNC_WINDOW = 12;

export class Connection {
  private socket: WebSocket | null = null;
  private offsetMs = 0;
  /** The best (lowest-RTT) sample wins - it has the least uncertainty in it. */
  /** The most recent round trips, each with the offset it implies. */
  private samples: { rtt: number; offset: number }[] = [];
  private samplesTaken = 0;
  private reconnectDelay = 400;
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly surface: Surface,
    private readonly handlers: Handlers,
  ) {}

  connect(): void {
    this.handlers.onStatus?.("connecting");
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${location.host}/ws`);
    this.socket = socket;

    socket.addEventListener("open", () => {
      this.reconnectDelay = 400;
      this.handlers.onStatus?.("open");
      this.send({
        type: "hello",
        surface: this.surface,
        ...(this.storedPlayerId ? { playerId: this.storedPlayerId } : {}),
      });
      this.startClockSync();
    });

    socket.addEventListener("message", (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      this.receive(message);
    });

    socket.addEventListener("close", () => {
      this.stopClockSync();
      this.handlers.onStatus?.("closed");
      // Back off, but stay eager - a phone that locks its screen mid-game
      // should be live again by the time it's back in someone's hand.
      setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 5_000);
    });

    socket.addEventListener("error", () => socket.close());
  }

  private receive(message: ServerMessage): void {
    switch (message.type) {
      case "welcome":
        if (message.playerId) this.storedPlayerId = message.playerId;
        this.handlers.onWelcome?.(message);
        return;
      case "pong": {
        const now = Date.now();
        const rtt = now - message.sentAt;
        // Assume the trip was symmetric: the server's clock read `serverTime`
        // when we were half an RTT into the exchange.
        const offset = message.serverTime + rtt / 2 - now;

        /*
         * Best of a sliding window, rather than best-ever.
         *
         * Best-ever froze the offset in the first second of the connection and
         * never revised it: the opening burst of eight samples was never going
         * to be beaten by a keepalive fifteen seconds apart, so the periodic
         * ping was doing nothing at all. Over a long evening that leaves a
         * handset's clock drift uncorrected, and an NTP step - which phones
         * take routinely, often by hundreds of milliseconds - permanently
         * poisons the estimate. A negative error is worse than useless here:
         * `registerBuzz` clamps an impossibly early press to zero, so a phone
         * whose clock has slipped backwards wins every close race for the rest
         * of the night, and nobody in the room can work out why.
         *
         * A window keeps the good sample that is *recent*, so drift is tracked;
         * and because the estimate is the minimum-RTT member rather than the
         * newest, one bad sample on reconnect cannot capture it.
         */
        this.samples.push({ rtt, offset });
        if (this.samples.length > SYNC_WINDOW) this.samples.shift();
        const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
        this.offsetMs = best.offset;
        return;
      }
      case "state":
        this.handlers.onView?.(message.view);
        return;
      case "event":
        this.handlers.onEvent?.(message.event);
        return;
      case "error":
        this.handlers.onError?.(message.message);
        return;
    }
  }

  // --- Clock sync -----------------------------------------------------------

  private startClockSync(): void {
    this.samplesTaken = 0;
    // A reconnect is a new path and possibly a new clock. Start the window over
    // rather than carrying an estimate from before the socket dropped.
    this.samples = [];
    const burst = setInterval(() => {
      if (this.samplesTaken >= SYNC_SAMPLES) return clearInterval(burst);
      this.samplesTaken += 1;
      this.send({ type: "ping", sentAt: Date.now() });
    }, 120);

    // Keep drifting clocks honest over a long game.
    this.stopClockSync();
    this.syncTimer = setInterval(
      () => this.send({ type: "ping", sentAt: Date.now() }),
      SYNC_INTERVAL_MS,
    );
  }

  private stopClockSync(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
  }

  /** Right now, in the server's frame of reference. */
  serverNow(): number {
    return Date.now() + this.offsetMs;
  }

  // --- Identity -------------------------------------------------------------

  private get storedPlayerId(): string | null {
    try {
      return localStorage.getItem("openjeopardy:playerId");
    } catch {
      return null;
    }
  }

  private set storedPlayerId(id: string | null) {
    try {
      if (id) localStorage.setItem("openjeopardy:playerId", id);
      else localStorage.removeItem("openjeopardy:playerId");
    } catch {
      /* private browsing - the seat just won't survive a refresh */
    }
  }

  forgetIdentity(): void {
    this.storedPlayerId = null;
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }
}
