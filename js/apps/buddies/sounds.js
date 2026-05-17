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
    // Wooden hinge creak. The defining feature of a creak is rapid
    // amplitude stutter (stick-slip friction in a dry hinge) layered
    // on a rising pitched tone — not a smooth sweep. Signal chain:
    //   sawtooth → resonant lowpass (wood timbre)
    //            → stutter gain (square LFO at 18Hz chops it on/off)
    //            → env gain (master fade in/out).
    const osc = new Tone.Oscillator({ type: 'sawtooth', frequency: 240 });
    const filter = new Tone.Filter({ frequency: 800, type: 'lowpass', Q: 8 });
    const stutter = new Tone.Gain(0);
    const env = new Tone.Gain(0);
    const lfo = new Tone.LFO({ type: 'square', frequency: 18, min: 0.08, max: 1 });
    osc.chain(filter, stutter, env, Tone.Destination);
    lfo.connect(stutter.gain);

    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(380, now + 0.35);
    filter.frequency.setValueAtTime(800, now);
    filter.frequency.linearRampToValueAtTime(2200, now + 0.4);
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(0.22, now + 0.03);
    env.gain.setValueAtTime(0.22, now + 0.32);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    osc.start(now);
    lfo.start(now);
    osc.stop(now + 0.5);
    lfo.stop(now + 0.5);

    setTimeout(() => {
      osc.dispose(); filter.dispose();
      stutter.dispose(); env.dispose(); lfo.dispose();
    }, 800);
  } catch (e) { console.warn('[Buddies] doorOpen failed', e); }
}

export async function doorSlam() {
  if (!isAllowed()) return;
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    // Three layers physically model a wooden door slamming shut:
    //   1. Click   — HP-filtered noise transient = wood-on-wood impact.
    //   2. Body    — bandpassed noise around 600Hz = panel/frame ring.
    //   3. Thunk   — MembraneSynth at A2 = struck-panel body, the
    //                synth's pitch-decay envelope is exactly what a
    //                drumhead / wood panel does when struck.
    const click = new Tone.Noise('white');
    const clickHP = new Tone.Filter({ frequency: 3000, type: 'highpass', Q: 0.7 });
    const clickGain = new Tone.Gain(0);
    click.chain(clickHP, clickGain, Tone.Destination);
    clickGain.gain.setValueAtTime(0, now);
    clickGain.gain.linearRampToValueAtTime(0.55, now + 0.001);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    click.start(now);
    click.stop(now + 0.05);

    const body = new Tone.Noise('white');
    const bodyBP = new Tone.Filter({ frequency: 600, type: 'bandpass', Q: 3.5 });
    const bodyGain = new Tone.Gain(0);
    body.chain(bodyBP, bodyGain, Tone.Destination);
    bodyGain.gain.setValueAtTime(0, now);
    bodyGain.gain.linearRampToValueAtTime(0.55, now + 0.003);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    body.start(now);
    body.stop(now + 0.2);

    const drum = new Tone.MembraneSynth({
      pitchDecay: 0.045,
      octaves: 3.5,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.1 },
    }).toDestination();
    drum.volume.value = -2;
    drum.triggerAttackRelease('A2', 0.2, now);

    setTimeout(() => {
      click.dispose(); clickHP.dispose(); clickGain.dispose();
      body.dispose(); bodyBP.dispose(); bodyGain.dispose();
      drum.dispose();
    }, 600);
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
