// MIDI playback backend abstraction.
//
// A backend hides the differences between MIDI engines from the scheduler
// in midi-player.js. The scheduler only calls four methods:
//   - init(audioCtx, destination)  one-time setup; lazy-load CDN scripts; wire
//                                  output into the master gain
//   - prepare(midi)                per-MIDI setup (e.g. load instruments)
//   - isReady(midi)                sync flag for "Loading…" UI
//   - scheduleNote(track, note, when)
//   - silenceAll()                 stop pending + held notes immediately
//
// `init()` acquires the shared platform audio graph internally; callers never
// pass native audio nodes across the application boundary. Backends live in
// their own files and are dynamically imported by name so the unused one
// isn't downloaded.

import type { MidiFile } from "../../../sdk/system/midi.ts";

export type AmpMidi = MidiFile;

export interface AmpBackend {
  playing: boolean;
  init(): Promise<void>;
  dispose?(): void;
  loadMidi(midi: AmpMidi, midiArrayBuffer: ArrayBuffer, file?: string): Promise<void>;
  isReady(midi?: AmpMidi): boolean;
  play(fromSec: number): Promise<void>;
  pause(): void;
  stop(): void;
  seek(toSec: number): void;
  getPositionSec(): number;
  getLatencySec?(): number;
  setChannelMuted?(channel: number, muted: boolean): void;
  getCatChannels?(): number[];
}

export async function createBackend(name: string): Promise<AmpBackend> {
  if (name === "fluidsynth") {
    const [{ FluidSynthBackend }, { soundFontUrl }] = await Promise.all([
      import("../../../sdk/platform/vendors/fluid-synth.ts"),
      import("../../../sdk/system/audio.ts"),
    ]);
    return new FluidSynthBackend(soundFontUrl());
  }
  if (name === "soundfont") {
    const { SoundfontBackend } = await import("./backend-soundfont.ts");
    return new SoundfontBackend();
  }
  if (name === "hybrid") {
    const { HybridBackend } = await import("./backend-hybrid.ts");
    return new HybridBackend();
  }
  throw new Error("Unknown backend: " + name);
}
