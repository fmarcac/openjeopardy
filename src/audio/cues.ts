/**
 * Every sound in the game, synthesized at runtime. No audio files ship with
 * this project and none are fetched.
 *
 * That is partly a nicety - no assets, no loading, no CORS - and partly a legal
 * necessity: the show's cues, and the Final Jeopardy! think music in particular,
 * are somebody's copyrighted property. The think cue below is an original waltz
 * written to fill the same 30 seconds and do the same job to a room. It is not
 * a transcription of anything.
 */

type Wave = OscillatorType;

interface ToneSpec {
  freq: number;
  /** Seconds from now. */
  at?: number;
  dur?: number;
  type?: Wave;
  gain?: number;
  /** Slide to this frequency across the note. */
  glideTo?: number;
  attack?: number;
}

/** Equal-tempered pitch, A4 = 440. */
const NOTES: Record<string, number> = {
  C3: 130.81,
  D3: 146.83,
  Eb3: 155.56,
  E3: 164.81,
  F3: 174.61,
  G3: 196.0,
  Ab3: 207.65,
  A3: 220.0,
  Bb3: 233.08,
  B3: 246.94,
  C4: 261.63,
  D4: 293.66,
  Eb4: 311.13,
  E4: 329.63,
  F4: 349.23,
  G4: 392.0,
  Ab4: 415.3,
  A4: 440.0,
  Bb4: 466.16,
  B4: 493.88,
  C5: 523.25,
  D5: 587.33,
  Eb5: 622.25,
  E5: 659.26,
  F5: 698.46,
  G5: 783.99,
  A5: 880.0,
  Bb5: 932.33,
  C6: 1046.5,
};

const n = (name: string): number => NOTES[name] ?? 440;

export class AudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Nodes belonging to the think cue, so it can be stopped early. */
  private thinkNodes: AudioScheduledSourceNode[] = [];
  private muted = false;

  /**
   * Browsers require a user gesture before audio will play. The host clicking
   * "Start the game" is that gesture; every surface calls this on first input.
   */
  unlock(): void {
    if (!this.context) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) return;
      this.context = new Ctor();
      this.master = this.context.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.context.destination);
    }
    void this.context.resume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 0.55;
  }

  isMuted(): boolean {
    return this.muted;
  }

  private tone(spec: ToneSpec): OscillatorNode | null {
    if (!this.context || !this.master) return null;
    const { currentTime } = this.context;
    const start = currentTime + (spec.at ?? 0);
    const dur = spec.dur ?? 0.2;
    const attack = spec.attack ?? 0.008;

    const osc = this.context.createOscillator();
    osc.type = spec.type ?? "sine";
    osc.frequency.setValueAtTime(spec.freq, start);
    if (spec.glideTo)
      osc.frequency.exponentialRampToValueAtTime(spec.glideTo, start + dur);

    const envelope = this.context.createGain();
    // Exponential ramps can't reach zero, hence the small floor.
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(
      spec.gain ?? 0.3,
      start + attack,
    );
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(envelope).connect(this.master);
    osc.start(start);
    osc.stop(start + dur + 0.02);
    return osc;
  }

  /** Filtered noise, for anything percussive. */
  private noise(
    at: number,
    dur: number,
    frequency: number,
    q = 1,
    gain = 0.3,
  ): void {
    if (!this.context || !this.master) return;
    const start = this.context.currentTime + at;
    const frames = Math.floor(this.context.sampleRate * dur);
    const buffer = this.context.createBuffer(
      1,
      frames,
      this.context.sampleRate,
    );
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;

    const source = this.context.createBufferSource();
    source.buffer = buffer;

    const filter = this.context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = frequency;
    filter.Q.value = q;

    const envelope = this.context.createGain();
    envelope.gain.setValueAtTime(gain, start);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    source.connect(filter).connect(envelope).connect(this.master);
    source.start(start);
    source.stop(start + dur);
  }

  // --- The cues -------------------------------------------------------------

  /** Someone rang in. Bright, immediate, unmistakable across a loud room. */
  buzz(): void {
    this.tone({ freq: n("A5"), dur: 0.28, type: "square", gain: 0.18 });
    this.tone({ freq: n("E5"), dur: 0.3, type: "triangle", gain: 0.22 });
  }

  /** Correct. Two notes up - the shape of "yes". */
  correct(): void {
    this.tone({ freq: n("E5"), dur: 0.12, type: "sine", gain: 0.28 });
    this.tone({ freq: n("A5"), at: 0.1, dur: 0.34, type: "sine", gain: 0.3 });
    this.tone({
      freq: n("C6"),
      at: 0.1,
      dur: 0.34,
      type: "triangle",
      gain: 0.12,
    });
  }

  /** Wrong. A flat descending pair, deliberately unmusical. */
  wrong(): void {
    this.tone({
      freq: n("E3"),
      dur: 0.34,
      type: "sawtooth",
      gain: 0.2,
      glideTo: n("C3"),
    });
    this.tone({ freq: n("Bb3"), dur: 0.34, type: "square", gain: 0.1 });
  }

  /** Out of time. Harsher than a wrong answer, and longer. */
  timeUp(): void {
    this.tone({
      freq: 180,
      dur: 0.55,
      type: "sawtooth",
      gain: 0.22,
      glideTo: 90,
    });
    this.noise(0, 0.5, 260, 0.7, 0.12);
  }

  /** Buzzed in early. A dull thud - nothing rewarding about it. */
  lockout(): void {
    this.tone({
      freq: 110,
      dur: 0.16,
      type: "square",
      gain: 0.16,
      glideTo: 70,
    });
  }

  /** The buzzers just opened. Barely there - a cue, not an event. */
  buzzersOpen(): void {
    this.tone({ freq: n("D5"), dur: 0.07, type: "sine", gain: 0.1 });
  }

  /** A clue coming up out of the board. */
  clueOpened(): void {
    this.noise(0, 0.22, 900, 0.6, 0.07);
    this.tone({
      freq: n("C4"),
      dur: 0.2,
      type: "sine",
      gain: 0.09,
      glideTo: n("G4"),
    });
  }

  /** Daily Double. The one genuinely loud moment on the board. */
  dailyDouble(): void {
    const riff = ["C4", "E4", "G4", "C5", "E5", "G5", "C6"];
    riff.forEach((note, i) => {
      this.tone({
        freq: n(note),
        at: i * 0.055,
        dur: 0.42,
        type: "square",
        gain: 0.14,
      });
    });
    this.tone({ freq: n("C3"), at: 0, dur: 0.9, type: "triangle", gain: 0.22 });
    this.noise(0, 0.6, 3200, 0.4, 0.05);
  }

  roundEnd(): void {
    ["C4", "F4", "A4", "C5"].forEach((note, i) => {
      this.tone({
        freq: n(note),
        at: i * 0.09,
        dur: 0.7,
        type: "triangle",
        gain: 0.16,
      });
    });
  }

  gameOver(): void {
    ["F3", "A3", "C4", "F4", "A4", "C5", "F5"].forEach((note, i) => {
      this.tone({
        freq: n(note),
        at: i * 0.07,
        dur: 1.6,
        type: "triangle",
        gain: 0.14,
      });
    });
  }

  /**
   * The Final Jeopardy! think cue: an original 30-second waltz.
   *
   * 3/4 at 100bpm - 0.6s a beat, 1.8s a bar, ~16 bars plus a two-beat button.
   * A walking bass on the downbeat with chord stabs on two and three, and a
   * melody that keeps rising and failing to resolve until the last bar. The job
   * is to make thirty seconds feel long, so the harmony never sits still.
   */
  finalThink(): void {
    if (!this.context) return;
    this.stopFinalThink();

    const beat = 0.6;
    const bar = beat * 3;

    // i - VI - III - VII in C minor, twice, then a turn toward the close.
    const progression: { root: string; chord: string[] }[] = [
      { root: "C3", chord: ["Eb4", "G4"] },
      { root: "Ab3", chord: ["C4", "Eb4"] },
      { root: "Eb3", chord: ["G4", "Bb4"] },
      { root: "Bb3", chord: ["D4", "F4"] },
      { root: "C3", chord: ["Eb4", "G4"] },
      { root: "Ab3", chord: ["C4", "Eb4"] },
      { root: "F3", chord: ["Ab4", "C5"] },
      { root: "G3", chord: ["B3", "D4"] },
      { root: "C3", chord: ["Eb4", "G4"] },
      { root: "Ab3", chord: ["C4", "Eb4"] },
      { root: "Eb3", chord: ["G4", "Bb4"] },
      { root: "Bb3", chord: ["D4", "F4"] },
      { root: "Ab3", chord: ["C4", "Eb4"] },
      { root: "F3", chord: ["Ab4", "C5"] },
      { root: "G3", chord: ["B3", "D4"] },
      { root: "C3", chord: ["Eb4", "G4"] },
    ];

    // One note per bar, climbing and then giving way at the end.
    const melody = [
      "G4",
      "Eb4",
      "C5",
      "Bb4",
      "G4",
      "Ab4",
      "C5",
      "B4",
      "C5",
      "Eb5",
      "G5",
      "F5",
      "Eb5",
      "C5",
      "D5",
      "C5",
    ];

    // Keep every oscillator so the cue can be cut short when the host moves on.
    const keep = (osc: OscillatorNode | null) => {
      if (osc) this.thinkNodes.push(osc);
    };

    progression.forEach((step, i) => {
      const at = i * bar;
      keep(
        this.tone({
          freq: n(step.root),
          at,
          dur: 0.5,
          type: "triangle",
          gain: 0.16,
        }),
      );
      for (const beatIndex of [1, 2]) {
        for (const note of step.chord) {
          keep(
            this.tone({
              freq: n(note),
              at: at + beat * beatIndex,
              dur: 0.26,
              type: "sine",
              gain: 0.07,
            }),
          );
        }
      }
      const melodyNote = melody[i];
      if (melodyNote) {
        keep(
          this.tone({
            freq: n(melodyNote),
            at,
            dur: bar * 0.85,
            type: "triangle",
            gain: 0.11,
          }),
        );
      }
    });

    // Time's up: the waltz stops mid-phrase rather than resolving.
    const end = progression.length * bar;
    keep(
      this.tone({
        freq: n("C4"),
        at: end,
        dur: 0.9,
        type: "triangle",
        gain: 0.2,
      }),
    );
    keep(
      this.tone({ freq: n("G3"), at: end, dur: 0.9, type: "sine", gain: 0.14 }),
    );
  }

  stopFinalThink(): void {
    for (const node of this.thinkNodes) {
      try {
        node.stop();
      } catch {
        /* already finished */
      }
    }
    this.thinkNodes = [];
  }
}

export const audio = new AudioEngine();
