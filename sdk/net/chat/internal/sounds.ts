// Sounds synthesized via Tone.js. No audio files — small synth recipes
// for sign-on/sign-off chimes, message ding, and invite knock. Tone.js
// is loaded lazily on first sound play so users who never sign on
// don't pay for it.

import { getAppValue } from "../../../system/prefs.ts";
import { isPageHidden } from "../../../platform/lifecycle.ts";

// Tone.js ships with no .d.ts (vendor/tone/tone.mjs is a bare bundle), so
// this is a narrow structural view of exactly the surface this file
// touches — same "loose local interface" reasoning as js/apps/beacon/service/net.ts's
// BeaconRoom for an untyped third-party shape.
interface ToneParam {
  value: number;
  setValueAtTime(value: number, time: number): ToneParam;
  linearRampToValueAtTime(value: number, time: number): ToneParam;
  exponentialRampToValueAtTime(value: number, time: number): ToneParam;
}
interface ToneNode {
  connect(destination: ToneNode): this;
  dispose(): void;
}
interface ToneSynth extends ToneNode {
  volume: ToneParam;
  toDestination(): ToneSynth;
  triggerAttackRelease(note: string, duration: number, time: number): void;
}
interface ToneFilter extends ToneNode {
  toDestination(): ToneFilter;
}
interface ToneNoise extends ToneNode {
  start(time: number): ToneNoise;
  stop(time: number): ToneNoise;
}
interface ToneGain extends ToneNode {
  gain: ToneParam;
}
interface ToneStatic {
  now(): number;
  start(): Promise<void>;
  Destination: ToneNode;
  Synth: new (opts: {
    oscillator: { type: string };
    envelope: { attack: number; decay: number; sustain: number; release: number };
  }) => ToneSynth;
  Filter: new (opts: { frequency: number; type: string }) => ToneFilter;
  Noise: new (type: string) => ToneNoise;
  Gain: new (initial: number) => ToneGain;
}

// Tone.js is loaded lazily on first sound play. If the CDN flakes
// (network drop, transient 5xx, mid-deploy), sounds silently no-op
// instead of throwing — getTone() catches the import failure once and
// returns null forever after so the chat app keeps working without
// audio. Try a couple of CDNs in order before giving up.
let TonePromise: Promise<ToneStatic | null> | null = null;
function getTone(): Promise<ToneStatic | null> {
  if (TonePromise) return TonePromise;
  // Vendored Tone.js (issue #72) — local bundle, no CDN.
  const candidates = [new URL("../../../../vendor/tone/tone.mjs", import.meta.url).href];
  TonePromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const mod = await import(/* @vite-ignore */ url);
        return (mod.default || mod) as ToneStatic;
      } catch (e) {
        lastErr = e;
      }
    }
    console.warn("[Buzz] Tone.js failed to load — sounds disabled.", lastErr);
    return null;
  })();
  return TonePromise;
}

let started = false;
async function ensureStarted(): Promise<ToneStatic | null> {
  const Tone = await getTone();
  if (!Tone) return null;
  if (!started) {
    try {
      await Tone.start();
      started = true;
    } catch (e) {
      console.warn("[Buzz] Tone.start() failed — sounds disabled.", e);
      return null;
    }
  }
  return Tone;
}

function isAllowed(): boolean {
  if (isPageHidden()) return false;
  // Buzz's Preferences keep the sounds switch under Prefs ("buzz").
  if (getAppValue("buzz", "soundsEnabled") === false) return false;
  return true;
}

// Sign-on / sign-off form a matched pair: same two sine notes, reversed.
// Rising = arrival, falling = departure. Function names retain the
// AIM "door" framing for historical continuity with the presence code.
export async function doorOpen(): Promise<void> {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: "sine" },
      envelope: { attack: 0.005, decay: 0.18, sustain: 0, release: 0.2 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease("C5", 0.14, now);
    synth.triggerAttackRelease("G5", 0.22, now + 0.12);
    setTimeout(() => synth.dispose(), 600);
  } catch (e) {
    console.warn("[Buzz] doorOpen failed", e);
  }
}

export async function doorSlam(): Promise<void> {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: "sine" },
      envelope: { attack: 0.005, decay: 0.18, sustain: 0, release: 0.2 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease("G5", 0.14, now);
    synth.triggerAttackRelease("C5", 0.22, now + 0.12);
    setTimeout(() => synth.dispose(), 600);
  } catch (e) {
    console.warn("[Buzz] doorSlam failed", e);
  }
}

export async function messageDing(): Promise<void> {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: "sine" },
      envelope: { attack: 0.005, decay: 0.12, sustain: 0, release: 0.1 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease("A5", 0.08, now);
    synth.triggerAttackRelease("D6", 0.12, now + 0.09);
    setTimeout(() => synth.dispose(), 500);
  } catch (e) {
    console.warn("[Buzz] messageDing failed", e);
  }
}

export async function knock(): Promise<void> {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const filter = new Tone.Filter({ frequency: 250, type: "lowpass" }).toDestination();
    const noise = new Tone.Noise("pink").connect(filter);
    const gain = new Tone.Gain(0);
    filter.connect(gain);
    gain.connect(Tone.Destination);
    function thump(t: number) {
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.35, t + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    }
    thump(now);
    thump(now + 0.18);
    noise.start(now);
    noise.stop(now + 0.3);
    setTimeout(() => {
      noise.dispose();
      filter.dispose();
      gain.dispose();
    }, 500);
  } catch (e) {
    console.warn("[Buzz] knock failed", e);
  }
}
