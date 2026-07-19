/**
 * @vitest-environment happy-dom
 *
 * Countdown plumbing.
 *
 * Two things here are easy to get wrong and hard to notice in the room: a
 * countdown that reads a second off because the deadline is on the server
 * clock, and a frame loop that keeps running after the last countdown is gone
 * (a phone left on the lobby screen would burn battery forever).
 *
 * The frame loop is driven by a stub queue rather than real animation frames -
 * happy-dom's frames fire on a timer, and a test that waits on wall-clock time
 * is a test that fails on a loaded machine.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Countdown, vibrate, handlerDelayMs } from "./clock.js";

/** A hand-cranked `requestAnimationFrame`: nothing runs until `step` is called. */
function createFrameQueue() {
  let pending: FrameRequestCallback[] = [];
  let handle = 0;
  let now = 0;
  return {
    request(callback: FrameRequestCallback): number {
      pending.push(callback);
      handle += 1;
      return handle;
    },
    /** Run everything queued for one frame; callbacks queued by it wait for the next. */
    step(): void {
      const due = pending;
      pending = [];
      now += 16;
      for (const callback of due) callback(now);
    },
    get depth(): number {
      return pending.length;
    },
  };
}

describe("Countdown", () => {
  // A serverNow the test moves by hand, standing in for the measured offset.
  let serverNow = 0;
  const clock = new Countdown(() => serverNow);

  beforeEach(() => {
    serverNow = 1_000_000;
  });

  describe("remaining", () => {
    it("counts the seconds down to a server-clock deadline", () => {
      expect(clock.remaining(serverNow + 5000)).toBe(5);
      serverNow += 2000;
      expect(clock.remaining(serverNow + 3000)).toBe(3);
    });

    it("keeps the fractional part so the display can round it", () => {
      expect(clock.remaining(serverNow + 4500)).toBe(4.5);
    });

    /**
     * The deadline passes on every clue, and the loop keeps ticking for a frame
     * or two afterwards. Negative seconds would render as `-0` on the ring.
     */
    it("floors at zero once the deadline is past", () => {
      expect(clock.remaining(serverNow)).toBe(0);
      expect(clock.remaining(serverNow - 9000)).toBe(0);
    });

    it("reads no deadline as nothing left", () => {
      expect(clock.remaining(null)).toBe(0);
    });
  });

  describe("progress", () => {
    it("is full at the start of the window and empty at the deadline", () => {
      expect(clock.progress(serverNow + 5000, 5000)).toBe(1);
      expect(clock.progress(serverNow, 5000)).toBe(0);
    });

    it("falls proportionally across the window", () => {
      expect(clock.progress(serverNow + 2500, 5000)).toBe(0.5);
      expect(clock.progress(serverNow + 1000, 5000)).toBe(0.2);
    });

    /**
     * Clamped at both ends because the value is written straight into a CSS
     * custom property that scales a bar - out of range would overflow the track.
     */
    it("clamps a deadline beyond the window and one already past", () => {
      expect(clock.progress(serverNow + 9000, 5000)).toBe(1);
      expect(clock.progress(serverNow - 9000, 5000)).toBe(0);
    });

    it("reads no deadline as empty", () => {
      expect(clock.progress(null, 5000)).toBe(0);
    });

    // A zero window would otherwise divide by zero and land on Infinity/NaN.
    it("reads a missing or nonsensical window as empty", () => {
      expect(clock.progress(serverNow + 5000, 0)).toBe(0);
      expect(clock.progress(serverNow + 5000, -5000)).toBe(0);
    });
  });
});

describe("onTick", () => {
  let frames: ReturnType<typeof createFrameQueue>;
  // Re-imported per test: the loop's `running` flag is module-level state, and
  // one test leaking it into the next is exactly the bug these tests guard.
  let onTick: typeof import("./clock.js").onTick;

  beforeEach(async () => {
    frames = createFrameQueue();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.request(callback),
    );
    vi.resetModules();
    ({ onTick } = await import("./clock.js"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("runs a subscriber once per frame", () => {
    let ticks = 0;
    onTick(() => (ticks += 1));

    frames.step();
    expect(ticks).toBe(1);
    frames.step();
    expect(ticks).toBe(2);
  });

  it("hands the subscriber a timestamp", () => {
    const times: number[] = [];
    onTick((now) => times.push(now));

    frames.step();
    expect(times).toHaveLength(1);
    expect(times[0]).toBeTypeOf("number");
  });

  /**
   * One shared loop, not one per countdown - the board can have a clue timer, a
   * buzz window and six podium rings live at the same time.
   */
  it("drives every subscriber from a single frame request", () => {
    const seen: string[] = [];
    onTick(() => seen.push("a"));
    onTick(() => seen.push("b"));

    expect(frames.depth).toBe(1);
    frames.step();
    expect(seen).toEqual(["a", "b"]);
    expect(frames.depth).toBe(1);
  });

  it("stops running a subscriber after it unsubscribes", () => {
    let kept = 0;
    let dropped = 0;
    onTick(() => (kept += 1));
    const stop = onTick(() => (dropped += 1));

    frames.step();
    stop();
    frames.step();

    expect(kept).toBe(2);
    expect(dropped).toBe(1);
  });

  /**
   * The reason the loop checks for an empty subscriber set: a phone parked on a
   * screen with no countdown must not hold an animation frame open all night.
   */
  it("stops the shared loop once the last subscriber leaves", () => {
    const stop = onTick(() => {});
    frames.step();
    expect(frames.depth).toBe(1);

    stop();
    frames.step(); // the loop notices it is empty on its next frame
    expect(frames.depth).toBe(0);
  });

  it("starts the loop again for a subscriber that arrives after it stopped", () => {
    onTick(() => {})();
    frames.step();
    expect(frames.depth).toBe(0);

    let ticks = 0;
    onTick(() => (ticks += 1));
    expect(frames.depth).toBe(1);
    frames.step();
    expect(ticks).toBe(1);
  });
});

describe("vibrate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("buzzes through the navigator when it is supported", () => {
    const buzz = vi.fn();
    vi.stubGlobal("navigator", { vibrate: buzz });

    vibrate(40);
    expect(buzz).toHaveBeenCalledWith(40);

    vibrate([20, 40, 20]);
    expect(buzz).toHaveBeenCalledWith([20, 40, 20]);
  });

  /**
   * Desktop browsers have no Vibration API at all, and mobile ones throw or
   * refuse it without a user gesture. A buzz is a nicety layered on top of the
   * colour change, so every one of those cases has to be a silent no-op.
   */
  it("does nothing when the navigator has no vibration support", () => {
    vi.stubGlobal("navigator", {});
    expect(() => vibrate(40)).not.toThrow();
  });

  it("does nothing when there is no navigator at all", () => {
    vi.stubGlobal("navigator", undefined);
    expect(() => vibrate(40)).not.toThrow();
  });

  it("swallows a navigator that refuses the buzz", () => {
    vi.stubGlobal("navigator", {
      vibrate: () => {
        throw new Error("blocked without a user gesture");
      },
    });
    expect(() => vibrate(40)).not.toThrow();
  });
});

/**
 * The gap between a finger landing and JavaScript running.
 *
 * Subtracted from a press time so that a busy main thread is not charged to the
 * player's reaction. It has to fail closed: a wrong answer here invents a
 * faster reaction than actually happened, which is worse than not correcting at
 * all - it would hand the clue to whoever's phone stuttered most.
 */
describe("handlerDelayMs", () => {
  const at = (timeStamp: number) => ({ timeStamp }) as Event;

  it("measures a plausible delay", () => {
    const delay = 40;
    const event = at(Date.now() - performance.timeOrigin - delay);
    expect(handlerDelayMs(event)).toBeGreaterThan(delay - 15);
    expect(handlerDelayMs(event)).toBeLessThan(delay + 15);
  });

  it("ignores a synthetic event with no timestamp", () => {
    expect(handlerDelayMs(at(0))).toBe(0);
  });

  it("ignores an event stamped in epoch milliseconds", () => {
    // Some older browsers used epoch ms here rather than a high-resolution
    // offset. Treating that as a delay would credit an impossible reaction.
    expect(handlerDelayMs(at(Date.now()))).toBe(0);
  });

  it("ignores an event from the future", () => {
    expect(handlerDelayMs(at(Date.now() - performance.timeOrigin + 500))).toBe(
      0,
    );
  });

  it("ignores an implausibly large delay", () => {
    expect(
      handlerDelayMs(at(Date.now() - performance.timeOrigin - 5_000)),
    ).toBe(0);
  });
});
