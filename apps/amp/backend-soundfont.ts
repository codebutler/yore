import { observeSeekCompletion } from "./backend.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
// Soundfont-player backend: classic web-MIDI engine using gleitz's MIDI.js
// soundfonts via the soundfont-player UMD library. Percussion is hand-
// synthesised since the soundfont collection has no drum kit, only melodic
// instruments (the synthesis itself lives in the sdk/system/audio/device.ts
// seam — this file is DOM-free under the no-DOM gate, so it can't hold a live
// AudioContext/AudioNode itself).
//
// #807 DOM-free port: every `AudioContext`/`AudioNode` this file used to hold
// is gone. `getAudioCtx()`/`audioNow()`/`audioOutputLatencySec()` (the
// sdk/system/audio/device.ts seam) supply plain numbers; the live context/destination
// needed by the UMD `Soundfont.instrument()` call and drum synth remain inside
// this renderer boundary, so the app module never names a native audio type.

import { loadSampleRuntime } from "../../sdk/system/audio/backends.ts";
import { ensureAudio, audioNow, audioOutputLatencySec } from "../../sdk/system/audio/device.ts";
import { getAudioCtx, getMasterGain } from "../../sdk/system/audio/backends.ts";
import { playDrumHit } from "../../sdk/system/audio/device.ts";
import type { AmpMidi } from "./backend.ts";

const SOUNDFONT_PLAYER_URL = new URL(
  "../../vendor/soundfont-player/soundfont-player.js",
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
// the parsed-MIDI slice this backend reads. `ctx`/`destination` stay opaque
// (`unknown`) — this file never names AudioContext/AudioNode; the real
// values pass straight through to the UMD global untouched.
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
    ctx: unknown,
    name: string,
    opts: { soundfont: string; destination: unknown },
  ) => Promise<SoundfontInstrument>;
};
const globalWithSoundfont = globalThis as { Soundfont?: SoundfontModule };

type SfTrack = AmpMidi["tracks"][number];
type SfMidi = AmpMidi;
// Anything schedulable-then-stoppable: soundfont handles + drum-synth nodes.
type Stoppable = { stop: (when?: number) => void };

const SCHEDULE_AHEAD = 0.4; // schedule notes up to 400ms ahead of audio clock
const SCHEDULE_INTERVAL_MS = 80; // tick this often to top up

export class SoundfontBackend {
  declare onError?: (error: unknown) => unknown;
  // name → in-flight load Promise, then the loaded instrument (or null on failure)
  instruments: Map<string, Promise<SoundfontInstrument | null> | SoundfontInstrument | null> =
    new Map();
  scheduledNodes: Stoppable[] = [];
  destination: unknown = null;
  currentMidi: SfMidi | null = null;
  playing = false;
  startTime = 0; // audioNow() - songTime at play start
  pausedAt = 0;
  trackCursors: number[] = [];
  tickTimerId: ReturnType<typeof setInterval> | null = null;
  mutedChannels: Set<number> = new Set();

  async init() {
    ensureAudio();
    this.destination = getMasterGain();
    await loadSampleRuntime(SOUNDFONT_PLAYER_URL);
  }

  _trackInstrumentName(track: SfTrack) {
    return GM_SOUNDFONT[track.instrument.number] || "acoustic_grand_piano";
  }

  async _loadInstrument(name: string): Promise<SoundfontInstrument | null> {
    if (this.instruments.has(name)) {
      const v = this.instruments.get(name) ?? null;
      return v instanceof Promise ? await v : v;
    }
    const audioCtx = getAudioCtx();
    const Soundfont = globalWithSoundfont.Soundfont;
    if (!Soundfont) return null;
    const promise = Soundfont.instrument(audioCtx, name, {
      soundfont: "FluidR3_GM",
      destination: this.destination,
    }).catch((e: unknown) => {
      console.warn("Failed to load instrument:", name, e instanceof Error ? e.message : e);
      this.instruments.delete(name);
      throw e;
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

  isReady(midi?: SfMidi) {
    if (!midi) return false;
    for (const track of midi.tracks) {
      if (track.notes.length === 0 || track.instrument.percussion) continue;
      const inst = this.instruments.get(this._trackInstrumentName(track));
      if (!inst || inst instanceof Promise) return false;
    }
    return true;
  }

  play(fromSec: number) {
    return promiseFrom(() => {
      if (!this.currentMidi) return;
      this.startTime = audioNow() + 0.05 - fromSec;
      this.trackCursors = this.currentMidi.tracks.map((track) => {
        let i = 0;
        while (i < track.notes.length) {
          const note = track.notes[i];
          if (!note) throw new RangeError(`Soundfont note index ${String(i)} is out of range`);
          if (note.time >= fromSec) break;
          i++;
        }
        return i;
      });
      this.playing = true;
      this._tick();
      this.tickTimerId = setInterval(() => {
        this._tick();
      }, SCHEDULE_INTERVAL_MS);
    });
  }

  _tick() {
    if (!this.playing || !this.currentMidi) return;
    const horizon = audioNow() - this.startTime + SCHEDULE_AHEAD;
    this.currentMidi.tracks.forEach((track, i) => {
      if (track.notes.length === 0) return;
      if (typeof track.channel === "number" && this.mutedChannels.has(track.channel)) {
        // Advance cursor past any notes inside the schedule horizon so we
        // don't dump a backlog the moment the channel is unmuted.
        let cursor = this.trackCursors[i];
        if (cursor === undefined) throw new RangeError(`Soundfont cursor ${String(i)} is missing`);
        while (cursor < track.notes.length) {
          const note = track.notes[cursor];
          if (!note) throw new RangeError(`Soundfont note index ${String(cursor)} is out of range`);
          if (note.time > horizon) break;
          cursor++;
        }
        this.trackCursors[i] = cursor;
        return;
      }
      const isDrum = track.instrument.percussion;
      const loaded = isDrum ? null : this.instruments.get(this._trackInstrumentName(track));
      const inst = loaded instanceof Promise ? null : (loaded ?? null);
      if (!isDrum && !inst) return;
      let cursor = this.trackCursors[i];
      if (cursor === undefined) throw new RangeError(`Soundfont cursor ${String(i)} is missing`);
      while (cursor < track.notes.length) {
        const note = track.notes[cursor];
        if (!note) throw new RangeError(`Soundfont note index ${String(cursor)} is out of range`);
        if (note.time > horizon) break;
        const when = this.startTime + note.time;
        if (isDrum) {
          this._playDrumHit(note.midi, when, note.velocity);
        } else if (inst) {
          try {
            const handle = inst.play(note.name, when, {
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
    this.pausedAt = Math.max(
      0,
      Math.min(this.currentMidi?.duration ?? 0, audioNow() - this.startTime),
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
    if (wasPlaying) observeSeekCompletion(this, this.play(toSec));
  }

  getPositionSec() {
    if (this.playing) {
      return Math.max(0, audioNow() - this.startTime);
    }
    return this.pausedAt;
  }

  // Notes are scheduled per-event at audioNow(), so there's no synth-side
  // batch buffer here — only the OS output buffer separates a scheduled
  // sample from a heard one.
  getLatencySec() {
    return audioOutputLatencySec();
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
      if (inst && !(inst instanceof Promise) && inst.out) {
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
  // Actual synthesis lives in the sdk/system/audio/device.ts seam —
  // this file stays DOM-free, so it only dispatches + tracks the returned
  // Stoppable handles for cleanup.
  _playDrumHit(noteNum: number, when: number, velocity: number) {
    const hits = playDrumHit(this.destination, noteNum, when, velocity);
    this.scheduledNodes.push(...hits);
  }
}
