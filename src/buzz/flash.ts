/**
 * A colour across the whole phone, for a moment the player must not miss.
 *
 * The companion to `haptics.ts`, and the half that always works. No browser on
 * iOS implements the Vibration API, so on half the handsets in a room the buzz
 * is simply not there - which means anything that exists *only* as a haptic
 * does not exist at all for those players. Every cue in the hand has a cue on
 * the glass behind it, and this is where the ones that had no other visual live.
 *
 * Deliberately outside the render: these are moments that *happened*, not states
 * the phone is in. Putting them in the view would mean a reconnecting phone
 * replaying somebody's ruling from a minute ago, and it would rebuild the
 * buzzer - which the player may already be holding for the next clue.
 */

import { h } from "../client/dom.js";

export type Flash = "correct" | "wrong" | "turn";

export function flash(variant: Flash): void {
  const element = h("div", { class: `ruling-flash ruling-flash--${variant}` });
  document.body.append(element);
  // Torn down by the animation itself rather than a timer, so a phone that
  // backgrounds mid-flash does not come back to a screen still covered in red.
  element.addEventListener("animationend", () => element.remove(), {
    once: true,
  });
}
