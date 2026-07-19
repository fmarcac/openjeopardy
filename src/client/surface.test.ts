/**
 * @vitest-environment happy-dom
 *
 * The shell every surface boots into.
 *
 * Two behaviours here are load-bearing and neither is obvious from reading a
 * caller:
 *
 *   1. The DOM is rebuilt only when the signature changes. If that gate breaks,
 *      every surface rebuilds on every state push, which tears buttons out from
 *      under the cursor - the "buttons flash and can't be clicked" bug.
 *   2. Tickers registered during a render are *all* stopped before the next
 *      one. The old hand-rolled version kept a single handle, so a screen that
 *      started two clocks leaked the first forever.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initialState } from "../shared/rules.js";
import { project, type ClientView } from "../shared/views.js";
import type { ServerMessage } from "../shared/protocol.js";

let sockets: FakeSocket[] = [];
/** Hand-cranked frames, so ticker behaviour is deterministic. */
let frames: FrameRequestCallback[] = [];

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(public url: string) {
    sockets.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  deliver(message: ServerMessage): void {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

/** Run every frame currently queued, once. */
function step(): void {
  const queued = frames;
  frames = [];
  for (const frame of queued) frame(performance.now());
}

function viewWith(overrides: Partial<ClientView> = {}): ClientView {
  return {
    ...project(initialState("TEST"), "board", null, "http://test.local/buzz"),
    ...overrides,
  };
}

beforeEach(() => {
  sockets = [];
  frames = [];
  document.body.innerHTML = '<main id="app"></main>';
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.push(fn);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mount(options: {
  signature?: (view: ClientView) => string;
  render?: (view: ClientView, context: unknown) => Node;
  placeholder?: () => Node;
  onStatus?: unknown;
}) {
  const { mountSurface } = await import("./surface.js");
  const root = document.getElementById("app")!;
  const renders: ClientView[] = [];

  const handle = mountSurface({
    surface: "board",
    root,
    signature: options.signature ?? ((view) => String(view.phase)),
    render: (view, context) => {
      renders.push(view);
      return options.render
        ? options.render(view, context)
        : document.createTextNode(view.phase);
    },
    ...(options.placeholder ? { placeholder: options.placeholder } : {}),
    ...(options.onStatus ? { onStatus: options.onStatus as never } : {}),
  });

  return { handle, renders, root, socket: sockets[0]! };
}

describe("mounting", () => {
  it("opens a socket and shows the placeholder until a view arrives", async () => {
    const { root, socket } = await mount({
      placeholder: () => document.createTextNode("Connecting…"),
    });
    expect(socket.url).toContain("/ws");
    expect(root.textContent).toBe("Connecting…");
  });

  /**
   * `connect()` reports its status synchronously, which renders. Anything the
   * caller has not finished constructing by then blows up before the first
   * paint - which is the bug that once left every phone on "Connecting…".
   */
  it("survives a status report fired during connect", async () => {
    const seen: string[] = [];
    await expect(
      mount({
        onStatus: (status: string, controls: { refresh(): void }) => {
          seen.push(status);
          controls.refresh();
        },
      }),
    ).resolves.toBeDefined();
    expect(seen).toContain("connecting");
  });
});

describe("the rebuild gate", () => {
  it("renders when the signature changes", async () => {
    const { renders, socket } = await mount({});
    socket.emit("open");

    socket.deliver({ type: "state", view: viewWith({ phase: "lobby" }) });
    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });

    expect(renders.map((view) => view.phase)).toEqual(["lobby", "board"]);
  });

  it("does not rebuild when nothing on screen changed", async () => {
    const { renders, socket } = await mount({});
    socket.emit("open");

    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });
    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });
    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });

    expect(renders).toHaveLength(1);
  });

  /**
   * Deadlines tick every frame. If they counted toward the signature the whole
   * surface would rebuild sixty times a second, which is the failure this gate
   * exists to prevent - so `viewSignature` must ignore them.
   */
  it("ignores the running clocks", async () => {
    const { viewSignature } = await import("./surface.js");
    const a = viewWith({ buzzOpensAt: 1000, answerDueAt: 2000 });
    const b = viewWith({ buzzOpensAt: 9999, answerDueAt: 8888 });
    expect(viewSignature(a)).toBe(viewSignature(b));
  });

  it("rebuilds on demand when local state changed instead", async () => {
    const { handle, renders, socket } = await mount({});
    socket.emit("open");
    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });
    expect(renders).toHaveLength(1);

    handle.refresh();
    expect(renders).toHaveLength(2);
  });
});

describe("tickers", () => {
  it("runs a registered tick on every frame", async () => {
    let ticks = 0;
    const { socket } = await mount({
      render: (_view, context) => {
        (context as { tick(fn: () => void): void }).tick(() => {
          ticks += 1;
        });
        return document.createTextNode("x");
      },
    });
    socket.emit("open");
    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });

    step();
    step();
    expect(ticks).toBe(2);
  });

  /**
   * The regression this file exists for. The old surfaces kept one
   * `stopTicker`, so a render registering two clocks stopped only the second -
   * the first ran forever, against a view that had since been replaced.
   */
  it("stops every ticker a render started, not just the last one", async () => {
    const counts = [0, 0];
    const { socket } = await mount({
      signature: (view) => String(view.phase),
      render: (view, context) => {
        // Only the first screen starts clocks; the second starts none.
        if (view.phase === "board") {
          const { tick } = context as { tick(fn: () => void): void };
          tick(() => {
            counts[0]! += 1;
          });
          tick(() => {
            counts[1]! += 1;
          });
        }
        return document.createTextNode(view.phase);
      },
    });
    socket.emit("open");

    socket.deliver({ type: "state", view: viewWith({ phase: "board" }) });
    step();
    expect(counts).toEqual([1, 1]);

    // A new screen: both of the previous screen's tickers must be gone.
    socket.deliver({ type: "state", view: viewWith({ phase: "lobby" }) });
    step();
    step();
    expect(counts).toEqual([1, 1]);
  });

  it("drives a countdown from a server deadline", async () => {
    const seen: { left: number; progress: number }[] = [];
    const { socket } = await mount({
      render: (view, context) => {
        (
          context as {
            countdown(
              deadline: number | null,
              windowMs: number,
              onFrame: (left: number, progress: number) => void,
            ): void;
          }
        ).countdown(view.buzzClosesAt, 10_000, (left, progress) =>
          seen.push({ left, progress }),
        );
        return document.createTextNode("x");
      },
    });
    socket.emit("open");
    socket.deliver({
      type: "state",
      view: viewWith({ phase: "board", buzzClosesAt: Date.now() + 5_000 }),
    });

    step();
    const frame = seen.at(-1)!;
    // Roughly five seconds left of a ten second window, so about half drained.
    expect(frame.left).toBeGreaterThan(4);
    expect(frame.left).toBeLessThanOrEqual(5);
    expect(frame.progress).toBeGreaterThan(0.4);
    expect(frame.progress).toBeLessThanOrEqual(0.5);
  });
});

/*
 * Every deadline, not just the ones that existed when this was written.
 *
 * A new clock added to `ClientView` and forgotten here rebuilds every surface
 * whenever it is armed, which tears live controls out from under whoever is
 * using them. Asserted by name so adding one to the view and not to the
 * exclusion list fails here rather than on a television.
 */
describe("viewSignature and the clocks", () => {
  const DEADLINES = [
    "buzzOpensAt",
    "buzzClosesAt",
    "answerDueAt",
    "finalDueAt",
    "pickDueAt",
    "wagerDueAt",
    "autoDueAt",
  ] as const;

  /*
   * The value is a tick and must not rebuild anything - that is the invariant
   * countdowns exist to protect.
   */
  it("ignores a running clock's value changing", async () => {
    const { viewSignature } = await import("./surface.js");
    for (const key of DEADLINES) {
      expect(viewSignature(viewWith({ [key]: 2_000 }))).toBe(
        viewSignature(viewWith({ [key]: 999_999 })),
      );
    }
  });

  /*
   * Whether it is running at all is shape, and must. `startWriting` changes
   * `finalDueAt` and nothing else in the whole view; with the deadline excluded
   * outright, no surface redrew and the host's button sat there looking dead.
   */
  it("notices a clock starting or stopping", async () => {
    const { viewSignature } = await import("./surface.js");
    for (const key of DEADLINES) {
      expect(viewSignature(viewWith({ [key]: 2_000 }))).not.toBe(
        viewSignature(viewWith({ [key]: null })),
      );
    }
  });

  it("still notices something that is not a clock", async () => {
    const { viewSignature } = await import("./surface.js");
    expect(viewSignature(viewWith({ phase: "podium" }))).not.toBe(
      viewSignature(viewWith()),
    );
  });
});
