// Soundfont-player backend: classic web-MIDI engine using gleitz's MIDI.js
// soundfonts via the soundfont-player UMD library. Percussion is hand-
// synthesised since the soundfont collection has no drum kit, only melodic
// instruments.

import { getAudioCtx, loadScript } from "../../audio.ts";

const SOUNDFONT_PLAYER_URL = new URL(
  "../../../vendor/soundfont-player/soundfont-player.js",
  import.meta.url,
).href;

// 128-entry GM patch-number → soundfont-player filename map. Matches the
// gleitz/midi-js-soundfonts/FluidR3_GM directory listing exactly.
const GM_SOUNDFONT = [
  "acoustic_grand_piano",
  "bright_acoustic_piano",
  "electric_grand_piano",
  "honkytonk_piano",
  "electric_piano_1",
  "electric_piano_2",
  "harpsichord",
  "clavinet",
  "celesta",
  "glockenspiel",
  "music_box",
  "vibraphone",
  "marimba",
  "xylophone",
  "tubular_bells",
  "dulcimer",
  "drawbar_organ",
  "percussive_organ",
  "rock_organ",
  "church_organ",
  "reed_organ",
  "accordion",
  "harmonica",
  "tango_accordion",
  "acoustic_guitar_nylon",
  "acoustic_guitar_steel",
  "electric_guitar_jazz",
  "electric_guitar_clean",
  "electric_guitar_muted",
  "overdriven_guitar",
  "distortion_guitar",
  "guitar_harmonics",
  "acoustic_bass",
  "electric_bass_finger",
  "electric_bass_pick",
  "fretless_bass",
  "slap_bass_1",
  "slap_bass_2",
  "synth_bass_1",
  "synth_bass_2",
  "violin",
  "viola",
  "cello",
  "contrabass",
  "tremolo_strings",
  "pizzicato_strings",
  "orchestral_harp",
  "timpani",
  "string_ensemble_1",
  "string_ensemble_2",
  "synth_strings_1",
  "synth_strings_2",
  "choir_aahs",
  "voice_oohs",
  "synth_choir",
  "orchestra_hit",
  "trumpet",
  "trombone",
  "tuba",
  "muted_trumpet",
  "french_horn",
  "brass_section",
  "synth_brass_1",
  "synth_brass_2",
  "soprano_sax",
  "alto_sax",
  "tenor_sax",
  "baritone_sax",
  "oboe",
  "english_horn",
  "bassoon",
  "clarinet",
  "piccolo",
  "flute",
  "recorder",
  "pan_flute",
  "blown_bottle",
  "shakuhachi",
  "whistle",
  "ocarina",
  "lead_1_square",
  "lead_2_sawtooth",
  "lead_3_calliope",
  "lead_4_chiff",
  "lead_5_charang",
  "lead_6_voice",
  "lead_7_fifths",
  "lead_8__bass__lead",
  "pad_1_new_age",
  "pad_2_warm",
  "pad_3_polysynth",
  "pad_4_choir",
  "pad_5_bowed",
  "pad_6_metallic",
  "pad_7_halo",
  "pad_8_sweep",
  "fx_1_rain",
  "fx_2_soundtrack",
  "fx_3_crystal",
  "fx_4_atmosphere",
  "fx_5_brightness",
  "fx_6_goblins",
  "fx_7_echoes",
  "fx_8_scifi",
  "sitar",
  "banjo",
  "shamisen",
  "koto",
  "kalimba",
  "bagpipe",
  "fiddle",
  "shanai",
  "tinkle_bell",
  "agogo",
  "steel_drums",
  "woodblock",
  "taiko_drum",
  "melodic_tom",
  "synth_drum",
  "reverse_cymbal",
  "guitar_fret_noise",
  "breath_noise",
  "seashore",
  "bird_tweet",
  "telephone_ring",
  "helicopter",
  "applause",
  "gunshot",
];

// Structural view of the soundfont-player UMD surface (window.Soundfont) and
// the parsed-MIDI slice this backend reads.
type SoundfontPlayHandle = { stop: () => void };
type SoundfontInstrument = {
  play: (
    note: string,
    when: number,
    opts: { duration: number; gain: number },
  ) => SoundfontPlayHandle | null;
  stop?: () => void;
  out?: { disconnect: () => void };
};
type SoundfontModule = {
  instrument: (
    ctx: AudioContext,
    name: string,
    opts: { soundfont: string; destination: AudioNode | null },
  ) => Promise<SoundfontInstrument>;
};
const globalWithSoundfont = window as Window & { Soundfont?: SoundfontModule };

type SfNote = { time: number; duration: number; midi: number; name: string; velocity: number };
type SfTrack = {
  notes: SfNote[];
  channel?: number;
  instrument: { number: number; percussion?: boolean };
};
type SfMidi = { tracks: SfTrack[]; duration?: number };
// Anything schedulable-then-stoppable: soundfont handles + raw source nodes.
type Stoppable = { stop: (when?: number) => void };

const SCHEDULE_AHEAD = 0.4; // schedule notes up to 400ms ahead of audio clock
const SCHEDULE_INTERVAL_MS = 80; // tick this often to top up

export class SoundfontBackend {
  // name → in-flight load Promise, then the loaded instrument (or null on failure)
  instruments: Map<string, Promise<SoundfontInstrument | null> | SoundfontInstrument | null> =
    new Map();
  scheduledNodes: Stoppable[] = [];
  destination: AudioNode | null = null;
  currentMidi: SfMidi | null = null;
  playing = false;
  startTime = 0; // audioCtx.currentTime - songTime at play start
  pausedAt = 0;
  trackCursors: number[] = [];
  tickTimerId: number | null = null;
  mutedChannels: Set<number> = new Set();

  async init(_audioCtx: AudioContext, destination: AudioNode) {
    this.destination = destination;
    await loadScript(SOUNDFONT_PLAYER_URL);
  }

  _trackInstrumentName(track: SfTrack) {
    return GM_SOUNDFONT[track.instrument.number] || "acoustic_grand_piano";
  }

  async _loadInstrument(name: string): Promise<SoundfontInstrument | null> {
    if (this.instruments.has(name)) {
      const v = this.instruments.get(name) ?? null;
      return v instanceof Promise ? await v : v;
    }
    const audioCtx = getAudioCtx()!;
    const Soundfont = globalWithSoundfont.Soundfont;
    if (!Soundfont) return null;
    const promise = Soundfont.instrument(audioCtx, name, {
      soundfont: "FluidR3_GM",
      destination: this.destination,
    }).catch((e: unknown) => {
      console.warn("Failed to load instrument:", name, e instanceof Error ? e.message : e);
      return null;
    });
    this.instruments.set(name, promise);
    const inst = await promise;
    this.instruments.set(name, inst);
    return inst;
  }

  async loadMidi(midi: SfMidi, _midiArrayBuffer: ArrayBuffer) {
    this.currentMidi = midi;
    this.mutedChannels.clear();
    const names = new Set<string>();
    midi.tracks.forEach((track) => {
      if (track.notes.length === 0 || track.instrument.percussion) return;
      names.add(this._trackInstrumentName(track));
    });
    await Promise.all([...names].map((n) => this._loadInstrument(n)));
  }

  isReady(midi: SfMidi | null) {
    if (!midi) return false;
    for (const track of midi.tracks) {
      if (track.notes.length === 0 || track.instrument.percussion) continue;
      const inst = this.instruments.get(this._trackInstrumentName(track));
      if (!inst || inst instanceof Promise) return false;
    }
    return true;
  }

  async play(fromSec: number) {
    if (!this.currentMidi) return;
    const audioCtx = getAudioCtx()!;
    this.startTime = audioCtx.currentTime + 0.05 - fromSec;
    this.trackCursors = this.currentMidi.tracks.map((track) => {
      let i = 0;
      while (i < track.notes.length && track.notes[i].time < fromSec) i++;
      return i;
    });
    this.playing = true;
    this._tick();
    this.tickTimerId = setInterval(() => this._tick(), SCHEDULE_INTERVAL_MS);
  }

  _tick() {
    if (!this.playing || !this.currentMidi) return;
    const audioCtx = getAudioCtx()!;
    const horizon = audioCtx.currentTime - this.startTime + SCHEDULE_AHEAD;
    this.currentMidi.tracks.forEach((track, i) => {
      if (track.notes.length === 0) return;
      if (typeof track.channel === "number" && this.mutedChannels.has(track.channel)) {
        // Advance cursor past any notes inside the schedule horizon so we
        // don't dump a backlog the moment the channel is unmuted.
        let cursor = this.trackCursors[i];
        while (cursor < track.notes.length && track.notes[cursor].time <= horizon) cursor++;
        this.trackCursors[i] = cursor;
        return;
      }
      const isDrum = track.instrument.percussion;
      const loaded = isDrum ? null : this.instruments.get(this._trackInstrumentName(track));
      const inst = loaded instanceof Promise ? null : (loaded ?? null);
      if (!isDrum && !inst) return;
      let cursor = this.trackCursors[i];
      while (cursor < track.notes.length) {
        const note = track.notes[cursor];
        if (note.time > horizon) break;
        const when = this.startTime + note.time;
        if (isDrum) {
          this._playDrumHit(note.midi, when, note.velocity);
        } else {
          try {
            const handle = inst!.play(note.name, when, {
              duration: note.duration,
              gain: note.velocity,
            });
            if (handle) this.scheduledNodes.push(handle);
          } catch {}
        }
        cursor++;
      }
      this.trackCursors[i] = cursor;
    });
    if (this.scheduledNodes.length > 4000) {
      this.scheduledNodes = this.scheduledNodes.slice(-2000);
    }
  }

  _stopTick() {
    if (this.tickTimerId) {
      clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
  }

  pause() {
    if (!this.playing) return;
    const audioCtx = getAudioCtx()!;
    this.pausedAt = Math.max(
      0,
      Math.min(this.currentMidi?.duration ?? 0, audioCtx.currentTime - this.startTime),
    );
    this.playing = false;
    this._stopTick();
    this._silence();
  }

  stop() {
    this.playing = false;
    this.pausedAt = 0;
    this._stopTick();
    this._silence();
  }

  seek(toSec: number) {
    const wasPlaying = this.playing;
    this._stopTick();
    this._silence();
    this.playing = false;
    this.pausedAt = toSec;
    if (wasPlaying) this.play(toSec);
  }

  getPositionSec() {
    if (this.playing) {
      const audioCtx = getAudioCtx()!;
      return Math.max(0, audioCtx.currentTime - this.startTime);
    }
    return this.pausedAt;
  }

  // Notes are scheduled per-event at audioCtx.currentTime, so there's no
  // synth-side batch buffer here — only the OS output buffer separates a
  // scheduled sample from a heard one.
  getLatencySec() {
    const ac = getAudioCtx();
    if (!ac) return 0;
    return ac.outputLatency || ac.baseLatency || 0;
  }

  setChannelMuted(channel: number, muted: boolean) {
    if (channel < 0 || channel > 15) return;
    if (muted) {
      this.mutedChannels.add(channel);
      // Stop any in-flight notes for that channel. soundfont-player's API
      // doesn't expose per-channel stops, so silence everything — the next
      // tick re-schedules unmuted channels from their cursor positions.
      this._silence();
    } else {
      this.mutedChannels.delete(channel);
    }
  }

  _silence() {
    this.scheduledNodes.forEach((n) => {
      try {
        n.stop();
      } catch {}
    });
    this.scheduledNodes = [];
    this.instruments.forEach((inst) => {
      if (inst && !(inst instanceof Promise) && inst.stop) {
        try {
          inst.stop();
        } catch {}
      }
    });
  }

  dispose() {
    this._stopTick();
    this._silence();
    // Each soundfont-player instrument has its own GainNode routed to
    // `destination`; detach so a fresh backend doesn't double up audio.
    this.instruments.forEach((inst) => {
      if (inst && !(inst instanceof Promise) && inst.out && inst.out.disconnect) {
        try {
          inst.out.disconnect();
        } catch {}
      }
    });
    this.instruments.clear();
    this.currentMidi = null;
    this.playing = false;
  }

  // ---- Synthesised drum kit (soundfont-player has no drum samples) ----

  // Each helper pushes every audio node it spawns into `scheduledNodes`
  // so a stop / pause / silence wipes the whole hit cleanly. Returning
  // only one of two nodes (the previous snare bug) left dangling
  // oscillators that kept ringing after the song stopped.
  _track(node: Stoppable) {
    this.scheduledNodes.push(node);
  }

  _playDrumHit(noteNum: number, when: number, velocity: number) {
    const v = velocity || 0.7;
    if (noteNum === 35 || noteNum === 36) {
      this._playKick(when, v);
      return;
    }
    if (noteNum === 38 || noteNum === 40 || noteNum === 37 || noteNum === 39) {
      this._playSnare(when, v);
      return;
    }
    if (noteNum === 42 || noteNum === 44) {
      this._playHat(when, v, 0.05);
      return;
    }
    if (noteNum === 46) {
      this._playHat(when, v, 0.3);
      return;
    }
    if (noteNum >= 49 && noteNum <= 59) {
      this._playCymbal(when, v);
      return;
    }
    if (noteNum >= 41 && noteNum <= 50) {
      this._playTom(when, v, noteNum);
      return;
    }
    this._playSnare(when, v * 0.5);
  }

  _playKick(when: number, v: number) {
    const audioCtx = getAudioCtx()!;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.frequency.setValueAtTime(150, when);
    osc.frequency.exponentialRampToValueAtTime(45, when + 0.14);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.95 * v, when + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.2);
    osc.connect(g);
    g.connect(this.destination!);
    osc.start(when);
    osc.stop(when + 0.25);
    this._track(osc);
  }

  _playSnare(when: number, v: number) {
    const audioCtx = getAudioCtx()!;
    const osc = audioCtx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 210;
    const oscG = audioCtx.createGain();
    oscG.gain.setValueAtTime(0.4 * v, when);
    oscG.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
    osc.connect(oscG);
    oscG.connect(this.destination!);
    osc.start(when);
    osc.stop(when + 0.1);
    this._track(osc);
    const bufLen = Math.floor(audioCtx.sampleRate * 0.15);
    const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1500;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.55 * v, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.destination!);
    src.start(when);
    src.stop(when + 0.15);
    this._track(src);
  }

  _playHat(when: number, v: number, decay: number) {
    const audioCtx = getAudioCtx()!;
    const bufLen = Math.floor(audioCtx.sampleRate * decay);
    const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 7000;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.22 * v, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + decay);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.destination!);
    src.start(when);
    src.stop(when + decay + 0.02);
    this._track(src);
  }

  _playCymbal(when: number, v: number) {
    const audioCtx = getAudioCtx()!;
    const bufLen = Math.floor(audioCtx.sampleRate * 0.6);
    const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 1.2);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 4500;
    const g = audioCtx.createGain();
    g.gain.value = 0.28 * v;
    src.connect(hp);
    hp.connect(g);
    g.connect(this.destination!);
    src.start(when);
    src.stop(when + 0.65);
    this._track(src);
  }

  _playTom(when: number, v: number, noteNum: number) {
    const audioCtx = getAudioCtx()!;
    const baseFreq = 90 + (noteNum - 41) * 18;
    const osc = audioCtx.createOscillator();
    osc.frequency.setValueAtTime(baseFreq, when);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.5, when + 0.22);
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.5 * v, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.28);
    osc.connect(g);
    g.connect(this.destination!);
    osc.start(when);
    osc.stop(when + 0.3);
    this._track(osc);
  }
}
