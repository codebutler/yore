// FluidSynth WASM backend via js-synthesizer with the built-in SMF player.
// Runs inside an AudioWorklet so synthesis happens off the main thread —
// timing is sample-accurate and renders survive main-thread stalls (window
// drags, viz spikes, layout thrash). We just hand the .mid bytes to the
// SMF player and call playPlayer/stopPlayer/seekPlayer.

import { getAudioCtx } from "../../audio.js";
import { loadScript, loadWorkletModule } from "./backend.js";

// SoundFont can be overridden at runtime via localStorage. Read fresh on
// each init() so a hot backend-swap picks up the new file without a full
// module re-import.
import { storage } from "../../app-state.js";

const DEFAULT_SOUNDFONT_URL = "soundfonts/GeneralUser-GS.sf2";
function getSoundFontUrl() {
  return storage.get("cb-soundfont", DEFAULT_SOUNDFONT_URL);
}
const LIBFLUIDSYNTH_URL =
  "https://unpkg.com/js-synthesizer@1.13.0/externals/libfluidsynth-2.4.6.js";
const JS_SYNTH_URL = "https://unpkg.com/js-synthesizer@1.13.0/dist/js-synthesizer.js";
const JS_SYNTH_WORKLET_URL =
  "https://unpkg.com/js-synthesizer@1.13.0/dist/js-synthesizer.worklet.js";

export class FluidSynthBackend {
  constructor() {
    this.synth = null;
    this.synthNode = null;
    this.currentMidi = null;
    this.playing = false;
    this.playStartTime = 0; // audioCtx.currentTime when current play started, minus pause offset
    this.pausedAt = 0; // last paused position in seconds
  }

  async init(audioCtx, destination) {
    // Main-thread bundle defines JSSynth.AudioWorkletNodeSynthesizer (the
    // proxy class). libfluidsynth + the worklet processor go into the
    // AudioWorkletGlobalScope via audioWorklet.addModule so synthesis runs
    // off the main thread.
    await loadScript(JS_SYNTH_URL);
    await loadWorkletModule(audioCtx, LIBFLUIDSYNTH_URL);
    await loadWorkletModule(audioCtx, JS_SYNTH_WORKLET_URL);

    this.synth = new window.JSSynth.AudioWorkletNodeSynthesizer();
    this.synth.init(audioCtx.sampleRate);
    // createAudioNode must run before any other synth method — the
    // message port to the worklet isn't open until the node is created.
    this.synthNode = this.synth.createAudioNode(audioCtx);
    this.synthNode.connect(destination);

    const url = getSoundFontUrl();
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("SoundFont fetch failed: " + resp.status + " " + url);
    const buf = await resp.arrayBuffer();
    await this.synth.loadSFont(buf);
  }

  dispose() {
    try {
      this.synth?.stopPlayer();
    } catch (e) {}
    try {
      this.synth?.resetPlayer();
    } catch (e) {}
    try {
      this.synthNode?.disconnect();
    } catch (e) {}
    try {
      this.synth?.close();
    } catch (e) {}
    this.synth = null;
    this.synthNode = null;
    this.currentMidi = null;
    this.playing = false;
  }

  async loadMidi(midi, midiArrayBuffer) {
    this.currentMidi = midi;
    if (!this.synth) return;
    // Reset both the player and any sustained notes from the prior track.
    try {
      await this.synth.stopPlayer();
    } catch (e) {}
    try {
      await this.synth.resetPlayer();
    } catch (e) {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch (e) {}
    }
    await this.synth.addSMFDataToPlayer(midiArrayBuffer);
    this.pausedAt = 0;
  }

  isReady() {
    return !!this.synth;
  }

  _secToTick(sec) {
    if (!this.currentMidi || !this.currentMidi.duration) return 0;
    const totalTicks = this.currentMidi.durationTicks || 0;
    return Math.max(0, Math.floor(totalTicks * (sec / this.currentMidi.duration)));
  }

  async play(fromSec) {
    if (!this.synth) return;
    if (fromSec > 0.01) {
      try {
        await this.synth.seekPlayer(this._secToTick(fromSec));
      } catch (e) {}
    } else {
      try {
        await this.synth.seekPlayer(0);
      } catch (e) {}
    }
    this.playStartTime = getAudioCtx().currentTime - fromSec;
    this.playing = true;
    await this.synth.playPlayer();
  }

  pause() {
    if (!this.synth || !this.playing) return;
    this.pausedAt = Math.max(0, getAudioCtx().currentTime - this.playStartTime);
    this.playing = false;
    try {
      this.synth.stopPlayer();
    } catch (e) {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch (e) {}
    }
  }

  stop() {
    this.playing = false;
    this.pausedAt = 0;
    if (!this.synth) return;
    try {
      this.synth.stopPlayer();
    } catch (e) {}
    try {
      this.synth.seekPlayer(0);
    } catch (e) {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch (e) {}
    }
  }

  seek(toSec) {
    if (!this.synth || !this.currentMidi) return;
    const wasPlaying = this.playing;
    try {
      this.synth.stopPlayer();
    } catch (e) {}
    for (let c = 0; c < 16; c++) {
      try {
        this.synth.midiAllSoundsOff(c);
      } catch (e) {}
    }
    try {
      this.synth.seekPlayer(this._secToTick(toSec));
    } catch (e) {}
    if (wasPlaying) {
      this.playStartTime = getAudioCtx().currentTime - toSec;
      try {
        this.synth.playPlayer();
      } catch (e) {}
    } else {
      this.pausedAt = toSec;
    }
  }

  getPositionSec() {
    if (this.playing) return Math.max(0, getAudioCtx().currentTime - this.playStartTime);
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
  setChannelMuted(channel, muted) {
    if (!this.synth || channel < 0 || channel > 15) return;
    try {
      this.synth.midiControl(channel, 7, muted ? 0 : 127);
    } catch (e) {}
    if (muted) {
      try {
        this.synth.midiAllNotesOff(channel);
      } catch (e) {}
    }
  }
}
