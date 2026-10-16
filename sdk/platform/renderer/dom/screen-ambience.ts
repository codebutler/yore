// Renderer-owned full-screen ambience overlay (Cyber FX scanlines + sweep).
//
// Body-level, OUTSIDE #yore-screen on purpose: under html-in-canvas hosts
// the screen host paints its children into its canvas, so an animated child
// there would repaint the whole screen host every frame (the idle loop PR
// #978 removed). This element sits above the screen host (z 0) and the
// browser composites its CSS animation itself. Never captured by window,
// cube, or saver snapshots. Its look is SCREEN_AMBIENCE_LOOK, as one inline
// background and, for the sweep, an inline band with a generated keyframe.

import { SCREEN_AMBIENCE_LOOK as L, type ScreenAmbience } from "../../screen-ambience.ts";
import { Z_LAYERS } from "../../z-bands.ts";
import { cssColor } from "./css-color.ts";

const accent = (opacity: number) => cssColor({ token: "accent", opacity });
const SCANLINES = `repeating-linear-gradient(0deg, transparent 0px, transparent ${L.scanlinePeriod - 1}px, ${accent(L.scanlineOpacity)} ${L.scanlinePeriod - 1}px, ${accent(L.scanlineOpacity)} ${L.scanlinePeriod}px), radial-gradient(ellipse at center, transparent ${L.glowFrom}%, ${accent(L.glowOpacity)} 100%)`;
const SWEEP_KEYFRAMES = "yore-ambience-sweep";
const SWEEP_CSS = `@keyframes ${SWEEP_KEYFRAMES} { from { transform: translateY(-${L.sweepHeight}px); } to { transform: translateY(100vh); } }`;

let overlay: HTMLDivElement | null = null;
let sweep: HTMLDivElement | null = null;

export function setDomScreenAmbience(a: ScreenAmbience): void {
  if (!a.scanlines && !a.sweep) {
    overlay?.remove();
    overlay = null;
    sweep = null;
    return;
  }
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "yore-ambience";
    overlay.setAttribute("aria-hidden", "true");
    Object.assign(overlay.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: String(Z_LAYERS.vignette),
      overflow: "hidden",
    });
    const keyframes = document.createElement("style");
    keyframes.textContent = SWEEP_CSS;
    sweep = document.createElement("div");
    Object.assign(sweep.style, {
      position: "absolute",
      left: "0",
      right: "0",
      top: "0",
      height: `${L.sweepHeight}px`,
      background: `linear-gradient(180deg, transparent, ${accent(L.sweepOpacity)} 50%, transparent)`,
      willChange: "transform",
      animation: `${SWEEP_KEYFRAMES} ${L.sweepMs}ms linear infinite`,
    });
    overlay.append(keyframes, sweep);
    document.body.append(overlay);
  }
  overlay.style.background = a.scanlines ? SCANLINES : "";
  sweep!.style.display = a.sweep ? "" : "none";
}
