// Cyber FX — the 2advanced-style ambient layer (spec:
// docs/superpowers/specs/2026-09-22-cyber-fx-design.md). Policy only: reads
// the prefs and drives renderer-owned realizations.
import { screenAmbienceAvailable, setScreenAmbience } from "../../sdk/platform/screen-ambience.ts";
import { prefersReducedMotion } from "../../sdk/platform/preferences.ts";
import {
  fxEnabled,
  TOPIC_FX_CHANGED,
} from "../../sdk/system/appearance/internal/window-effects.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { installCyberSounds } from "./sounds.ts";

/** Re-apply the overlay from the current prefs (panel toggles call this). */
export function applyCyberFx(): void {
  // The Skia hosts have no ambience overlay yet; the rest of Cyber FX
  // (sounds, the boot readout) does not depend on it.
  if (!screenAmbienceAvailable()) return;
  setScreenAmbience({
    scanlines: fxEnabled("scanlines"),
    sweep: fxEnabled("sweep") && !prefersReducedMotion(),
  });
}

/** Overlay on as early as the taskbar exists; it follows the scanline and
 *  sweep settings from then on, whoever changes them. */
export function installCyberFx(): () => void {
  applyCyberFx();
  return busOn<{ name: string }>(TOPIC_FX_CHANGED, ({ name }) => {
    if (name === "scanlines" || name === "sweep") applyCyberFx();
  });
}

/** Sounds arm only after the desktop is revealed, so boot-time mounts
 *  (startup items, restored windows) never tick. Open cues wait one step
 *  longer, until `bootRevealed` settles: the host's deferred boot reveal
 *  (the browser's font-ready batch runs up to 500 ms after fonts load,
 *  which can be after the curtain lifts, and those arrivals are boot mounts,
 *  not a gesture). */
export function armCyberSounds(bootRevealed: Promise<void>): () => void {
  let openCues = false;
  const release = () => {
    openCues = true;
  };
  void bootRevealed.then(release, release);
  return installCyberSounds(() => openCues);
}
