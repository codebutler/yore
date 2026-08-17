// Card-entry visual effects. playTransition animates the freshly-rendered
// card element through the platform's `HTMLElement.animate` (Web Animations API one
// layer down — no DOM Keyframe type crosses the boundary); the effect ids
// come from model.js's TRANSITIONS. Used by play.js + present.js after they
// render the destination card, which hand the card element across as a typed
// `HTMLElement` (both are true DOM drivers, `tsconfig.drivers.json` — they build the
// card with `document.createElement` and wrap it once via `direct native element` before
// calling in). clip-path / opacity only — no box movement — so the card's
// own `overflow: hidden` clipping is unaffected.

import { type AnimFrame } from "../../../sdk/platform/dom.ts";

export function playTransition(cardEl: HTMLElement | null, effect: string) {
  if (!cardEl || !effect || effect === "none") return;
  let frames: AnimFrame[];
  if (effect === "dissolve") {
    frames = [{ opacity: 0 }, { opacity: 1 }];
  } else if (effect === "wipe") {
    frames = [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }];
  } else if (effect === "iris") {
    frames = [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(75% at 50% 50%)" }];
  } else {
    return;
  }
  try {
    void cardEl.animate(frames, { duration: 320, easing: "ease-out" });
  } catch {
    /* Web Animations unavailable — fall back to an instant cut. */
  }
}
