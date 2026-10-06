// Cyber FX — the 2advanced-style ambient layer (spec:
// docs/superpowers/specs/2026-09-22-cyber-fx-design.md). Policy only: reads
// the prefs and drives renderer-owned realizations.
import { setScreenAmbience } from "../../sdk/platform/renderer/dom/screen-ambience.ts";
import { prefersReducedMotion } from "../../sdk/platform/preferences.ts";
import { cyberFx, TOPIC_FX_CHANGED } from "../../sdk/system/appearance/internal/window-effects.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { installCyberSounds } from "./sounds.ts";

/** Re-apply the overlay from the current prefs (panel toggles call this). */
export function applyCyberFx(): void {
  const on = cyberFx();
  setScreenAmbience({ scanlines: on, sweep: on && !prefersReducedMotion() });
}

/** Overlay on as early as the taskbar exists; it follows the Cyber FX
 *  setting from then on, whoever changes it (the panel or a program). */
export function installCyberFx(): void {
  applyCyberFx();
  busOn<{ name: string }>(TOPIC_FX_CHANGED, ({ name }) => {
    if (name === "cyber") applyCyberFx();
  });
}

let soundsInstalled = false;
// Open cues stay off until the font-ready batch has revealed. That batch
// runs up to 500 ms after fonts load, which can be after the curtain lifts,
// and those arrivals are boot mounts, not a gesture.
let bootOpenCues = false;

/** The deferred boot reveals have played. Later window arrivals may tick. */
export function releaseBootOpenCues(): void {
  bootOpenCues = true;
}

/** Sounds arm only after the desktop is revealed, so boot-time mounts
 *  (startup items, restored windows) never tick. Open cues wait one step
 *  longer, for `releaseBootOpenCues`. */
export function armCyberSounds(): void {
  if (soundsInstalled) return;
  soundsInstalled = true;
  installCyberSounds(() => bootOpenCues);
}
