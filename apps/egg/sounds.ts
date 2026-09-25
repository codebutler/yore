// Small synth sounds via Tone.js. Loader mirrors js/apps/buzz/sounds.js:
// multi-CDN fallback, all sounds silently no-op if the import fails.
//
// Respects tab visibility (don't beep at background tabs) and the global
// audio module's mute/volume so the pet honours the player's mute toggle.

import { isTabHidden } from "../../../sdk/platform/tab.ts";
import { isMuted, getMasterVolume } from "../../../sdk/system/audio.ts";

// Minimal structural view of the vendored Tone.js surface this module uses.
// The vendored bundle is untyped; every synth node here shares one shape.
type ToneSynthNode = {
  toDestination: () => ToneSynthNode;
  volume: { value: number };
  start: () => void;
  stop: (time: string) => void;
  triggerAttackRelease: (note: string, duration: string, time?: string) => void;
  dispose: () => void;
};
type ToneModule = {
  start: () => Promise<void>;
  Oscillator: new (opts: { type: string; frequency: number }) => ToneSynthNode;
  MembraneSynth: new (opts: { pitchDecay: number; octaves: number }) => ToneSynthNode;
  Synth: new (opts: { oscillator: { type: string } }) => ToneSynthNode;
};

let TonePromise: Promise<ToneModule | null> | null = null;
function getTone() {
  if (TonePromise) return TonePromise;
  // Vendored Tone.js (issue #72) — local bundle, no CDN.
  const candidates = [new URL("../../../vendor/tone/tone.mjs", import.meta.url).href];
  TonePromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const mod = await import(/* @vite-ignore */ url);
        return mod.default || mod;
      } catch (e) {
        lastErr = e;
      }
    }
    console.warn("[Egg] Tone.js failed to load — sounds disabled.", lastErr);
    return null;
  })();
  return TonePromise;
}

let started = false;
async function ensureStarted() {
  const Tone = await getTone();
  if (!Tone) return null;
  if (!started) {
    try {
      await Tone.start();
      started = true;
    } catch (e) {
      console.warn("[Egg] Tone.start() failed.", e);
      return null;
    }
  }
  return Tone;
}

function allowed() {
  if (isTabHidden()) return false;
  if (isMuted()) return false;
  return true;
}

function gain() {
  // Egg sounds are bleeps, intentionally a bit quieter than the
  // music player. Scale by master volume so a global mute / drag covers us.
  return -18 + 6 * getMasterVolume();
}

// ── public API ─────────────────────────────────────────────────────────

export async function beep() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Oscillator({ type: "square", frequency: 880 }).toDestination();
  synth.volume.value = gain();
  synth.start();
  synth.stop(`+0.08`);
  setTimeout(() => synth.dispose(), 200);
}

export async function munch() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 3 }).toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease("C2", "16n");
  setTimeout(() => synth.dispose(), 300);
}

export async function gameWin() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: "triangle" } }).toDestination();
  synth.volume.value = gain();
  const notes = ["C5", "E5", "G5"];
  notes.forEach((n, i) => {
    synth.triggerAttackRelease(n, "16n", `+${i * 0.08}`);
  });
  setTimeout(() => synth.dispose(), 600);
}

export async function gameLose() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: "square" } }).toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease("E4", "8n", "+0");
  synth.triggerAttackRelease("C4", "4n", "+0.12");
  setTimeout(() => synth.dispose(), 600);
}

export async function tombstoneToll() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.MembraneSynth({ pitchDecay: 0.1, octaves: 4 }).toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease("A1", "4n", "+0");
  synth.triggerAttackRelease("A1", "4n", "+0.5");
  setTimeout(() => synth.dispose(), 1400);
}

export async function hatchJingle() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: "triangle" } }).toDestination();
  synth.volume.value = gain();
  ["G4", "B4", "D5", "G5"].forEach((n, i) => {
    synth.triggerAttackRelease(n, "16n", `+${i * 0.1}`);
  });
  setTimeout(() => synth.dispose(), 700);
}
