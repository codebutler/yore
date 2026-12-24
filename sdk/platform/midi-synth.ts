/** Plain timing supplied by the MIDI parser to a synthesizer implementation. */
export interface MidiTiming {
  readonly header?: { secondsToTicks(seconds: number): number };
  readonly duration?: number;
  readonly durationTicks?: number;
}

/** The operations the public Audio synthesizer uses; no graph or vendor types. */
export interface MidiSynthBackend {
  readonly playing: boolean;
  init(): Promise<void>;
  noteOn(channel: number, note: number, velocity: number): void;
  noteOff(channel: number, note: number): void;
  programChange(channel: number, program: number): void;
  allNotesOff(): void;
  loadMidi(midi: MidiTiming | null, bytes: ArrayBuffer): Promise<void>;
  play(fromSeconds: number): Promise<void>;
  pause(): void;
  stop(): void;
  getPositionSec(): number;
  /** Hears why the song that played stopped by itself. */
  onSongFailed?: ((error: unknown) => void) | null;
  dispose(): void;
}

export type MidiSynthFactory = (soundFont: string) => MidiSynthBackend;
let factory: MidiSynthFactory | null = null;

export function bindMidiSynthFactory(next: MidiSynthFactory): () => void {
  if (factory) throw new Error("MIDI synth factory is already bound");
  factory = next;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (factory === next) factory = null;
  };
}

export function createMidiSynthBackend(soundFont: string): MidiSynthBackend {
  if (!factory) throw new Error("MIDI synth factory is not bound");
  return factory(soundFont);
}
