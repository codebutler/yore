// Modem sounds for the dial-up modal. Synthesized via Tone.js — no
// audio files. Best-effort: if Tone fails to load, sounds silently
// no-op (never block the connection state machine).
//
// dialHandshake — V.32-ish two-tone screech + noise burst during connecting
// connectChime  — short rising arpeggio when online
// hangupTone    — DTMF-ish low blip on disconnect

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
    console.warn('[network-sounds] Tone.js failed to load — modem sounds disabled.', lastErr);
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
      console.warn('[network-sounds] Tone.start() failed — modem sounds disabled.', e);
      return null;
    }
  }
  return Tone;
}

export async function dialHandshake() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    // Two-tone alternating carrier (rough V.32 handshake feel).
    const synthA = new Tone.Oscillator({ frequency: 1080, type: 'sine' }).toDestination();
    const synthB = new Tone.Oscillator({ frequency: 1750, type: 'sine' }).toDestination();
    synthA.volume.value = -18;
    synthB.volume.value = -18;
    synthA.start(now).stop(now + 0.4);
    synthB.start(now + 0.4).stop(now + 0.9);
    // Static burst on top — the iconic shhhhh.
    const noise = new Tone.Noise('pink');
    const noiseFilter = new Tone.Filter({ frequency: 1500, type: 'bandpass', Q: 1.5 });
    const noiseGain = new Tone.Gain(0);
    noise.chain(noiseFilter, noiseGain, Tone.Destination);
    noiseGain.gain.setValueAtTime(0, now);
    noiseGain.gain.linearRampToValueAtTime(0.18, now + 0.05);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    noise.start(now).stop(now + 1.1);
    setTimeout(() => {
      synthA.dispose(); synthB.dispose();
      noise.dispose(); noiseFilter.dispose(); noiseGain.dispose();
    }, 1400);
  } catch (e) { console.warn('[network-sounds] dialHandshake failed', e); }
}

export async function connectChime() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.01, decay: 0.18, sustain: 0, release: 0.35 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease('E5', 0.18, now);
    synth.triggerAttackRelease('A5', 0.22, now + 0.10);
    synth.triggerAttackRelease('E6', 0.28, now + 0.22);
    setTimeout(() => synth.dispose(), 900);
  } catch (e) { console.warn('[network-sounds] connectChime failed', e); }
}

export async function hangupTone() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: 'square' },
      envelope: { attack: 0.005, decay: 0.1, sustain: 0, release: 0.05 },
    }).toDestination();
    synth.volume.value = -16;
    synth.triggerAttackRelease('A3', 0.12, now);
    synth.triggerAttackRelease('E3', 0.15, now + 0.13);
    setTimeout(() => synth.dispose(), 500);
  } catch (e) { console.warn('[network-sounds] hangupTone failed', e); }
}
