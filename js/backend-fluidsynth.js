// FluidSynth WASM backend via js-synthesizer. Loads a real GM SoundFont
// (.sf2) once; subsequent playback for any MIDI is instant since the synth
// holds the entire instrument bank in memory.
//
// FluidSynth's audio node is continuous — there are no per-note buffer
// source nodes for Chrome's audio thread to schedule, which avoids the
// "audio clock stalls at 3% of real-time" symptom the soundfont-player
// backend can hit with dense MIDIs.

import { getAudioCtx } from './audio.js';
import { loadScript } from './backend.js';

const SOUNDFONT_URL = 'soundfonts/GeneralUser-GS.sf2';
const LIBFLUIDSYNTH_URL = 'https://unpkg.com/js-synthesizer@1.13.0/externals/libfluidsynth-2.4.6.js';
const JS_SYNTH_URL = 'https://unpkg.com/js-synthesizer@1.13.0/dist/js-synthesizer.js';

export class FluidSynthBackend {
  constructor() {
    this.synth = null;
    this.synthNode = null;
    this.pendingTimeouts = [];
  }

  async init(audioCtx, destination) {
    await loadScript(LIBFLUIDSYNTH_URL);
    await loadScript(JS_SYNTH_URL);
    await window.JSSynth.waitForReady();

    this.synth = new window.JSSynth.Synthesizer();
    this.synth.init(audioCtx.sampleRate);

    const resp = await fetch(SOUNDFONT_URL);
    if (!resp.ok) throw new Error('SoundFont fetch failed: ' + resp.status + ' ' + SOUNDFONT_URL);
    const buf = await resp.arrayBuffer();
    await this.synth.loadSFont(buf);

    this.synthNode = this.synth.createAudioNode(audioCtx, 8192);
    this.synthNode.connect(destination);
  }

  async prepare(midi) {
    if (!this.synth) return;
    midi.tracks.forEach(track => {
      if (track.notes.length === 0 || track.instrument.percussion) return;
      const ch = track.channel ?? 0;
      const prog = track.instrument.number ?? 0;
      try { this.synth.midiProgramChange(ch, prog); } catch (e) {}
    });
  }

  isReady() {
    return !!this.synth;
  }

  scheduleNote(track, note, when) {
    if (!this.synth) return;
    const audioCtx = getAudioCtx();
    const ch = track.channel ?? 0;
    const noteNum = note.midi;
    const vel = Math.max(1, Math.min(127, Math.floor(note.velocity * 127)));
    const delayMs = Math.max(0, (when - audioCtx.currentTime) * 1000);
    const durMs = Math.max(10, note.duration * 1000);
    const synth = this.synth;
    this.pendingTimeouts.push(setTimeout(() => {
      try { synth.midiNoteOn(ch, noteNum, vel); } catch (e) {}
    }, delayMs));
    this.pendingTimeouts.push(setTimeout(() => {
      try { synth.midiNoteOff(ch, noteNum); } catch (e) {}
    }, delayMs + durMs));
    if (this.pendingTimeouts.length > 4000) {
      this.pendingTimeouts = this.pendingTimeouts.slice(-2000);
    }
  }

  silenceAll() {
    this.pendingTimeouts.forEach(id => clearTimeout(id));
    this.pendingTimeouts = [];
    if (this.synth) {
      for (let c = 0; c < 16; c++) {
        try { this.synth.midiAllSoundsOff(c); } catch (e) {}
      }
    }
  }
}
