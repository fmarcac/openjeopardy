/**
 * The recorded cues.
 *
 * Five files live in `public/audio/`. They are fetched once, decoded into
 * WebAudio buffers, and played through the same graph as the synthesized cues
 * so the two can be mixed and ducked against each other.
 *
 * **Every one of them is optional.** If a file is missing or fails to decode,
 * the caller falls back to the synthesized cue it shipped with (see `cues.ts`).
 * That is not defensive padding: it means the repository is playable with the
 * audio directory empty, which matters because these are broadcast recordings
 * and not everyone who clones this will have the right to them.
 */

export type SampleName =
  | "theme"
  | "times-up"
  | "correct"
  | "incorrect"
  | "daily-double";

const FILES: Record<SampleName, string> = {
  theme: "/audio/theme.mp3",
  "times-up": "/audio/times-up.mp3",
  correct: "/audio/correct.mp3",
  incorrect: "/audio/incorrect.mp3",
  "daily-double": "/audio/daily-double.mp3",
};

/** A sound that is currently playing and can be asked to stop. */
export interface Playing {
  stop(fadeSeconds?: number): void;
}

const SILENT: Playing = { stop() {} };

export class SampleBank {
  private buffers = new Map<SampleName, AudioBuffer>();
  /** Names we have already tried and failed, so we stop asking. */
  private missing = new Set<SampleName>();
  private loading: Promise<void> | null = null;

  constructor(
    private readonly context: () => AudioContext | null,
    private readonly destination: () => GainNode | null,
  ) {}

  /**
   * Fetch and decode everything, once.
   *
   * Called on the first user gesture rather than at import: decoding needs an
   * AudioContext, and a browser will not give you one until somebody clicks.
   */
  load(): Promise<void> {
    this.loading ??= this.loadAll();
    return this.loading;
  }

  private async loadAll(): Promise<void> {
    const context = this.context();
    if (!context) return;

    await Promise.all(
      (Object.keys(FILES) as SampleName[]).map(async (name) => {
        try {
          const response = await fetch(FILES[name]);
          if (!response.ok) throw new Error(String(response.status));
          const bytes = await response.arrayBuffer();
          this.buffers.set(name, await context.decodeAudioData(bytes));
        } catch {
          // No file, or not decodable here. The synthesized cue covers it.
          this.missing.add(name);
        }
      }),
    );
  }

  has(name: SampleName): boolean {
    return this.buffers.has(name);
  }

  /**
   * Play a sample. Returns a handle that can stop it early - the think music
   * has to stop the instant a host rules, not run on over the next clue.
   */
  play(
    name: SampleName,
    { gain = 1, loop = false, offset = 0 } = {},
  ): Playing {
    const context = this.context();
    const destination = this.destination();
    const buffer = this.buffers.get(name);
    if (!context || !destination || !buffer) return SILENT;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;

    const envelope = context.createGain();
    envelope.gain.value = gain;
    source.connect(envelope).connect(destination);
    // Wrap rather than clamp, so a caller asking for a start point past the end
    // of the track gets music rather than silence.
    source.start(0, buffer.duration > 0 ? offset % buffer.duration : 0);

    let stopped = false;
    return {
      stop(fadeSeconds = 0.25) {
        if (stopped) return;
        stopped = true;
        const now = context.currentTime;
        try {
          // Fade rather than cut: a 32-second orchestral bed chopped mid-note
          // is more jarring than the silence it is making room for.
          envelope.gain.cancelScheduledValues(now);
          envelope.gain.setValueAtTime(envelope.gain.value, now);
          envelope.gain.linearRampToValueAtTime(0.0001, now + fadeSeconds);
          source.stop(now + fadeSeconds + 0.02);
        } catch {
          /* already finished */
        }
      },
    };
  }
}
