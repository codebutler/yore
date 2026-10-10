import { loadRuntimeBundle } from "./runtime-bundle.ts";
// Typed boundary around the vendored @tonejs/midi classic-script global.

export interface MidiNote {
  readonly time: number;
  readonly duration: number;
  readonly midi: number;
  readonly name: string;
  readonly velocity: number;
}

export interface MidiTrack {
  readonly notes: MidiNote[];
  readonly channel?: number;
  readonly instrument: {
    readonly number: number;
    readonly name?: string;
    readonly percussion?: boolean;
  };
  readonly name?: string;
}

export interface MidiFile {
  readonly header?: { secondsToTicks(seconds: number): number };
  readonly tracks: MidiTrack[];
  readonly duration: number;
  readonly durationTicks?: number;
}

type MidiConstructor = new (buffer: ArrayBuffer) => MidiFile;

interface MidiEnvironment {
  readonly Midi?: MidiConstructor;
}

/** Parse one Standard MIDI File through the already-loaded vendor parser. */
export function parseMidi(buffer: ArrayBuffer): MidiFile {
  const environment = globalThis as typeof globalThis & MidiEnvironment;
  if (typeof environment.Midi !== "function") {
    throw new Error("@tonejs/midi global Midi not loaded");
  }
  return new environment.Midi(buffer);
}

export async function ensureMidiParser(): Promise<void> {
  if (typeof (globalThis as MidiEnvironment).Midi === "function") return;
  await loadRuntimeBundle(new URL("../../../vendor/tonejs-midi/Midi.js", import.meta.url).href);
}
