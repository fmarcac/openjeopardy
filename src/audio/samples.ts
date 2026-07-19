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

/**
 * The level every recording is brought to before anything else touches it.
 *
 * The five files as shipped span thirteen LUFS - the Daily Double sting is
 * roughly four times the perceived loudness of the "correct" chime - so the
 * gains the callers ask for were being applied on top of an unknown starting
 * point and meant nothing. Levelling here separates the two questions: this
 * file decides how loud a *recording* is, and `cues.ts` decides how loud a
 * *cue* should be relative to the others.
 *
 * Measured as RMS, which is a crude stand-in for loudness but a good one across
 * material this similar, and unlike an offline pass it re-measures whatever
 * files are actually present - swap a cue for your own and it is levelled too.
 */
const TARGET_RMS = 0.12;
/**
 * How far levelling may push a file. A recording that is nearly silent should
 * not be amplified into noise, and one that is already hot should not be
 * squashed to nothing - past these the file is wrong, not the level.
 */
const MIN_LEVEL_GAIN = 0.15;
const MAX_LEVEL_GAIN = 6;

/**
 * The loudness of a decoded buffer, 0..1.
 *
 * Every channel, but only every 64th frame: a thirty-second stereo bed is over
 * two and a half million samples per channel, and the answer does not change.
 */
function measureRms(buffer: AudioBuffer): number {
  const STRIDE = 64;
  let sum = 0;
  let count = 0;

  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i += STRIDE) {
      const sample = data[i] ?? 0;
      sum += sample * sample;
      count += 1;
    }
  }

  return count === 0 ? 0 : Math.sqrt(sum / count);
}

/** What to multiply a buffer by to bring it to `TARGET_RMS`. */
export function levelGainFor(buffer: AudioBuffer): number {
  const rms = measureRms(buffer);
  if (rms <= 0) return 1;
  return Math.min(MAX_LEVEL_GAIN, Math.max(MIN_LEVEL_GAIN, TARGET_RMS / rms));
}

export class SampleBank {
  private buffers = new Map<SampleName, AudioBuffer>();
  /** What each recording has to be multiplied by to match the others. */
  private levels = new Map<SampleName, number>();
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
          const buffer = await context.decodeAudioData(bytes);
          this.buffers.set(name, buffer);
          this.levels.set(name, levelGainFor(buffer));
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
    // The caller's gain says how loud this cue should be *relative to the
    // others*; the level says what it takes to get this recording there.
    envelope.gain.value = gain * (this.levels.get(name) ?? 1);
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
