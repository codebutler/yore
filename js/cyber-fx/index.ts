// Cyber FX — the 2advanced-style ambient layer (spec:
// docs/superpowers/specs/2026-09-22-cyber-fx-design.md). Policy only: reads
// the prefs and drives renderer-owned realizations.
import { setScreenAmbience } from "../../sdk/platform/renderer/screen-ambience.ts";
import { prefersReducedMotion } from "../../sdk/platform/preferences.ts";
import { cyberFx } from "../window-effects/prefs.ts";
import { installCyberSounds } from "./sounds.ts";

/** Re-apply the overlay from the current prefs (panel toggles call this). */
export function applyCyberFx(): void {
  const on = cyberFx();
  setScreenAmbience({ scanlines: on, sweep: on && !prefersReducedMotion() });
}

/** Overlay on as early as the taskbar exists. */
export function installCyberFx(): void {
  applyCyberFx();
}

let soundsInstalled = false;
/** Sounds arm only after the desktop is revealed, so boot-time mounts
 *  (startup items, restored windows) never tick. */
export function armCyberSounds(): void {
  if (soundsInstalled) return;
  soundsInstalled = true;
  installCyberSounds();
}
