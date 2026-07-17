// Card-entry visual effects. playTransition animates the freshly-rendered
// card element with the Web Animations API; the effect ids come from
// model.js's TRANSITIONS. Used by play.js + present.js after they render
// the destination card. clip-path / opacity only — no box movement — so
// the card's own `overflow: hidden` clipping is unaffected.

export function playTransition(cardEl: HTMLDivElement, effect: string) {
  if (!cardEl || !effect || effect === "none") return;
  let frames;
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
    cardEl.animate(frames, { duration: 320, easing: "ease-out" });
  } catch {
    /* Web Animations unavailable — fall back to an instant cut. */
  }
}
