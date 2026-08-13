// FluidSynth WASM backend via js-synthesizer with the built-in SMF player.
// Runs inside an AudioWorklet so synthesis happens off the main thread —
// timing is sample-accurate and renders survive main-thread stalls (window
// drags, viz spikes, layout thrash). We just hand the .mid bytes to the
// SMF player and call playPlayer/stopPlayer/seekPlayer.

import { loadScript } from "./audio.ts";
import { getAudioCtx, loadWorkletModule } from "../sdk/platform/audio.ts";

// SoundFont can be overridden at runtime via localStorage. Read fresh on
// each init() so a hot backend-swap picks up the new file without a full
// module re-import.
import { storage } from "./app-state.ts";

// storage.get's untyped JS signature infers to `(key, defaultValue?: null)`
// from its own `= null` default, so a string default doesn't typecheck at
// the call site — cast the function itself to its real shape (same pattern
// as js/apps/amp/backend-hybrid.ts's JsSynth structural typing).
const getStoredString = storage.get as unknown as (key: string, defaultValue: string) => string;

// Structural view of the vendored js-synthesizer surface this backend uses
// (window.JSSynth is a UMD global loaded via loadScript).
type JsSynth = {
  init: (sampleRate: number) => void;
  createAudioNode: (ctx: AudioContext) => AudioNode;
  loadSFont: (buf: ArrayBuffer) => Promise<unknown>;
  addSMFDataToPlayer: (buf: ArrayBuffer) => Promise<unknown>;
  playPlayer: () => Promise<unknown>;
  stopPlayer: () => unknown;
  resetPlayer: () => unknown;
  seekPlayer: (tick: number) => unknown;
  midiControl: (chan: number, cc: number, val: number) => void;
  midiAllSoundsOff: (chan: number) => void;
  midiAllNotesOff: (chan: number) => void;
  close: () => void;
};
const globalWithSynth = window as Window & {
  JSSynth?: { AudioWorkletNodeSynthesizer: new () => JsSynth };
};

// The slice of the parsed-MIDI model (js/midi.js) _secToTick reads.
type MidiInfo = { duration?: number; durationTicks?: number };

const DEFAULT_SOUNDFONT_URL = "soundfonts/GeneralUser-GS.sf3";
function getSoundFontUrl() {
  const url = getStoredString("yore-soundfont", DEFAULT_SOUNDFONT_URL);
  // The soundfonts shipped as .sf2 before SF3 (issue #292); migrate any value
  // a user persisted under the old extension so it still resolves.
  return url.endsWith(".sf2") ? url.slice(0, -4) + ".sf3" : url;
}
// The -with-libsndfile build links Ogg/Vorbis, so it reads SF3 soundfonts
// (Vorbis-compressed samples) transparently via the same loadSFont call.
const LIBFLUIDSYNTH_URL = new URL(
  "../vendor/js-synthesizer/libfluidsynth-2.4.6-with-libsndfile.js",
  import.meta.url,
).href;
const JS_SYNTH_URL = new URL("../vendor/js-synthesizer/js-synthesizer.js", import.meta.url).href;
const JS_SYNTH_WORKLET_URL = new URL(
  "../vendor/js-synthesizer/js-synthesizer.worklet.js",
  import.meta.url,
).href;

export class FluidSynthBackend {
  synth: JsSynth | null;
  synthNode: AudioNode | null;
  currentMidi: MidiInfo | null;
  playing: boolean;
  playStartTime: number;
  pausedAt: number;

  constructor() {
    this.synth = null;
    this.synthNode = null;
    this.currentMidi = null;
    this.playing = false;
    this.playStartTime = 0; // audioCtx.currentTime when current play started, minus pause offset
    this.pausedAt = 0; // last paused position in seconds
  }

  async init(audioCtx: AudioContext, destination: AudioNode) {
    // Main-thread bundle defines JSSynth.AudioWorkletNodeSynthesizer (the
    // proxy class). libfluidsynth + the worklet processor go into the
    // AudioWorkletGlobalScope via audioWorklet.addModule so synthesis runs
    // off the main thread.
    await loadScript(JS_SYNTH_URL);
    await loadWorkletModule(audioCtx, LIBFLUIDSYNTH_URL);
    await loadWorkletModule(audioCtx, JS_SYNTH_WORKLET_URL);

    if (!globalWithSynth.JSSynth) throw new Error("JSSynth global not loaded");
    const synth = new globalWithSynth.JSSynth.AudioWorkletNodeSynthesizer();
    this.synth = synth;
    synth.init(audioCtx.sampleRate);
    // createAudioNode must run before any other synth method — the
    // message port to the worklet isn't open until the node is created.
    const synthNode = synth.createAudioNode(audioCtx);
    this.synthNode = synthNode;
    synthNode.connect(destination);

    const url = getSoundFontUrl();
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("SoundFont fetch failed: " + resp.status + " " + url);
    const buf = await resp.arrayBuffer();
    await synth.loadSFont(buf);
  }

  dispose() {
    try {
      this.synth?.stopPlayer();
    } catch {}
    try {
      this.synth?.resetPlayer();
    } catch {}
    try {
      this.synthNode?.disconnect();
    } catch {}
    try {
      this.synth?.close();
    } catch {}
    this.synth = null;
    this.synthNode = null;
    this.currentMidi = null;
    this.playing = false;
  }

  async loadMidi(midi: MidiInfo | null, midiArrayBuffer: ArrayBuffer) {
    this.currentMidi = midi;
    if (!this.synth) return;
    // Reset both the player and any sustained notes from the prior track.
    try {
      await this.synth.stopPlayer();
    } catch {}
    try {
      await this.synth.resetPlayer();
    } catch {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch {}
    }
    await this.synth.addSMFDataToPlayer(midiArrayBuffer);
    this.pausedAt = 0;
  }

  isReady() {
    return !!this.synth;
  }

  _secToTick(sec: number) {
    if (!this.currentMidi || !this.currentMidi.duration) return 0;
    const totalTicks = this.currentMidi.durationTicks || 0;
    return Math.max(0, Math.floor(totalTicks * (sec / this.currentMidi.duration)));
  }

  async play(fromSec: number) {
    if (!this.synth) return;
    if (fromSec > 0.01) {
      try {
        await this.synth.seekPlayer(this._secToTick(fromSec));
      } catch {}
    } else {
      try {
        await this.synth.seekPlayer(0);
      } catch {}
    }
    this.playStartTime = getAudioCtx()!.currentTime - fromSec;
    this.playing = true;
    await this.synth.playPlayer();
  }

  pause() {
    if (!this.synth || !this.playing) return;
    this.pausedAt = Math.max(0, getAudioCtx()!.currentTime - this.playStartTime);
    this.playing = false;
    try {
      this.synth.stopPlayer();
    } catch {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch {}
    }
  }

  stop() {
    this.playing = false;
    this.pausedAt = 0;
    if (!this.synth) return;
    try {
      this.synth.stopPlayer();
    } catch {}
    try {
      this.synth.seekPlayer(0);
    } catch {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch {}
    }
  }

  seek(toSec: number) {
    if (!this.synth || !this.currentMidi) return;
    const wasPlaying = this.playing;
    try {
      this.synth.stopPlayer();
    } catch {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch {}
    }
    try {
      this.synth.seekPlayer(this._secToTick(toSec));
    } catch {}
    if (wasPlaying) {
      this.playStartTime = getAudioCtx()!.currentTime - toSec;
      try {
        this.synth.playPlayer();
      } catch {}
    } else {
      this.pausedAt = toSec;
    }
  }

  getPositionSec() {
    if (this.playing) return Math.max(0, getAudioCtx()!.currentTime - this.playStartTime);
    return this.pausedAt;
  }

  // Delay from synth scheduling to user hearing — used by the sequencer
  // playhead to track the audio rather than the schedule clock. The
  // AudioWorklet renders one 128-frame quantum at a time; the OS output
  // buffer is reported by the audio context as outputLatency.
  getLatencySec() {
    const ac = getAudioCtx();
    if (!ac) return 0;
    return (ac.outputLatency || ac.baseLatency || 0) + 128 / ac.sampleRate;
  }

  // Per-channel mute via CC7 (channel volume). Best-effort: a song that
  // explicitly emits CC7 events can override this, but most don't.
  // Sending allNotesOff alongside silences anything currently sustaining.
  setChannelMuted(channel: number, muted: boolean) {
    if (!this.synth || channel < 0 || channel > 15) return;
    try {
      this.synth.midiControl(channel, 7, muted ? 0 : 127);
    } catch {}
    if (muted) {
      try {
        this.synth.midiAllNotesOff(channel);
      } catch {}
    }
  }
}
