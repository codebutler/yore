// OS-level system sounds (login, logout) synthesized via Tone.js — no
// audio files. Best-effort: if Tone fails to load, sounds silently
// no-op (never block boot/login). Matches the pattern of
// js/network/sounds.js and js/buddies/sounds.js.

// Minimal structural view of the vendored (untyped) Tone.js surface we use.
type ToneSynth = {
  toDestination(): ToneSynth;
  volume: { value: number };
  triggerAttackRelease(note: string, duration: number, time: number): void;
  dispose(): void;
};
type ToneModule = {
  start(): Promise<unknown>;
  now(): number;
  Synth: unknown;
  PolySynth: new (voice: unknown, options: object) => ToneSynth;
};

let TonePromise: Promise<ToneModule | null> | null = null;
function getTone() {
  if (TonePromise) return TonePromise;
  // Vendored Tone.js (issue #72) — local bundle, no CDN.
  const candidates = [new URL("../../../../vendor/tone/tone.mjs", import.meta.url).href];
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
    console.warn("[system-sounds] Tone.js failed to load — system sounds disabled.", lastErr);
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
      console.warn("[system-sounds] Tone.start() failed — system sounds disabled.", e);
      return null;
    }
  }
  return Tone;
}

// XP-style ascending C-major arpeggio with bell-like (triangle) timbre.
// Played when the user successfully clicks "Log On" — both on first-run
// boot and on switch-user via the Start menu's Log Off item.
export async function loginChime() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "triangle" },
      envelope: { attack: 0.01, decay: 0.3, sustain: 0, release: 0.5 },
    }).toDestination();
    synth.volume.value = -6;
    synth.triggerAttackRelease("C5", 0.2, now);
    synth.triggerAttackRelease("E5", 0.2, now + 0.13);
    synth.triggerAttackRelease("G5", 0.2, now + 0.26);
    synth.triggerAttackRelease("C6", 0.45, now + 0.39);
    setTimeout(() => synth.dispose(), 1400);
  } catch (e) {
    console.warn("[system-sounds] loginChime failed", e);
  }
}

// Descending two-note logoff — gentle and final, softer than login.
// Played the moment the Log Off curtain appears (before the relog panel
// is shown).
export async function logoutChime() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sine" },
      envelope: { attack: 0.01, decay: 0.25, sustain: 0, release: 0.35 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease("G5", 0.2, now);
    synth.triggerAttackRelease("C5", 0.35, now + 0.16);
    setTimeout(() => synth.dispose(), 1000);
  } catch (e) {
    console.warn("[system-sounds] logoutChime failed", e);
  }
}
