// A General MIDI synthesizer on an audio graph of its own: the same FluidSynth
// a browser plays, run in the audio graph worker (graph-worker-runtime.ts),
// which binds it. The program's side is midi-synth.ts.
import type { AudioTaskDefinition } from "../../audio-task.ts";
import { createMidiSynthBackend } from "../../midi-synth.ts";
import { ensureMidiParser, parseMidi } from "../../vendors/midi-parser.ts";

/** Where the song is, in seconds of what has been rendered. */
export interface MidiSynthSnapshot {
  readonly position: number;
}

export async function create(options: {
  readonly soundFont: string;
}): Promise<AudioTaskDefinition> {
  const synth = createMidiSynthBackend(options.soundFont);
  try {
    await synth.init();
  } catch (error) {
    synth.dispose();
    throw error;
  }
  const calls: Readonly<Record<string, (...args: never[]) => void | Promise<void>>> = {
    ready() {},
    noteOn(channel: number, note: number, velocity: number) {
      synth.noteOn(channel, note, velocity);
    },
    noteOff(channel: number, note: number) {
      synth.noteOff(channel, note);
    },
    programChange(channel: number, program: number) {
      synth.programChange(channel, program);
    },
    allNotesOff() {
      synth.allNotesOff();
    },
    // The song's tempo map is functions, which no message carries: it is read
    // from the bytes here.
    async load(bytes: ArrayBuffer) {
      await ensureMidiParser();
      await synth.loadMidi(parseMidi(bytes), bytes);
    },
    play(fromSeconds: number) {
      return synth.play(fromSeconds);
    },
    pause() {
      synth.pause();
    },
    stop() {
      synth.stop();
    },
  };
  return {
    async call(method, args) {
      const run = Object.hasOwn(calls, method) ? calls[method] : undefined;
      if (!run) throw new Error(`Unknown MIDI synthesizer operation ${method}`);
      await run(...(args as never[]));
    },
    snapshot: (): MidiSynthSnapshot => ({ position: synth.getPositionSec() }),
    dispose() {
      synth.dispose();
      return Promise.resolve();
    },
  };
}
