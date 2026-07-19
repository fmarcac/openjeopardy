/**
 * Levelling the recordings against each other.
 *
 * The five cues as shipped span thirteen LUFS - the Daily Double sting is
 * roughly four times the perceived loudness of the "correct" chime - which made
 * every gain in `cues.ts` meaningless, since it was being applied on top of an
 * unknown starting point. This is what separates "how loud is this recording"
 * from "how loud should this cue be".
 */

import { describe, expect, it } from "vitest";

import { levelGainFor } from "./samples.js";

/** Just enough of an `AudioBuffer` for the measurement to run on. */
function buffer(amplitude: number, channels = 1, frames = 8_192): AudioBuffer {
  const data = new Float32Array(frames);
  // A square wave, so the RMS is exactly the amplitude and the arithmetic in
  // these tests is checkable by hand.
  for (let i = 0; i < frames; i += 1)
    data[i] = i % 2 === 0 ? amplitude : -amplitude;

  return {
    numberOfChannels: channels,
    length: frames,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

describe("levelGainFor", () => {
  it("leaves a recording already at the target alone", () => {
    // TARGET_RMS is 0.12, so a 0.12 square wave needs no help.
    expect(levelGainFor(buffer(0.12))).toBeCloseTo(1, 2);
  });

  it("lifts a quiet recording and pulls a loud one down", () => {
    expect(levelGainFor(buffer(0.03))).toBeGreaterThan(1);
    expect(levelGainFor(buffer(0.5))).toBeLessThan(1);
  });

  /** The point of the exercise: two very different files end up matched. */
  it("brings two recordings far apart to the same level", () => {
    const quiet = 0.02;
    const loud = 0.4;
    expect(quiet * levelGainFor(buffer(quiet))).toBeCloseTo(
      loud * levelGainFor(buffer(loud)),
      3,
    );
  });

  /*
   * Past the clamps the file is wrong, not the level. Amplifying near-silence
   * into noise is worse than a cue nobody hears.
   */
  it("refuses to amplify silence into noise", () => {
    expect(levelGainFor(buffer(0.0000001))).toBeLessThanOrEqual(6);
    expect(levelGainFor(buffer(0))).toBe(1);
  });

  it("refuses to squash a hot recording to nothing", () => {
    expect(levelGainFor(buffer(1))).toBeGreaterThanOrEqual(0.15);
  });

  it("measures every channel, not just the first", () => {
    // Stereo of the same material must land on the same answer as mono.
    expect(levelGainFor(buffer(0.05, 2))).toBeCloseTo(
      levelGainFor(buffer(0.05, 1)),
      5,
    );
  });
});
