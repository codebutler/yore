// Sounds synthesized via Tone.js. No audio files — small synth
// recipes for the iconic door creak/slam, message ding, and invite knock.
// Tone.js is loaded lazily on first sound play so users who never sign
// on don't pay for it.

import { current as currentIdentity } from '../../identity.js';

// Tone.js is loaded lazily on first sound play. If the CDN flakes
// (network drop, transient 5xx, mid-deploy), sounds silently no-op
// instead of throwing — getTone() catches the import failure once and
// returns null forever after so the chat app keeps working without
// audio. Try a couple of CDNs in order before giving up.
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
      } catch (e) {
        lastErr = e;
      }
    }
    console.warn('[Buddies] Tone.js failed to load — sounds disabled.', lastErr);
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
      console.warn('[Buddies] Tone.start() failed — sounds disabled.', e);
      return null;
    }
  }
  return Tone;
}

function isAllowed() {
  if (document.hidden) return false;
  const id = currentIdentity();
  if (id && id.prefs && id.prefs.soundsEnabled === false) return false;
  return true;
}

export async function doorOpen() {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.01, decay: 0.18, sustain: 0, release: 0.35 },
    }).toDestination();
    synth.volume.value = -10;
    synth.triggerAttackRelease('E5', 0.25, now);
    synth.triggerAttackRelease('B5', 0.3, now + 0.07);
    setTimeout(() => synth.dispose(), 800);
  } catch (e) { console.warn('[Buddies] doorOpen failed', e); }
}

export async function doorSlam() {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const noise = new Tone.Noise('brown');
    const filter = new Tone.Filter({ frequency: 200, type: 'lowpass', Q: 4 });
    const gain = new Tone.Gain(0);
    noise.chain(filter, gain, Tone.Destination);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.4, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    noise.start(now);
    noise.stop(now + 0.2);
    setTimeout(() => { noise.dispose(); filter.dispose(); gain.dispose(); }, 400);
  } catch (e) { console.warn('[Buddies] doorSlam failed', e); }
}

export async function messageDing() {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.005, decay: 0.12, sustain: 0, release: 0.1 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease('A5', 0.08, now);
    synth.triggerAttackRelease('D6', 0.12, now + 0.09);
    setTimeout(() => synth.dispose(), 500);
  } catch (e) { console.warn('[Buddies] messageDing failed', e); }
}

export async function knock() {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const filter = new Tone.Filter({ frequency: 250, type: 'lowpass' }).toDestination();
    const noise = new Tone.Noise('pink').connect(filter);
    const gain = new Tone.Gain(0);
    filter.connect(gain);
    gain.connect(Tone.Destination);
    function thump(t) {
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.35, t + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    }
    thump(now);
    thump(now + 0.18);
    noise.start(now);
    noise.stop(now + 0.3);
    setTimeout(() => { noise.dispose(); filter.dispose(); gain.dispose(); }, 500);
  } catch (e) { console.warn('[Buddies] knock failed', e); }
}
