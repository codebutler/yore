// Audio POLICY: the desktop-wide master volume/mute preference (persisted +
// mirrored on the bus), the system beep, and the shared <script> loader the
// synth UMD bundles bootstrap from.
//
// The Web Audio MECHANISM — the single AudioContext, the master gain, the
// analysers, the DOM-free readers over them, worklet-module loading, and the
// PCM/mix/DAC scheduling buses — lives one layer down in
// `sdk/platform/audio.ts`, so that nothing under `sdk/` has to import upward
// into `js/` to reach an AudioContext (see that file's header for the full
// mechanism/policy line). Import the plumbing from there; import the
// preferences, the beep, and `loadScript` from here.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.ts + js/apps/amp/backend-*.ts) — neither this
// module nor the platform one knows anything about them.

import { storage } from "./app-state.ts";
import { property as busProperty } from "./bus.ts";
import {
  ensureAudio,
  getAudioCtx,
  getMasterGain,
  setMasterGainValue,
} from "../sdk/platform/audio.ts";

export const TOPIC_AUDIO = "yore.audio";

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v: number) {
  return Math.max(0, Math.min(1, v));
}
let desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
let muted = storage.getBool("yore-muted", false);

// Bus property mirroring volume + mute state. Subscribers receive the
// full snapshot { volume, muted } on each change.
export const audioProp = busProperty(TOPIC_AUDIO, { volume: desiredVolume, muted });

function effectiveGain() {
  return muted ? 0 : desiredVolume;
}

// Push the restored preference down to the platform layer immediately, so a
// graph built later (by ANY consumer, including one that only imports
// sdk/platform/audio.ts) comes up at the user's volume rather than full scale.
setMasterGainValue(effectiveGain());

export function getMasterVolume() {
  return desiredVolume;
}
export function isMuted() {
  return muted;
}
export function setMasterVolume(v: number) {
  desiredVolume = clampVol(v);
  storage.setNumber("yore-volume", desiredVolume);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("yore-muted", muted);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}

// Short one-shot tone — a "system beep" for scripts, alerts, etc. Routes
// through the master gain so the user's volume / mute settings apply. Safe to
// call before any user-gesture audio unlock — browsers that block autoplay just
// suspend until the next interaction.
//
// Defaults reproduce the classic flat square beep (Buzz, Slide). Pass `type`
// for a softer waveform and `decay` (seconds) for a smooth ding: a brief attack
// ramp (no onset click) into an exponential decay, instead of a flat tone with
// a hard stop. With `decay` set, `duration` is ignored — the envelope defines
// the length.
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as OscillatorType,
  decay = 0,
} = {}) {
  try {
    ensureAudio();
    const ctx = getAudioCtx();
    const master = getMasterGain();
    if (!ctx || !master) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    osc.connect(gain).connect(master);
    if (decay > 0) {
      const t0 = ctx.currentTime;
      const attack = 0.004;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(volume, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
      osc.start(t0);
      osc.stop(t0 + attack + decay + 0.02);
    } else {
      gain.gain.value = volume;
      osc.start();
      osc.stop(ctx.currentTime + duration);
    }
  } catch {
    /* ignore — no audio, autoplay blocked, etc. */
  }
}

// Lazy <script> loader for the synth UMD bundles. Cached per URL so a backend
// can call it freely during init without re-injecting the tag. Not audio
// plumbing at all — it stays here (rather than moving down with the rest)
// because it is genuinely DOM: it injects a <script> tag into document.head.
const _loadedScripts = new Map<string, Promise<void>>(); // url -> Promise

export function loadScript(url: string): Promise<void> {
  const cached = _loadedScripts.get(url);
  if (cached) return cached;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load: " + url));
    document.head.appendChild(s);
  });
  _loadedScripts.set(url, p);
  return p;
}
