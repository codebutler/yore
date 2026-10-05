// Audio POLICY: the desktop-wide master volume/mute preference (persisted +
// mirrored on the bus) and the system beep.
//
// The Web Audio MECHANISM — the single AudioContext, the master gain, the
// analysers, the DOM-free readers over them, worklet-module loading, and the
// PCM/mix/DAC scheduling buses — lives one layer down in
// `sdk/platform/audio.ts`, so that nothing under `sdk/` has to import upward
// into `js/` to reach an AudioContext (see that file's header for the full
// mechanism/policy line). Import the plumbing from there; import the
// preferences and the beep from here.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.ts + apps/amp/backend-*.ts) — neither this
// module nor the platform one knows anything about them.

import { storage } from "./prefs/app-state.ts";
import { property as busProperty } from "./bus.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { playSystemTone, setMasterGainValue } from "../platform/audio.ts";

export const TOPIC_AUDIO = "yore.audio";

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v: number) {
  if (!Number.isFinite(v)) throw new RangeError("Volume must be finite");
  return Math.max(0, Math.min(1, v));
}
let desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
let muted = storage.getBool("yore-muted", false);

// Bus property mirroring volume + mute state. Subscribers receive the
// full snapshot { volume, muted } on each change.
export const audioProp = busProperty(TOPIC_AUDIO, { volume: desiredVolume, muted });

function effectiveGain() {
  return muted ? 0 : desiredVolume;
}

// Push the restored preference down to the platform layer immediately, so a
// graph built later (by ANY consumer, including one that only imports
// sdk/platform/audio.ts) comes up at the user's volume rather than full scale.
setMasterGainValue(effectiveGain());

/** Reload after a session selects its storage host, including repeated native sessions. */
export function restoreAudioPreferences(): void {
  desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
  muted = storage.getBool("yore-muted", false);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}

export function getMasterVolume() {
  return desiredVolume;
}
export function isMuted() {
  return muted;
}
export function setMasterVolume(v: number) {
  desiredVolume = clampVol(v);
  storage.setNumber("yore-volume", desiredVolume);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("yore-muted", muted);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}

// Short one-shot tone — a "system beep" for scripts, alerts, etc. Routes
// through the master gain so the user's volume / mute settings apply. Safe to
// call before any user-gesture audio unlock — browsers that block autoplay just
// suspend until the next interaction.
//
// Defaults reproduce the classic flat square beep (Buzz, Slide). Pass `type`
// for a softer waveform and `decay` (seconds) for a smooth ding: a brief attack
// ramp (no onset click) into an exponential decay, instead of a flat tone with
// a hard stop. With `decay` set, `duration` is ignored — the envelope defines
// the length.
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as "sine" | "square" | "sawtooth" | "triangle",
  decay = 0,
} = {}) {
  playSystemTone({ frequency: freq, duration, volume, waveform: type, decay });
}

export function soundFontUrl(): string {
  const stored = readLocalStorage("yore-soundfont") ?? "soundfonts/GeneralUser-GS.sf3";
  return stored.endsWith(".sf2") ? `${stored.slice(0, -4)}.sf3` : stored;
}

export {
  createAudioTask,
  type AudioTask,
  type AudioTaskDefinition,
} from "../platform/audio-task.ts";
export { readAudioAsset } from "../platform/audio-assets.ts";
export { loadSampleRuntime } from "../platform/vendors/sample-loader.ts";
