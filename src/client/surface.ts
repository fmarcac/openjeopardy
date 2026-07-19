/**
 * The shell every surface boots into.
 *
 * The board, the cockpit and the phone all do the same four things, and all
 * three used to do them with their own copy of the same module-level state:
 *
 *   1. hold the latest view,
 *   2. rebuild the DOM only when something that is actually on screen changed,
 *   3. drive the running clocks without rebuilding anything,
 *   4. connect *last*.
 *
 * Point four is not a style preference. `connect()` reports its status
 * synchronously, which renders, which touches module state - so a surface that
 * connects before its own bindings are initialised crashes on page load with a
 * temporal dead zone error and leaves every phone on "Connecting…" forever.
 * That happened. The rule is now a single one: `mountSurface` is the last
 * statement in an entry module, and `src/client/boot.test.ts` fails if it isn't.
 */

import { Countdown, onTick } from "./clock.js";
import type { ClientMessage, GameEvent, Surface } from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import { Connection } from "./net.js";

export type ConnectionStatus = "connecting" | "open" | "closed";

/**
 * Handed to the lifecycle callbacks so they can ask for a redraw after changing
 * state the view does not carry - a QR code that finished encoding, a dropped
 * connection, an error the host needs to see.
 */
export interface SurfaceControls {
  /** Redraw now, rebuilding even if the view itself has not changed. */
  refresh(): void;
}

/** What a render pass is handed to talk back to the room and to the clock. */
export interface RenderContext {
  send(message: ClientMessage): void;
  /** Right now, in the server's frame of reference. */
  serverNow(): number;
  /**
   * Run `fn` once per animation frame until the next rebuild.
   *
   * Countdowns write into text nodes and CSS custom properties from here rather
   * than triggering a re-render: rebuilding a subtree ten times a second tears
   * buttons out from under the cursor, restarts every transition, and drops
   * focus - which is what "the buttons flash and can't be clicked" was.
   */
  tick(fn: (now: number) => void): void;
  /**
   * A countdown against a server deadline. `onFrame` receives the seconds left
   * and a 1 → 0 progress value suitable for driving a draining bar.
   */
  countdown(
    deadline: number | null,
    windowMs: number,
    onFrame: (secondsLeft: number, progress: number) => void,
  ): void;
  /**
   * Run `fn` once, when a server-clock deadline passes.
   *
   * For the rare transition that is *not* driven by a state push: the phone's
   * early-press handicap ends at an instant only that phone knows, so nothing
   * arrives from the server to redraw it. One timer, one transition - which is
   * a different thing from a ticking clock, and does not violate the rule
   * against those. Torn down on the next rebuild like any ticker.
   */
  at(deadline: number | null, fn: () => void): void;
}

export interface SurfaceOptions {
  surface: Surface;
  root: HTMLElement;
  /**
   * A fingerprint of everything on screen. The DOM is rebuilt only when this
   * changes, so it must cover any local state the render reads - and must *not*
   * cover the running deadlines, which change every frame and are animated by
   * `tick` instead.
   *
   * Handed the same context the render gets, so a surface whose *shape* depends
   * on the clock - the phone, which stops holding a penalised buzzer back at an
   * instant only it knows - can ask for the time without reaching for the
   * handle `mountSurface` has not returned yet.
   */
  signature(view: ClientView, context: RenderContext): string;
  render(view: ClientView, context: RenderContext): Node;
  /** Shown until the first view arrives. */
  placeholder?(): Node;
  onView?(next: ClientView, previous: ClientView | null): void;
  onWelcome?(
    welcome: { playerId: string | null; joinUrl: string; roomCode: string },
    controls: SurfaceControls,
  ): void;
  onEvent?(event: GameEvent, controls: SurfaceControls): void;
  onStatus?(status: ConnectionStatus, controls: SurfaceControls): void;
  onError?(message: string, controls: SurfaceControls): void;
}

export interface SurfaceHandle extends SurfaceControls {
  send(message: ClientMessage): void;
  serverNow(): number;
  readonly view: ClientView | null;
}

/**
 * A fingerprint of everything on screen *except* what the clocks currently say.
 *
 * The deadlines themselves are excluded: a countdown is animated by `tick`, and
 * rebuilding a subtree ten times a second tears buttons out from under the
 * cursor. That much has always been true.
 *
 * But *whether* a clock is running is shape, not a tick, and it has to be in
 * here. A screen shows genuinely different things with a clock and without one,
 * and one transition in the game changes nothing else at all: `startWriting`
 * sets `finalDueAt` and touches no other field. With the deadline excluded
 * wholesale, that transition produced no rebuild anywhere - the host pressed
 * "Start the clock", the room accepted it, and the cockpit went on showing the
 * button, the board went on saying "listen", and the phone went on withholding
 * the input, until some unrelated push happened along. It worked, and it looked
 * broken, which is the worst combination.
 */
export function viewSignature(view: ClientView): string {
  const {
    buzzOpensAt,
    buzzClosesAt,
    answerDueAt,
    finalDueAt,
    pickDueAt,
    wagerDueAt,
    autoDueAt,
    ...rest
  } = view;
  const running = [
    buzzOpensAt,
    buzzClosesAt,
    answerDueAt,
    finalDueAt,
    pickDueAt,
    wagerDueAt,
    autoDueAt,
  ]
    .map((deadline) => (deadline == null ? "0" : "1"))
    .join("");
  return `${running}|${JSON.stringify(rest)}`;
}

export function mountSurface(options: SurfaceOptions): SurfaceHandle {
  let view: ClientView | null = null;
  let built: string | null = null;
  /**
   * Every ticker this render pass registered. A list rather than a single
   * handle because a screen that starts two clocks would otherwise leak the
   * first one forever - it only worked before because no screen happened to
   * need two at once.
   */
  let tickers: (() => void)[] = [];

  function render(): void {
    if (!view) return;

    const signature = options.signature(view, context);
    if (signature === built) return;
    built = signature;

    for (const stop of tickers) stop();
    tickers = [];

    options.root.replaceChildren(options.render(view, context));
  }

  const controls: SurfaceControls = {
    refresh() {
      built = null;
      render();
    },
  };

  const connection = new Connection(options.surface, {
    onView: (next) => {
      const previous = view;
      view = next;
      options.onView?.(next, previous);
      render();
    },
    ...(options.onWelcome
      ? { onWelcome: (welcome) => options.onWelcome!(welcome, controls) }
      : {}),
    ...(options.onEvent
      ? { onEvent: (event) => options.onEvent!(event, controls) }
      : {}),
    ...(options.onStatus
      ? { onStatus: (status) => options.onStatus!(status, controls) }
      : {}),
    ...(options.onError
      ? { onError: (message) => options.onError!(message, controls) }
      : {}),
  });

  const clock = new Countdown(() => connection.serverNow());

  const context: RenderContext = {
    send: (message) => connection.send(message),
    serverNow: () => connection.serverNow(),
    tick: (fn) => tickers.push(onTick(fn)),
    countdown: (deadline, windowMs, onFrame) =>
      context.tick(() =>
        onFrame(clock.remaining(deadline), clock.progress(deadline, windowMs)),
      ),
    at: (deadline, fn) => {
      if (deadline === null) return;
      const timer = setTimeout(
        fn,
        Math.max(0, deadline - connection.serverNow()),
      );
      tickers.push(() => clearTimeout(timer));
    },
  };

  if (options.placeholder) options.root.replaceChildren(options.placeholder());

  // Last, and only once the caller's own module state is fully constructed.
  connection.connect();

  return {
    send: (message) => connection.send(message),
    serverNow: () => connection.serverNow(),
    refresh: () => controls.refresh(),
    get view() {
      return view;
    },
  };
}
