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

export class Connection {
  private socket: WebSocket | null = null;
  private offsetMs = 0;
  /** The best (lowest-RTT) sample wins - it has the least uncertainty in it. */
  private bestRtt = Number.POSITIVE_INFINITY;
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
        if (rtt < this.bestRtt) {
          this.bestRtt = rtt;
          // Assume the trip was symmetric: the server's clock read
          // `serverTime` when we were half an RTT into the exchange.
          this.offsetMs = message.serverTime + rtt / 2 - now;
        }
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
    this.bestRtt = Number.POSITIVE_INFINITY;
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
