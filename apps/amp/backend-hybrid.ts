import { readAudioAsset } from "../../sdk/system/audio/backends.ts";
// Hybrid backend: two FluidSynth instances playing the same MIDI in lockstep,
// with channels split between them. The "main" synth (GeneralUser-GS) plays
// every channel except identified vocal channels; the "cat" synth (Meowsic-Cat)
// plays only the vocal channels. Channels are muted on the opposite synth via
// CC7 (channel volume) = 0 so each note is heard from exactly one of the two.
//
// Vocal channels are identified at loadMidi() time by scanning parsed-MIDI
// track instruments. We use GM program-number heuristics (52–54: choir/voice,
// 85: lead-5 voice) plus a name-substring fallback. Program changes that occur
// mid-song are NOT re-routed — if a "vocal" channel later switches to a piano
// program, you'll hear it as cat-piano, which is on-brand for this mode.
//
// #807 DOM-free port: every `AudioContext`/`AudioNode`/`Window` this file used
// to hold is gone. The shared platform audio graph is acquired by `init()`;
// the numbers it needs (currentTime, sampleRate, latency) come from the
// sdk/system/audio/device.ts seam (audioNow/audioSampleRate/workletLatencySec), and
// the one call that genuinely needs the live context (loadWorkletModule) goes
// through its no-context variant (loadSharedWorkletModule).

import { loadRuntimeBundle } from "../../sdk/system/audio/runtime-bundle.ts";
import {
  ensureAudio,
  loadSharedWorkletModule,
  audioNow,
  audioSampleRate,
  workletLatencySec,
} from "../../sdk/system/audio/device.ts";
import { getAudioCtx, getMasterGain } from "../../sdk/system/audio/backends.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { observeSeekCompletion, type AmpMidi } from "./backend.ts";

// Structural view of the vendored js-synthesizer surface this backend uses
// (window.JSSynth is a UMD global realized by the platform bundle loader). `ctx`/`dest` stay
// opaque — this file never names AudioContext/AudioNode.
type OpaqueAudioNode = {
  connect(dest: unknown): void;
  disconnect(): void;
};
type JsSynth = {
  init: (sampleRate: number) => void;
  createAudioNode: (ctx: unknown) => OpaqueAudioNode;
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
type SynthPair = { synth: JsSynth; node: OpaqueAudioNode };

// The slice of the parsed-MIDI model (js/midi.js) this backend reads.
type MidiNote = { time: number; duration: number; midi: number };
export type ParsedMidi = AmpMidi;

type ChannelAggregate = { channel: number; notes: MidiNote[]; programs: number[]; names: string[] };

const globalWithSynth = globalThis as {
  JSSynth?: { AudioWorkletNodeSynthesizer: new () => JsSynth };
  __setCatChannels?: (file: string, chans: number[] | null) => void;
};

// Named by URL, as the vendored synth below is: a packaged app carries the
// files its code names so (these are also the SoundFonts Amp's other
// backends read by the same relative names, amp-model.ts BACKEND_OPTIONS).
const MAIN_SF_URL = new URL("../../soundfonts/GeneralUser-GS.sf3", import.meta.url).href;
const CAT_SF_URL = new URL("../../soundfonts/Meowsic-Cat.sf3", import.meta.url).href;
const LIBFLUIDSYNTH_URL = new URL(
  "../../vendor/js-synthesizer/libfluidsynth-2.4.6-with-libsndfile.js",
  import.meta.url,
).href;
const JS_SYNTH_URL = new URL("../../vendor/js-synthesizer/js-synthesizer.js", import.meta.url).href;
const JS_SYNTH_WORKLET_URL = new URL(
  "../../vendor/js-synthesizer/js-synthesizer.worklet.js",
  import.meta.url,
).href;

// GM voice programs: 52=Choir Aahs, 53=Voice Oohs, 54=Synth Voice,
// 85=Lead 6 Voice. Strong (but not sufficient) signal — many MIDIs tag a
// sparse harmony track as choir-aahs while the actual sung melody is on
// some other instrument.
const TRUE_VOICE_PROGRAMS = new Set([52, 53, 54, 85]);
// GM solo melodic programs commonly used to carry the vocal line in
// instrumental MIDI arrangements: woodwinds + reeds + soprano-range brass
// + solo synth leads. These are the "this MIDI was meant to be sung over"
// tells.
const SOLO_MELODIC_PROGRAMS = new Set([
  56,
  57,
  58,
  59, // Trumpet, Trombone, Tuba, Muted Trumpet
  64,
  65,
  66,
  67, // Soprano/Alto/Tenor/Baritone Sax
  68,
  69,
  70,
  71,
  72,
  73,
  74, // Oboe, English Horn, Bassoon, Clarinet, Piccolo, Flute, Recorder
  80,
  81,
  82,
  83,
  84,
  86,
  87, // Synth Lead 1-5,7,8 (85 is in TRUE_VOICE_PROGRAMS)
]);
const NAME_RE = /vocal|voice|lead|melody|sing/i;
const BASS_PROGRAMS_LO = 32;
const BASS_PROGRAMS_HI = 39;

// Aggregate notes per channel across all tracks that target the same MIDI
// channel — many MIDIs split a single vocal line across multiple tracks
// with program changes. Returns Map<channel, {channel, notes[], programs[], names[]}>.
function aggregateByChannel(midi: ParsedMidi): Map<number, ChannelAggregate> {
  const out = new Map<number, ChannelAggregate>();
  for (const t of midi.tracks) {
    if (t.notes.length === 0) continue;
    if (typeof t.channel !== "number") continue;
    let e = out.get(t.channel);
    if (!e) {
      e = { channel: t.channel, notes: [], programs: [], names: [] };
      out.set(t.channel, e);
    }
    e.notes.push(...t.notes);
    e.programs.push(t.instrument.number);
    if (t.name) e.names.push(t.name);
  }
  return out;
}

// Score one channel's aggregate signal as a "looks like the lead vocal line"
// likelihood. Returns a score (higher = more vocal-like) and the features so
// they can be logged for debugging.
function scoreChannel(e: ChannelAggregate) {
  if (e.channel === 9) return { score: -Infinity, why: "drums" };
  const count = e.notes.length;
  if (count < 30) return { score: -Infinity, why: "too few notes" };
  // If any program on this channel is a bass, treat the whole channel as
  // bass — channels rarely change role between instruments mid-song.
  if (e.programs.some((p) => p >= BASS_PROGRAMS_LO && p <= BASS_PROGRAMS_HI)) {
    return { score: -Infinity, why: "bass family" };
  }
  const sorted = [...e.notes].sort((a, b) => a.time - b.time);
  const avgPitch = e.notes.reduce((a, n) => a + n.midi, 0) / count;
  const avgDur = e.notes.reduce((a, n) => a + n.duration, 0) / count;
  // Monophonic ratio: fraction of notes that start before the previous
  // note's sustain ends. Vocals sit near 0%; chords/pads sit above 40%.
  let overlap = 0;
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const previous = sorted[i - 1];
    if (current && previous && current.time < previous.time + previous.duration - 0.02) overlap++;
  }
  const overlapRatio = overlap / Math.max(1, sorted.length - 1);
  const monophonic = overlapRatio < 0.12;
  const midPitch = avgPitch >= 55 && avgPitch <= 80;
  const modDur = avgDur >= 0.15 && avgDur <= 1.5;
  const modCount = count >= 80 && count <= 700;

  // The bonus stack reflects the qualitative signal in our test MIDIs: a
  // monophonic mid-pitch solo-instrument with moderate density is almost
  // always the vocal line.
  let score = avgPitch * 1.2 + count * 0.03;
  if (monophonic) score += 40;
  if (midPitch) score += 20;
  if (modDur) score += 15;
  if (modCount) score += 10;
  if (e.programs.some((p) => TRUE_VOICE_PROGRAMS.has(p))) score += 25;
  if (e.programs.some((p) => SOLO_MELODIC_PROGRAMS.has(p))) score += 18;
  if (e.names.some((n) => NAME_RE.test(n))) score += 25;
  if (overlapRatio > 0.4) score -= 60;
  if (avgDur > 1.8) score -= 50;
  if (avgDur < 0.06) score -= 50;
  if (avgPitch < 45 || avgPitch > 88) score -= 25;
  const range = Math.max(...e.notes.map((n) => n.midi)) - Math.min(...e.notes.map((n) => n.midi));
  if (range < 4) score -= 30; // single-pitch ostinato

  const why = `prog=${e.programs.join("/")} notes=${String(count)} avgPitch=${avgPitch.toFixed(0)} avgDur=${avgDur.toFixed(2)} mono=${(overlapRatio * 100).toFixed(0)}%`;
  return { score, why };
}

// Pick the single best vocal channel by scoring every channel and taking
// the highest. Returns { chans: Set<number>, mode, why } so the caller can
// log what was picked and why.
function findVocalChannels(midi: ParsedMidi | null | undefined): {
  chans: Set<number>;
  mode: string;
  why: string;
} {
  if (!midi) return { chans: new Set<number>(), mode: "none", why: "" };
  const byChan = aggregateByChannel(midi);
  let best = { channel: -1, score: -Infinity, why: "" };
  for (const e of byChan.values()) {
    const s = scoreChannel(e);
    if (s.score > best.score) best = { channel: e.channel, score: s.score, why: s.why };
  }
  return {
    chans:
      best.channel >= 0 && Number.isFinite(best.score)
        ? new Set([best.channel])
        : new Set<number>(),
    mode: "best-score",
    why: best.why,
  };
}

// Per-MIDI manual override. Set via `window.__setCatChannels(file, [chan,...])`
// from the console; we read it back on loadMidi keyed by current track file.
// Persists across sessions.
function manualOverride(file: string): Set<number> | null {
  if (!file) return null;
  const arr: unknown = storage.getJson("yore-hybrid-channels:" + file, null);
  if (!Array.isArray(arr) || !arr.every((n) => typeof n === "number")) return null;
  return new Set(arr);
}

// Console helper so the user can fix a wrong auto-pick without UI: e.g.,
// __setCatChannels('numb.mid', [7])  routes channel 7 to the cat synth.
// Pass null/[] to clear the override and fall back to auto-detection.
//
// Installed from init(), NOT at module scope: importing this module must not
// mutate the global object as a side effect (the classic `typeof window !==
// "undefined"` guard did that job before the port; `window` isn't nameable
// under the no-DOM gate, and init() is the strictly better hook anyway — the
// helper only means anything once a Hybrid backend actually exists).
function installConsoleOverrideHelper(): void {
  globalWithSynth.__setCatChannels = (file, chans) => {
    if (!chans || chans.length === 0) storage.remove("yore-hybrid-channels:" + file);
    else storage.setJson("yore-hybrid-channels:" + file, chans);
    console.log("[hybrid] override saved for", file, "→", chans);
  };
}

async function loadSynth(
  audioCtx: unknown,
  destination: unknown,
  sfUrl: string,
): Promise<SynthPair> {
  const JSSynth = globalWithSynth.JSSynth;
  if (!JSSynth) throw new Error("js-synthesizer script not loaded");
  const synth = new JSSynth.AudioWorkletNodeSynthesizer();
  synth.init(audioSampleRate());
  // Must create the node (and thus open the worklet message port) before
  // any other synth method — including loadSFont.
  const node = synth.createAudioNode(audioCtx);
  try {
    node.connect(destination);
    const buf = await readAudioAsset(sfUrl);
    await synth.loadSFont(buf);
    return { synth, node };
  } catch (error) {
    const errors = [error];
    for (const release of [
      () => {
        node.disconnect();
      },
      () => {
        synth.close();
      },
    ]) {
      try {
        release();
      } catch (cleanup) {
        errors.push(cleanup);
      }
    }
    if (errors.length > 1) throw new AggregateError(errors, "Synth initialization rollback failed");
    throw error;
  }
}

export class HybridBackend {
  declare onError?: (error: unknown) => unknown;
  constructor(private readonly override: (file: string) => Set<number> | null = manualOverride) {}
  main: SynthPair | null = null;
  cat: SynthPair | null = null;
  currentMidi: ParsedMidi | null = null;
  playing = false;
  playStartTime = 0;
  pausedAt = 0;
  vocalChannels: Set<number> = new Set();
  userMutedChannels: Set<number> = new Set();

  async init() {
    ensureAudio();
    const audioCtx = getAudioCtx();
    const destination = getMasterGain();
    if (!audioCtx || !destination) throw new Error("shared audio graph unavailable");
    installConsoleOverrideHelper();
    await loadRuntimeBundle(JS_SYNTH_URL);
    await loadSharedWorkletModule(LIBFLUIDSYNTH_URL);
    await loadSharedWorkletModule(JS_SYNTH_WORKLET_URL);
    const results = await Promise.allSettled([
      loadSynth(audioCtx, destination, MAIN_SF_URL),
      loadSynth(audioCtx, destination, CAT_SF_URL),
    ]);
    this.main = results[0].status === "fulfilled" ? results[0].value : null;
    this.cat = results[1].status === "fulfilled" ? results[1].value : null;
    const errors: unknown[] = results
      .filter((r) => r.status === "rejected")
      .map((r) => {
        const reason: unknown = r.reason;
        return reason;
      });
    if (errors.length) {
      try {
        this.dispose();
      } catch (cleanup) {
        errors.push(cleanup);
      }
      throw new AggregateError(errors, "Hybrid initialization failed");
    }
  }

  dispose() {
    const owners = [this.main, this.cat];
    this.main = null;
    this.cat = null;
    this.currentMidi = null;
    this.playing = false;
    const errors: unknown[] = [];
    for (const owner of owners) {
      if (!owner) continue;
      for (const release of [
        () => owner.synth.stopPlayer(),
        () => {
          owner.node.disconnect();
        },
        () => {
          owner.synth.close();
        },
      ]) {
        try {
          release();
        } catch (error) {
          errors.push(error);
        }
      }
    }
    if (errors.length) throw new AggregateError(errors, "Hybrid disposal failed");
  }

  isReady() {
    return !!(this.main && this.cat);
  }

  _secToTick(sec: number) {
    if (!this.currentMidi || !this.currentMidi.duration) return 0;
    const totalTicks = this.currentMidi.durationTicks || 0;
    return Math.max(0, Math.floor(totalTicks * (sec / this.currentMidi.duration)));
  }

  // Per-MIDI prep: identify the vocal channels, load the raw .mid into both
  // SMF players, then mute the opposite synth's vocal/non-vocal channels via
  // CC7 so each channel is audible on exactly one synth.
  async loadMidi(midi: ParsedMidi, midiArrayBuffer: ArrayBuffer, file: string) {
    this.currentMidi = midi;
    this.userMutedChannels.clear();
    if (!this.main || !this.cat) return;
    // Honour an explicit per-song override if the user has set one via
    // window.__setCatChannels; otherwise auto-detect.
    const override = this.override(file);
    if (override) {
      this.vocalChannels = override;
      console.log(
        "[hybrid] vocal channels:",
        [...override].join(","),
        "via manual override for",
        file,
      );
    } else {
      const pick = findVocalChannels(midi);
      this.vocalChannels = pick.chans;
      console.log(
        "[hybrid] vocal channels:",
        [...pick.chans].join(",") || "(none)",
        "via",
        pick.mode,
        "—",
        pick.why,
      );
      console.log('[hybrid] to override: __setCatChannels("' + (file || "<file>") + '", [N])');
    }

    for (const s of [this.main, this.cat]) {
      try {
        await s.synth.stopPlayer();
      } catch {}
      try {
        await s.synth.resetPlayer();
      } catch {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch {}
      }
      await s.synth.addSMFDataToPlayer(midiArrayBuffer);
    }
    this._applyChannelRouting();
    this.pausedAt = 0;
  }

  // CC7 (channel volume) acts as a per-channel gate: 127 = pass, 0 = mute.
  // Re-applied after pause/seek because some synth states reset CCs.
  // User-muted channels force CC7=0 on both synths regardless of routing.
  _applyChannelRouting() {
    if (!this.main || !this.cat) return;
    for (let c = 0; c < 16; c++) {
      const isMuted = this.userMutedChannels.has(c);
      const isVocal = this.vocalChannels.has(c);
      const mainVol = isMuted ? 0 : isVocal ? 0 : 127;
      const catVol = isMuted ? 0 : isVocal ? 127 : 0;
      try {
        this.main.synth.midiControl(c, 7, mainVol);
      } catch {}
      try {
        this.cat.synth.midiControl(c, 7, catVol);
      } catch {}
    }
  }

  async play(fromSec: number) {
    if (!this.main || !this.cat) return;
    const tick = this._secToTick(fromSec);
    for (const s of [this.main, this.cat]) {
      try {
        await s.synth.seekPlayer(fromSec > 0.01 ? tick : 0);
      } catch {}
    }
    this._applyChannelRouting();
    this.playStartTime = audioNow() - fromSec;
    this.playing = true;
    // Start both players as close together as possible. They each schedule on
    // the audio thread from here, so any tiny gap between these two awaits is
    // absorbed by the SMF player's tick clock — they stay in lockstep.
    await Promise.all([this.main.synth.playPlayer(), this.cat.synth.playPlayer()]);
  }

  pause() {
    if (!this.main || !this.cat || !this.playing) return;
    this.pausedAt = Math.max(0, audioNow() - this.playStartTime);
    this.playing = false;
    for (const s of [this.main, this.cat]) {
      try {
        s.synth.stopPlayer();
      } catch {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch {}
      }
    }
  }

  stop() {
    this.playing = false;
    this.pausedAt = 0;
    if (!this.main || !this.cat) return;
    for (const s of [this.main, this.cat]) {
      try {
        s.synth.stopPlayer();
      } catch {}
      try {
        s.synth.seekPlayer(0);
      } catch {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch {}
      }
    }
  }

  seek(toSec: number) {
    if (!this.main || !this.cat || !this.currentMidi) return;
    const wasPlaying = this.playing;
    const tick = this._secToTick(toSec);
    for (const s of [this.main, this.cat]) {
      try {
        s.synth.stopPlayer();
      } catch {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch {}
      }
      try {
        s.synth.seekPlayer(tick);
      } catch {}
    }
    this._applyChannelRouting();
    if (wasPlaying) {
      this.playStartTime = audioNow() - toSec;
      try {
        observeSeekCompletion(this, this.main.synth.playPlayer());
      } catch {}
      try {
        observeSeekCompletion(this, this.cat.synth.playPlayer());
      } catch {}
    } else {
      this.pausedAt = toSec;
    }
  }

  getPositionSec() {
    if (this.playing) return Math.max(0, audioNow() - this.playStartTime);
    return this.pausedAt;
  }

  // Same model as FluidSynthBackend.getLatencySec — both synth instances
  // render in 128-frame quanta inside the AudioWorklet.
  getLatencySec() {
    return workletLatencySec();
  }

  getCatChannels() {
    return [...this.vocalChannels];
  }

  setChannelMuted(channel: number, muted: boolean) {
    if (channel < 0 || channel > 15) return;
    if (muted) this.userMutedChannels.add(channel);
    else this.userMutedChannels.delete(channel);
    this._applyChannelRouting();
    if (muted && this.main && this.cat) {
      try {
        this.main.synth.midiAllNotesOff(channel);
      } catch {}
      try {
        this.cat.synth.midiAllNotesOff(channel);
      } catch {}
    }
  }
}
