import { readAudioAsset } from "../audio-assets.ts";
// Renderer/platform-owned FluidSynth realization. Applications control a
// domain player and never receive AudioContext, AudioNode, or the vendor UMD
// instance.

import { audioNow, ensureAudio, loadSharedWorkletModule, workletLatencySec } from "../audio.ts";
import { getAudioCtx, getMasterGain } from "../web-audio.ts";
import { loadRuntimeBundle } from "./runtime-bundle.ts";

interface VendorSynth {
  init(sampleRate: number): void;
  createAudioNode(context: AudioContext): AudioNode;
  loadSFont(buffer: ArrayBuffer): Promise<void>;
  addSMFDataToPlayer(buffer: ArrayBuffer): Promise<void>;
  playPlayer(): Promise<void>;
  stopPlayer(): void;
  resetPlayer(): void;
  seekPlayer(tick: number): void;
  midiControl(channel: number, control: number, value: number): void;
  midiAllSoundsOff(channel: number): void;
  midiAllNotesOff(channel: number): void;
  midiNoteOn(channel: number, key: number, velocity: number): void;
  midiNoteOff(channel: number, key: number): void;
  midiProgramChange(channel: number, preset: number): void;
  close(): void;
}

interface VendorSynthConstructor {
  new (): VendorSynth;
}

declare global {
  interface Window {
    JSSynth?: { AudioWorkletNodeSynthesizer: VendorSynthConstructor };
  }
}

import type { MidiSynthBackend, MidiTiming } from "../midi-synth.ts";
export type { MidiTiming } from "../midi-synth.ts";

const LIBFLUIDSYNTH_URL = new URL(
  "../../../vendor/js-synthesizer/libfluidsynth-2.4.6-with-libsndfile.js",
  import.meta.url,
).href;
const JS_SYNTH_URL = new URL("../../../vendor/js-synthesizer/js-synthesizer.js", import.meta.url)
  .href;
const JS_SYNTH_WORKLET_URL = new URL(
  "../../../vendor/js-synthesizer/js-synthesizer.worklet.js",
  import.meta.url,
).href;

export class FluidSynthBackend implements MidiSynthBackend {
  #synth: VendorSynth | null = null;
  #synthNode: AudioNode | null = null;
  #output: GainNode | null = null;
  #currentMidi: MidiTiming | null = null;
  #playStartTime = 0;
  #pausedAt = 0;
  #outputVolume = 1;
  playing = false;

  constructor(readonly soundFontUrl: string) {}

  async init(): Promise<void> {
    ensureAudio();
    const context = getAudioCtx();
    const master = getMasterGain();
    if (!context || !master) throw new Error("shared audio graph unavailable");
    await loadRuntimeBundle(JS_SYNTH_URL);
    await loadSharedWorkletModule(LIBFLUIDSYNTH_URL);
    await loadSharedWorkletModule(JS_SYNTH_WORKLET_URL);

    const Synth = (globalThis as unknown as Window).JSSynth?.AudioWorkletNodeSynthesizer;
    if (!Synth) throw new Error("JSSynth global not loaded");
    const synth = new Synth();
    synth.init(context.sampleRate);
    const synthNode = synth.createAudioNode(context);
    const output = context.createGain();
    output.gain.value = this.#outputVolume;
    synthNode.connect(output).connect(master);
    this.#synth = synth;
    this.#synthNode = synthNode;
    this.#output = output;

    await synth.loadSFont(await readAudioAsset(this.soundFontUrl));
  }

  dispose(): void {
    const synth = this.#synth,
      node = this.#synthNode,
      output = this.#output;
    this.#synth = null;
    this.#synthNode = null;
    this.#output = null;
    this.#currentMidi = null;
    this.playing = false;
    const errors: unknown[] = [];
    // close resets the worklet synth; resetPlayer is asynchronous and must not
    // be fired without awaiting its reply immediately before closing ports.
    for (const release of [
      () => synth?.stopPlayer(),
      () => node?.disconnect(),
      () => output?.disconnect(),
      () => synth?.close(),
    ]) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "FluidSynth disposal failed");
  }

  async loadMidi(midi: MidiTiming | null, buffer: ArrayBuffer): Promise<void> {
    this.#currentMidi = midi;
    if (!this.#synth) return;
    try {
      this.#synth.stopPlayer();
      this.#synth.resetPlayer();
    } catch {}
    this.#silenceAll();
    await this.#synth.addSMFDataToPlayer(buffer);
    this.#pausedAt = 0;
  }

  isReady(): boolean {
    return this.#synth !== null;
  }

  async play(fromSeconds: number): Promise<void> {
    if (!this.#synth) return;
    try {
      this.#synth.seekPlayer(this.#secondsToTick(fromSeconds));
    } catch {}
    this.#playStartTime = audioNow() - fromSeconds;
    this.playing = true;
    await this.#synth.playPlayer();
  }

  pause(): void {
    if (!this.#synth || !this.playing) return;
    this.#pausedAt = Math.max(0, audioNow() - this.#playStartTime);
    this.playing = false;
    try {
      this.#synth.stopPlayer();
    } catch {}
    this.#silenceAll();
  }

  stop(): void {
    this.playing = false;
    this.#pausedAt = 0;
    if (!this.#synth) return;
    try {
      this.#synth.stopPlayer();
      this.#synth.seekPlayer(0);
    } catch {}
    this.#silenceAll();
  }

  seek(toSeconds: number): void {
    if (!this.#synth || !this.#currentMidi) return;
    const wasPlaying = this.playing;
    try {
      this.#synth.stopPlayer();
    } catch {}
    this.#silenceAll();
    try {
      this.#synth.seekPlayer(this.#secondsToTick(toSeconds));
      if (wasPlaying) void this.#synth.playPlayer();
    } catch {}
    if (wasPlaying) this.#playStartTime = audioNow() - toSeconds;
    else this.#pausedAt = toSeconds;
  }

  getPositionSec(): number {
    return this.playing ? Math.max(0, audioNow() - this.#playStartTime) : this.#pausedAt;
  }

  getLatencySec(): number {
    return workletLatencySec();
  }

  setOutputVolume(volume: number): void {
    this.#outputVolume = Math.max(0, Math.min(1, volume));
    if (this.#output) this.#output.gain.value = this.#outputVolume;
  }

  /** Starts `note` (0..127) on `channel` (0..15) at `velocity` (1..127). */
  noteOn(channel: number, note: number, velocity: number): void {
    this.#synth?.midiNoteOn(channel, note, velocity);
  }

  /** Releases `note` on `channel`. */
  noteOff(channel: number, note: number): void {
    this.#synth?.midiNoteOff(channel, note);
  }

  /** Gives `channel` the General MIDI instrument `program` (0..127). */
  programChange(channel: number, program: number): void {
    this.#synth?.midiProgramChange(channel, program);
  }

  /** Releases every note on every channel. */
  allNotesOff(): void {
    this.#silenceAll();
  }

  setChannelMuted(channel: number, muted: boolean): void {
    if (!this.#synth || channel < 0 || channel > 15) return;
    try {
      this.#synth.midiControl(channel, 7, muted ? 0 : 127);
      if (muted) this.#synth.midiAllNotesOff(channel);
    } catch {}
  }

  #secondsToTick(seconds: number): number {
    if (this.#currentMidi?.header)
      return Math.max(0, Math.floor(this.#currentMidi.header.secondsToTicks(seconds)));
    if (!this.#currentMidi?.duration) return 0;
    return Math.max(
      0,
      Math.floor((this.#currentMidi.durationTicks ?? 0) * (seconds / this.#currentMidi.duration)),
    );
  }

  #silenceAll(): void {
    if (!this.#synth) return;
    for (let channel = 0; channel < 16; channel++) {
      try {
        this.#synth.midiAllSoundsOff(channel);
      } catch {}
    }
  }
}

export const fluidSynthFactory = (soundFont: string): MidiSynthBackend =>
  new FluidSynthBackend(soundFont);
