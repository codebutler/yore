// Audio POLICY: the desktop-wide master volume/mute preference (persisted +
// mirrored on the bus) and the system beep.
//
// The Web Audio MECHANISM — the single AudioContext, the master gain, the
// analysers, the DOM-free readers over them, worklet-module loading, and the
// PCM/mix/DAC scheduling buses — lives one layer down in
// `sdk/platform/audio.ts`, so that nothing under `sdk/` has to import upward
// to reach an AudioContext (see that file's header for the full
// mechanism/policy line). Import the plumbing from there; import the
// preferences and the beep from here. The volume state and its bus property
// are audio/internal/volume.ts.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.ts + apps/amp/backend-*.ts) — neither this
// module nor the platform one knows anything about them.

/**
 * The desktop's sound: the master volume every program plays at, mute, and
 * the system beep.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.beep()
 * System.print(Audio.masterVolume() <= 1) //> true
 * ```
 *
 * @wren-service
 */

import { readLocalStorage } from "../platform/storage.ts";
import { playSystemTone } from "../platform/audio.ts";
import { mutedNow, storeMuted, storeVolume, volumeNow } from "./audio/internal/volume.ts";

/**
 * The master volume, from 0 (silent) to 1, whether or not sound is muted.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var v = Audio.masterVolume()
 * System.print(v >= 0 && v <= 1) //> true
 * ```
 *
 * @wren-name masterVolume
 */
export function getMasterVolume(): number {
  return volumeNow();
}

/**
 * Whether the desktop's sound is muted.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.isMuted() is Bool) //> true
 * ```
 */
export function isMuted(): boolean {
  return mutedNow();
}

/**
 * Sets the master volume, from 0 (silent) to 1; a value outside is clamped.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.setMasterVolume(0.5)
 * System.print(Audio.masterVolume()) //> 0.5
 * ```
 */
export function setMasterVolume(v: number): void {
  storeVolume(v);
}

/**
 * Mutes the desktop's sound, or turns it back on.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.setMuted(true)
 * System.print(Audio.isMuted()) //> true
 * Audio.setMuted(false)
 * ```
 */
export function setMuted(m: boolean): void {
  storeMuted(m);
}

/**
 * Plays the system beep: a short tone at the master volume (silent when
 * muted).
 *
 * With no options it is the classic flat square beep. `freq` (Hz), `duration`
 * (seconds), `volume` (0 to 1, before the master volume) and `type` ("sine",
 * "square", "sawtooth", "triangle") shape it; `decay` (seconds) makes a smooth
 * ding instead — a brief attack into an exponential fade, whose length replaces
 * `duration`. It is safe before any click has unlocked audio: the browser
 * holds it until the next one.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.beep()
 * Audio.beep({"freq": 440, "type": "sine", "decay": 0.4})
 * ```
 */
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as "sine" | "square" | "sawtooth" | "triangle",
  decay = 0,
}: {
  freq?: number;
  duration?: number;
  volume?: number;
  type?: "sine" | "square" | "sawtooth" | "triangle";
  decay?: number;
} = {}): void {
  playSystemTone({ frequency: freq, duration, volume, waveform: type, decay });
}

/**
 * The address of the SoundFont MIDI playback uses (Settings chooses it).
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.soundFontUrl().endsWith(".sf3")) //> true
 * ```
 */
export function soundFontUrl(): string {
  const stored = readLocalStorage("yore-soundfont") ?? "soundfonts/GeneralUser-GS.sf3";
  return stored.endsWith(".sf2") ? `${stored.slice(0, -4)}.sf3` : stored;
}
