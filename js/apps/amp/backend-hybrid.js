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

import { getAudioCtx } from "../../audio.js";
import { loadScript, loadWorkletModule } from "./backend.js";
import { storage } from "../../app-state.js";

const MAIN_SF_URL = "soundfonts/GeneralUser-GS.sf2";
const CAT_SF_URL = "soundfonts/Meowsic-Cat.sf2";
const LIBFLUIDSYNTH_URL =
  "https://unpkg.com/js-synthesizer@1.13.0/externals/libfluidsynth-2.4.6.js";
const JS_SYNTH_URL = "https://unpkg.com/js-synthesizer@1.13.0/dist/js-synthesizer.js";
const JS_SYNTH_WORKLET_URL =
  "https://unpkg.com/js-synthesizer@1.13.0/dist/js-synthesizer.worklet.js";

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
function aggregateByChannel(midi) {
  const out = new Map();
  for (const t of midi.tracks) {
    if (!t.notes || t.notes.length === 0) continue;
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
function scoreChannel(e) {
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
    if (sorted[i].time < sorted[i - 1].time + sorted[i - 1].duration - 0.02) overlap++;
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

  const why = `prog=${e.programs.join("/")} notes=${count} avgPitch=${avgPitch.toFixed(0)} avgDur=${avgDur.toFixed(2)} mono=${(overlapRatio * 100).toFixed(0)}%`;
  return { score, why };
}

// Pick the single best vocal channel by scoring every channel and taking
// the highest. Returns { chans: Set<number>, mode, why } so the caller can
// log what was picked and why.
function findVocalChannels(midi) {
  if (!midi || !midi.tracks) return { chans: new Set(), mode: "none", why: "" };
  const byChan = aggregateByChannel(midi);
  let best = { channel: -1, score: -Infinity, why: "" };
  for (const e of byChan.values()) {
    const s = scoreChannel(e);
    if (s.score > best.score) best = { channel: e.channel, score: s.score, why: s.why };
  }
  return {
    chans: best.channel >= 0 && Number.isFinite(best.score) ? new Set([best.channel]) : new Set(),
    mode: "best-score",
    why: best.why,
  };
}

// Per-MIDI manual override. Set via `window.__setCatChannels(file, [chan,...])`
// from the console; we read it back on loadMidi keyed by current track file.
// Persists across sessions.
function manualOverride(file) {
  if (!file) return null;
  const arr = storage.getJson("cb-hybrid-channels:" + file, null);
  if (!Array.isArray(arr) || !arr.every((n) => typeof n === "number")) return null;
  return new Set(arr);
}

// Console helper so the user can fix a wrong auto-pick without UI: e.g.,
// __setCatChannels('numb.mid', [7])  routes channel 7 to the cat synth.
// Pass null/[] to clear the override and fall back to auto-detection.
if (typeof window !== "undefined") {
  /** @type {any} */ (window).__setCatChannels = (file, chans) => {
    if (!chans || chans.length === 0) storage.remove("cb-hybrid-channels:" + file);
    else storage.setJson("cb-hybrid-channels:" + file, chans);
    console.log("[hybrid] override saved for", file, "→", chans);
  };
}

async function loadSynth(audioCtx, destination, sfUrl) {
  const synth = new window.JSSynth.AudioWorkletNodeSynthesizer();
  synth.init(audioCtx.sampleRate);
  // Must create the node (and thus open the worklet message port) before
  // any other synth method — including loadSFont.
  const node = synth.createAudioNode(audioCtx);
  node.connect(destination);
  const resp = await fetch(sfUrl);
  if (!resp.ok) throw new Error("SoundFont fetch failed: " + resp.status + " " + sfUrl);
  const buf = await resp.arrayBuffer();
  await synth.loadSFont(buf);
  return { synth, node };
}

export class HybridBackend {
  constructor() {
    this.main = null; // { synth, node }
    this.cat = null;
    this.currentMidi = null;
    this.playing = false;
    this.playStartTime = 0;
    this.pausedAt = 0;
    this.vocalChannels = new Set();
    this.userMutedChannels = new Set();
  }

  async init(audioCtx, destination) {
    await loadScript(JS_SYNTH_URL);
    await loadWorkletModule(audioCtx, LIBFLUIDSYNTH_URL);
    await loadWorkletModule(audioCtx, JS_SYNTH_WORKLET_URL);
    [this.main, this.cat] = await Promise.all([
      loadSynth(audioCtx, destination, MAIN_SF_URL),
      loadSynth(audioCtx, destination, CAT_SF_URL),
    ]);
  }

  dispose() {
    for (const s of [this.main, this.cat]) {
      if (!s) continue;
      try {
        s.synth.stopPlayer();
      } catch (e) {}
      try {
        s.synth.resetPlayer();
      } catch (e) {}
      try {
        s.node.disconnect();
      } catch (e) {}
      try {
        s.synth.close();
      } catch (e) {}
    }
    this.main = null;
    this.cat = null;
    this.currentMidi = null;
    this.playing = false;
  }

  isReady() {
    return !!(this.main && this.cat);
  }

  _secToTick(sec) {
    if (!this.currentMidi || !this.currentMidi.duration) return 0;
    const totalTicks = this.currentMidi.durationTicks || 0;
    return Math.max(0, Math.floor(totalTicks * (sec / this.currentMidi.duration)));
  }

  // Per-MIDI prep: identify the vocal channels, load the raw .mid into both
  // SMF players, then mute the opposite synth's vocal/non-vocal channels via
  // CC7 so each channel is audible on exactly one synth.
  async loadMidi(midi, midiArrayBuffer, file) {
    this.currentMidi = midi;
    this.userMutedChannels.clear();
    if (!this.main || !this.cat) return;
    // Honour an explicit per-song override if the user has set one via
    // window.__setCatChannels; otherwise auto-detect.
    const override = manualOverride(file);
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
      } catch (e) {}
      try {
        await s.synth.resetPlayer();
      } catch (e) {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch (e) {}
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
      } catch (e) {}
      try {
        this.cat.synth.midiControl(c, 7, catVol);
      } catch (e) {}
    }
  }

  async play(fromSec) {
    if (!this.main || !this.cat) return;
    const tick = this._secToTick(fromSec);
    for (const s of [this.main, this.cat]) {
      try {
        await s.synth.seekPlayer(fromSec > 0.01 ? tick : 0);
      } catch (e) {}
    }
    this._applyChannelRouting();
    this.playStartTime = getAudioCtx().currentTime - fromSec;
    this.playing = true;
    // Start both players as close together as possible. They each schedule on
    // the audio thread from here, so any tiny gap between these two awaits is
    // absorbed by the SMF player's tick clock — they stay in lockstep.
    await Promise.all([this.main.synth.playPlayer(), this.cat.synth.playPlayer()]);
  }

  pause() {
    if (!this.main || !this.cat || !this.playing) return;
    this.pausedAt = Math.max(0, getAudioCtx().currentTime - this.playStartTime);
    this.playing = false;
    for (const s of [this.main, this.cat]) {
      try {
        s.synth.stopPlayer();
      } catch (e) {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch (e) {}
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
      } catch (e) {}
      try {
        s.synth.seekPlayer(0);
      } catch (e) {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch (e) {}
      }
    }
  }

  seek(toSec) {
    if (!this.main || !this.cat || !this.currentMidi) return;
    const wasPlaying = this.playing;
    const tick = this._secToTick(toSec);
    for (const s of [this.main, this.cat]) {
      try {
        s.synth.stopPlayer();
      } catch (e) {}
      for (let c = 0; c < 16; c++) {
        try {
          s.synth.midiAllSoundsOff(c);
        } catch (e) {}
      }
      try {
        s.synth.seekPlayer(tick);
      } catch (e) {}
    }
    this._applyChannelRouting();
    if (wasPlaying) {
      this.playStartTime = getAudioCtx().currentTime - toSec;
      try {
        this.main.synth.playPlayer();
      } catch (e) {}
      try {
        this.cat.synth.playPlayer();
      } catch (e) {}
    } else {
      this.pausedAt = toSec;
    }
  }

  getPositionSec() {
    if (this.playing) return Math.max(0, getAudioCtx().currentTime - this.playStartTime);
    return this.pausedAt;
  }

  // Same model as FluidSynthBackend.getLatencySec — both synth instances
  // render in 128-frame quanta inside the AudioWorklet.
  getLatencySec() {
    const ac = getAudioCtx();
    if (!ac) return 0;
    return (ac.outputLatency || ac.baseLatency || 0) + 128 / ac.sampleRate;
  }

  getCatChannels() {
    return [...this.vocalChannels];
  }

  setChannelMuted(channel, muted) {
    if (channel < 0 || channel > 15) return;
    if (muted) this.userMutedChannels.add(channel);
    else this.userMutedChannels.delete(channel);
    this._applyChannelRouting();
    if (muted && this.main && this.cat) {
      try {
        this.main.synth.midiAllNotesOff(channel);
      } catch (e) {}
      try {
        this.cat.synth.midiAllNotesOff(channel);
      } catch (e) {}
    }
  }
}
