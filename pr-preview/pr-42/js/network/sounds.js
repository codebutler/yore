// Modem sounds for the dial-up modal. Synthesized via Tone.js — no
// audio files. Best-effort: if Tone fails to load, sounds silently
// no-op (never block the connection state machine).
//
// dialTones     — DTMF dial of 867-5309 (~1.1s). Triggered by the
//                 network state machine when "Opening WebRTC stack…"
//                 appears.
// modemScreech  — V.32-ish two-tone carrier + pink-noise burst (~1.1s).
//                 Triggered when "Gathering local interfaces…" appears.
// connectChime  — short rising arpeggio when online
// hangupTone    — DTMF-ish low blip on disconnect

let TonePromise = null;
function getTone() {
  if (TonePromise) return TonePromise;
  const candidates = [
    "https://esm.run/tone",
    "https://esm.sh/tone",
    "https://cdn.jsdelivr.net/npm/tone/+esm",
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
    console.warn("[network-sounds] Tone.js failed to load — modem sounds disabled.", lastErr);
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
      console.warn("[network-sounds] Tone.start() failed — modem sounds disabled.", e);
      return null;
    }
  }
  return Tone;
}

// DTMF (touch-tone) frequency pairs — Bell System standard. Each digit
// is the sum of one low-row and one high-row pure sine.
const DTMF_TONES = {
  0: [941, 1336],
  3: [697, 1477],
  5: [770, 1336],
  6: [770, 1477],
  7: [852, 1209],
  8: [852, 1336],
  9: [852, 1477],
};

// Audio segment durations exported so the network state machine can
// pace its dialog against them. The state machine fires dialTones()
// and modemScreech() separately on phase transitions and uses these
// constants to floor the corresponding phases.
// 7 digits × 160ms (100ms tone + 60ms gap) = 1120ms.
export const DIAL_DURATION_MS = 1120;
export const DIAL_BEAT_MS = 450;
export const HANDSHAKE_DURATION_MS = 1100;

export async function dialTones() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const nodes = [];

    // Dial 867-5309. 100ms tone + 60ms gap per digit — snappy but
    // clearly resolvable as individual tones.
    const DIGIT = 0.1;
    const GAP = 0.06;
    const sequence = "8675309";
    let t = now;
    for (const d of sequence) {
      const [low, high] = DTMF_TONES[d];
      const lowOsc = new Tone.Oscillator({ frequency: low, type: "sine" });
      const highOsc = new Tone.Oscillator({ frequency: high, type: "sine" });
      const gain = new Tone.Gain(0).toDestination();
      lowOsc.connect(gain);
      highOsc.connect(gain);
      // 5ms ramps on each edge prevent click artifacts when starting
      // and stopping pure sines mid-cycle.
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.005);
      gain.gain.setValueAtTime(0.18, t + DIGIT - 0.005);
      gain.gain.linearRampToValueAtTime(0, t + DIGIT);
      lowOsc.start(t).stop(t + DIGIT + 0.02);
      highOsc.start(t).stop(t + DIGIT + 0.02);
      nodes.push(lowOsc, highOsc, gain);
      t += DIGIT + GAP;
    }

    const totalSec = t - now + 0.1;
    setTimeout(
      () => {
        for (const n of nodes) n.dispose();
      },
      totalSec * 1000 + 200,
    );
  } catch (e) {
    console.warn("[network-sounds] dialTones failed", e);
  }
}

export async function modemScreech() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    // Schedule slightly in the future so the audio engine has time to
    // queue the start cleanly. Without this, Tone.now() can land just
    // behind the next audio-block boundary and the first cycles of the
    // 1080Hz sine get clipped.
    const t0 = Tone.now() + 0.05;
    const LEVEL = 0.125; // ~-18 dBFS
    const SWAP_FADE = 0.015; // crossfade carrier A→B to hide the discontinuity
    const END_FADE = 0.02;

    // Two-tone alternating carrier. Each oscillator gets its own gain
    // so we can ramp the edges (attack on A, A→B crossfade, decay on B)
    // without click artifacts from abrupt start/stop on the sines.
    const synthA = new Tone.Oscillator({ frequency: 1080, type: "sine" });
    const synthB = new Tone.Oscillator({ frequency: 1750, type: "sine" });
    const gainA = new Tone.Gain(0).toDestination();
    const gainB = new Tone.Gain(0).toDestination();
    synthA.connect(gainA);
    synthB.connect(gainB);

    // A: attack at t0, sustain, fade out into the swap.
    gainA.gain.setValueAtTime(0, t0);
    gainA.gain.linearRampToValueAtTime(LEVEL, t0 + END_FADE);
    gainA.gain.setValueAtTime(LEVEL, t0 + 0.4 - SWAP_FADE);
    gainA.gain.linearRampToValueAtTime(0, t0 + 0.4 + SWAP_FADE);
    // B: fade in at the swap, sustain, fade out at the end.
    gainB.gain.setValueAtTime(0, t0 + 0.4 - SWAP_FADE);
    gainB.gain.linearRampToValueAtTime(LEVEL, t0 + 0.4 + SWAP_FADE);
    gainB.gain.setValueAtTime(LEVEL, t0 + 0.9 - END_FADE);
    gainB.gain.linearRampToValueAtTime(0, t0 + 0.9);
    synthA.start(t0).stop(t0 + 0.4 + SWAP_FADE + 0.01);
    synthB.start(t0 + 0.4 - SWAP_FADE).stop(t0 + 0.9 + 0.01);

    // Static burst on top — the iconic shhhhh.
    const noise = new Tone.Noise("pink");
    const noiseFilter = new Tone.Filter({ frequency: 1500, type: "bandpass", Q: 1.5 });
    const noiseGain = new Tone.Gain(0);
    noise.chain(noiseFilter, noiseGain, Tone.Destination);
    noiseGain.gain.setValueAtTime(0, t0);
    noiseGain.gain.linearRampToValueAtTime(0.18, t0 + 0.05);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t0 + 1.1);
    noise.start(t0).stop(t0 + 1.1);

    setTimeout(() => {
      synthA.dispose();
      synthB.dispose();
      gainA.dispose();
      gainB.dispose();
      noise.dispose();
      noiseFilter.dispose();
      noiseGain.dispose();
    }, 1500);
  } catch (e) {
    console.warn("[network-sounds] modemScreech failed", e);
  }
}

export async function connectChime() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "triangle" },
      envelope: { attack: 0.01, decay: 0.18, sustain: 0, release: 0.35 },
    }).toDestination();
    synth.volume.value = -8;
    synth.triggerAttackRelease("E5", 0.18, now);
    synth.triggerAttackRelease("A5", 0.22, now + 0.1);
    synth.triggerAttackRelease("E6", 0.28, now + 0.22);
    setTimeout(() => synth.dispose(), 900);
  } catch (e) {
    console.warn("[network-sounds] connectChime failed", e);
  }
}

export async function hangupTone() {
  const Tone = await ensureStarted();
  if (!Tone) return;
  try {
    const now = Tone.now();
    const synth = new Tone.Synth({
      oscillator: { type: "square" },
      envelope: { attack: 0.005, decay: 0.1, sustain: 0, release: 0.05 },
    }).toDestination();
    synth.volume.value = -16;
    synth.triggerAttackRelease("A3", 0.12, now);
    synth.triggerAttackRelease("E3", 0.15, now + 0.13);
    setTimeout(() => synth.dispose(), 500);
  } catch (e) {
    console.warn("[network-sounds] hangupTone failed", e);
  }
}
