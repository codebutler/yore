// The MIDI synthesizer of a host with no audio graph of its own: a program's
// notes and songs go to one that plays in an audio graph worker
// (midi-synth-task.ts), whose blocks the host's sound output plays.
import { NoSoundOutputError } from "../../audio-host.ts";
import { createAudioTask, type AudioTask } from "../../audio-task.ts";
import type { MidiSynthBackend, MidiTiming } from "../../midi-synth.ts";
import type { MidiSynthSnapshot } from "./midi-synth-task.ts";

/** How long it renders on after the last note was let go: a release and its
 *  reverb. Silence is not rendered for the rest of the program's life. */
const TAIL_MS = 4000;

class TaskMidiSynth implements MidiSynthBackend {
  readonly #soundFont: string;
  #task: AudioTask | null = null;
  #disposed = false;
  onSongFailed: ((error: unknown) => void) | null = null;
  #playing = false;
  /** The song's place as last told, or where it was put. */
  #position = 0;
  /** Where the song that plays began: sound queued before it is not its. */
  #from = 0;
  readonly #held = new Set<number>();
  #idle: ReturnType<typeof setTimeout> | null = null;

  constructor(soundFont: string) {
    this.#soundFont = soundFont;
  }

  get playing(): boolean {
    return this.#playing;
  }

  async init(): Promise<void> {
    const task = createAudioTask(new URL("./midi-synth-task.ts", import.meta.url).href, {
      soundFont: this.#soundFont,
    });
    if (!task) throw new Error("This host starts no audio task for the MIDI synthesizer");
    this.#task = task;
    task.onSnapshot = (value) => {
      if (this.#playing) this.#position = (value as MidiSynthSnapshot).position;
    };
    await task.call("ready");
    task.onError = (error) => {
      this.#failed(error);
    };
  }

  noteOn(channel: number, note: number, velocity: number): void {
    this.#held.add(channel * 128 + note);
    this.#tell("noteOn", [channel, note, velocity]);
    this.#sound();
  }

  noteOff(channel: number, note: number): void {
    this.#held.delete(channel * 128 + note);
    this.#tell("noteOff", [channel, note]);
    this.#rest();
  }

  programChange(channel: number, program: number): void {
    this.#tell("programChange", [channel, program]);
  }

  allNotesOff(): void {
    this.#held.clear();
    this.#tell("allNotesOff");
    this.#rest();
  }

  async loadMidi(_midi: MidiTiming | null, bytes: ArrayBuffer): Promise<void> {
    this.#halt();
    this.#position = 0;
    await this.#task?.call("load", [bytes]);
  }

  async play(fromSeconds: number): Promise<void> {
    const task = this.#task;
    if (!task) return;
    await task.call("play", [fromSeconds]);
    if (this.#task !== task) return;
    this.#from = this.#position = fromSeconds;
    this.#playing = true;
    this.#sound();
  }

  pause(): void {
    if (!this.#playing) return;
    this.#position = this.getPositionSec();
    this.#halt();
    this.#tell("pause");
  }

  stop(): void {
    this.#halt();
    this.#position = 0;
    this.#tell("stop");
  }

  getPositionSec(): number {
    if (!this.#playing) return this.#position;
    return Math.max(this.#from, this.#position - (this.#task?.queuedSeconds ?? 0));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#playing = false;
    this.#cancelRest();
    const task = this.#task;
    this.#task = null;
    if (!task) return;
    task.cancelPending();
    task.dispose().catch((error: unknown) => {
      console.error("[midi-synth] its audio graph did not close:", error);
    });
  }

  /** Sound that is queued but not heard goes with the song. */
  #halt(): void {
    this.#playing = false;
    this.#held.clear();
    this.#cancelRest();
    this.#task?.setRunning(false);
  }

  #sound(): void {
    this.#cancelRest();
    try {
      this.#task?.setRunning(true);
    } catch (error) {
      this.#failed(error);
    }
  }

  #rest(): void {
    if (this.#playing || this.#held.size || this.#idle !== null) return;
    this.#idle = setTimeout(() => {
      this.#idle = null;
      this.#task?.setRunning(false);
    }, TAIL_MS);
  }

  #cancelRest(): void {
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#idle = null;
  }

  #tell(method: string, args: unknown[] = []): void {
    this.#task?.call(method, args).catch((error: unknown) => {
      if (!this.#disposed) this.#failed(error);
    });
  }

  #failed(error: unknown): void {
    const song = this.#playing;
    this.#playing = false;
    // The output says once that there is none; each note meets it again.
    if (!(error instanceof NoSoundOutputError)) console.error("[midi-synth]", error);
    if (song) this.onSongFailed?.(error);
  }
}

export const nativeMidiSynthFactory = (soundFont: string): MidiSynthBackend =>
  new TaskMidiSynth(soundFont);
