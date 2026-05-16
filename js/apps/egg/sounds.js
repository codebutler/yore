// Small synth sounds via Tone.js. Loader mirrors js/apps/chat/sounds.js:
// multi-CDN fallback, all sounds silently no-op if the import fails.
//
// Respects document.hidden (don't beep at background tabs) and the global
// audio module's mute/volume so the pet honours the player's mute toggle.

import { isMuted, getMasterVolume } from '../../audio.js';

let TonePromise = null;
function getTone() {
  if (TonePromise) return TonePromise;
  const candidates = [
    'https://esm.run/tone',
    'https://esm.sh/tone',
    'https://cdn.jsdelivr.net/npm/tone/+esm',
  ];
  TonePromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const mod = await import(/* @vite-ignore */ url);
        return mod.default || mod;
      } catch (e) { lastErr = e; }
    }
    console.warn('[Tamagotchi] Tone.js failed to load — sounds disabled.', lastErr);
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
      console.warn('[Tamagotchi] Tone.start() failed.', e);
      return null;
    }
  }
  return Tone;
}

function allowed() {
  if (document.hidden) return false;
  if (isMuted()) return false;
  return true;
}

function gain() {
  // Tamagotchi sounds are bleeps, intentionally a bit quieter than the
  // music player. Scale by master volume so a global mute / drag covers us.
  return -18 + 6 * getMasterVolume();
}

// ── public API ─────────────────────────────────────────────────────────

export async function beep() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Oscillator({ type: 'square', frequency: 880 })
    .toDestination();
  synth.volume.value = gain();
  synth.start();
  synth.stop(`+0.08`);
  setTimeout(() => synth.dispose(), 200);
}

export async function munch() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 3 })
    .toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease('C2', '16n');
  setTimeout(() => synth.dispose(), 300);
}

export async function gameWin() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: 'triangle' } }).toDestination();
  synth.volume.value = gain();
  const notes = ['C5', 'E5', 'G5'];
  notes.forEach((n, i) => {
    synth.triggerAttackRelease(n, '16n', `+${i * 0.08}`);
  });
  setTimeout(() => synth.dispose(), 600);
}

export async function gameLose() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: 'square' } }).toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease('E4', '8n', '+0');
  synth.triggerAttackRelease('C4', '4n', '+0.12');
  setTimeout(() => synth.dispose(), 600);
}

export async function tombstoneToll() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.MembraneSynth({ pitchDecay: 0.1, octaves: 4 }).toDestination();
  synth.volume.value = gain();
  synth.triggerAttackRelease('A1', '4n', '+0');
  synth.triggerAttackRelease('A1', '4n', '+0.5');
  setTimeout(() => synth.dispose(), 1400);
}

export async function hatchJingle() {
  if (!allowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  const synth = new Tone.Synth({ oscillator: { type: 'triangle' } }).toDestination();
  synth.volume.value = gain();
  ['G4', 'B4', 'D5', 'G5'].forEach((n, i) => {
    synth.triggerAttackRelease(n, '16n', `+${i * 0.1}`);
  });
  setTimeout(() => synth.dispose(), 700);
}
