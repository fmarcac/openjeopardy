/**
 * Countdown plumbing.
 *
 * The rule this file exists to enforce: **a ticking clock must never cause a
 * re-render.** Rebuilding a subtree ten times a second tears buttons out from
 * under the cursor mid-hover, restarts every CSS transition, and drops focus -
 * which reads as the interface flashing and misbehaving.
 *
 * So countdowns run on one shared animation frame loop and write directly into
 * text nodes and CSS custom properties. The DOM is only rebuilt when the game
 * actually changes state.
 */

type Tick = (now: number) => void;

const subscribers = new Set<Tick>();
let running = false;

function frame(): void {
  if (subscribers.size === 0) {
    running = false;
    return;
  }
  const now = performance.now();
  for (const tick of subscribers) tick(now);
  requestAnimationFrame(frame);
}

/** Run `tick` once per animation frame. Returns an unsubscribe function. */
export function onTick(tick: Tick): () => void {
  subscribers.add(tick);
  if (!running) {
    running = true;
    requestAnimationFrame(frame);
  }
  return () => subscribers.delete(tick);
}

/**
 * Converts server deadlines into a local countdown.
 *
 * Every client measures its offset from the server clock (see `net.ts`), so a
 * deadline the server issued as an absolute instant becomes an accurate local
 * countdown without the server having to push a frame per tick.
 */
export class Countdown {
  constructor(private readonly serverNow: () => number) {}

  /** Seconds left until a server-clock deadline, floored at zero. */
  remaining(deadline: number | null): number {
    if (deadline === null) return 0;
    return Math.max(0, (deadline - this.serverNow()) / 1000);
  }

  /** 0 → 1 across a window, for driving a bar or a ring. */
  progress(deadline: number | null, windowMs: number): number {
    if (deadline === null || windowMs <= 0) return 0;
    const left = (deadline - this.serverNow()) / windowMs;
    return Math.min(1, Math.max(0, left));
  }
}

/** A short buzz in the hand - the most precise cue a phone can give. */
export function vibrate(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported, or blocked without a gesture - the colour still carries it */
  }
}
