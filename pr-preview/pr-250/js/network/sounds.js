// Modem sounds for the dial-up modal. Synthesized via Tone.js — no
// audio files. Best-effort: if Tone fails to load, sounds silently
// no-op (never block the connection state machine).
//
// dialTones     — DTMF dial of 867-5309 (~1.1s). Triggered by the
//                 network state machine when "Opening WebRTC stack…"
//                 appears.
// modemScreech  — multi-phase handshake (~1.7s): CED answer tone with
//                 phase-reversal dips, V.32-ish two-tone carrier swap,
//                 rising V.34-ish probe chirp, pink-noise carpet.
//                 Triggered when "Gathering local interfaces…" appears.
// connectChime  — short rising arpeggio when online
// hangupTone    — DTMF-ish low blip on disconnect

let TonePromise = null;
function getTone() {
  if (TonePromise) return TonePromise;
  // Vendored Tone.js (issue #72) — local bundle, no CDN.
  const candidates = [new URL("../../vendor/tone/tone.mjs", import.meta.url).href];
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
// modemScreech: CED answer tone (~0.5s) + carrier swap & chirp & noise
// carpet (~1.1s) = ~1.7s end-to-end.
export const HANDSHAKE_DURATION_MS = 1700;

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
    // 2100Hz sine get clipped.
    const t0 = Tone.now() + 0.05;
    const LEVEL = 0.125; // ~-18 dBFS
    const SWAP_FADE = 0.015; // crossfade carrier A→B to hide the discontinuity
    const END_FADE = 0.02;
    const nodes = [];

    // Phase A — CED-style answer tone. 2100Hz sine with periodic "phase
    // reversal" dips every ~110ms is the iconic wahh-wahh-wahh you hear
    // when the receiving modem picks up. We approximate the V.8/V.25
    // phase inversion by briefly dipping the gain at the reversal points;
    // perceptually equivalent to the real shutter click without the
    // out-of-band oscillator switching cost. ~0.5s.
    const CED_DUR = 0.5;
    const ced = new Tone.Oscillator({ frequency: 2100, type: "sine" });
    const cedGain = new Tone.Gain(0).toDestination();
    ced.connect(cedGain);
    cedGain.gain.setValueAtTime(0, t0);
    cedGain.gain.linearRampToValueAtTime(LEVEL * 0.7, t0 + 0.03);
    for (let i = 0.11; i < CED_DUR - 0.05; i += 0.11) {
      cedGain.gain.setValueAtTime(LEVEL * 0.7, t0 + i - 0.012);
      cedGain.gain.linearRampToValueAtTime(LEVEL * 0.1, t0 + i);
      cedGain.gain.linearRampToValueAtTime(LEVEL * 0.7, t0 + i + 0.012);
    }
    cedGain.gain.linearRampToValueAtTime(0, t0 + CED_DUR);
    ced.start(t0).stop(t0 + CED_DUR + 0.01);
    nodes.push(ced, cedGain);

    // Phase B — Two-tone alternating carrier (1080Hz → 1750Hz). Each
    // oscillator gets its own gain so we can ramp the edges (attack on A,
    // A→B crossfade, decay on B) without click artifacts from abrupt
    // start/stop on the sines.
    const tCarrier = t0 + 0.6; // 0.1s gap after the CED
    const synthA = new Tone.Oscillator({ frequency: 1080, type: "sine" });
    const synthB = new Tone.Oscillator({ frequency: 1750, type: "sine" });
    const gainA = new Tone.Gain(0).toDestination();
    const gainB = new Tone.Gain(0).toDestination();
    synthA.connect(gainA);
    synthB.connect(gainB);
    gainA.gain.setValueAtTime(0, tCarrier);
    gainA.gain.linearRampToValueAtTime(LEVEL, tCarrier + END_FADE);
    gainA.gain.setValueAtTime(LEVEL, tCarrier + 0.4 - SWAP_FADE);
    gainA.gain.linearRampToValueAtTime(0, tCarrier + 0.4 + SWAP_FADE);
    gainB.gain.setValueAtTime(0, tCarrier + 0.4 - SWAP_FADE);
    gainB.gain.linearRampToValueAtTime(LEVEL, tCarrier + 0.4 + SWAP_FADE);
    gainB.gain.setValueAtTime(LEVEL, tCarrier + 0.9 - END_FADE);
    gainB.gain.linearRampToValueAtTime(0, tCarrier + 0.9);
    synthA.start(tCarrier).stop(tCarrier + 0.4 + SWAP_FADE + 0.01);
    synthB.start(tCarrier + 0.4 - SWAP_FADE).stop(tCarrier + 0.9 + 0.01);
    nodes.push(synthA, synthB, gainA, gainB);

    // Phase C — Probe chirp. Rising frequency sweep layered during the
    // second half of the carrier, approximating the V.34 line-probing
    // tones. Bandpassed sawtooth gives the buzzy texture without a hard
    // edge that would clash with the carrier sines.
    const tChirp = tCarrier + 0.35;
    const chirpDur = 0.55;
    const chirp = new Tone.Oscillator({ frequency: 450, type: "sawtooth" });
    const chirpFilter = new Tone.Filter({ frequency: 2500, type: "bandpass", Q: 2 });
    const chirpGain = new Tone.Gain(0);
    chirp.chain(chirpFilter, chirpGain, Tone.Destination);
    chirp.frequency.setValueAtTime(450, tChirp);
    chirp.frequency.exponentialRampToValueAtTime(2400, tChirp + chirpDur);
    chirpGain.gain.setValueAtTime(0, tChirp);
    chirpGain.gain.linearRampToValueAtTime(0.06, tChirp + 0.05);
    chirpGain.gain.setValueAtTime(0.06, tChirp + chirpDur - 0.08);
    chirpGain.gain.linearRampToValueAtTime(0, tChirp + chirpDur);
    chirp.start(tChirp).stop(tChirp + chirpDur + 0.01);
    nodes.push(chirp, chirpFilter, chirpGain);

    // Pink-noise carpet — the iconic shhhhh that fills the gaps. Starts
    // with the carrier (post-CED) and decays through the end of the chirp.
    const noiseStart = t0 + 0.55;
    const noiseEnd = t0 + 1.65;
    const noise = new Tone.Noise("pink");
    const noiseFilter = new Tone.Filter({ frequency: 1500, type: "bandpass", Q: 1.5 });
    const noiseGain = new Tone.Gain(0);
    noise.chain(noiseFilter, noiseGain, Tone.Destination);
    noiseGain.gain.setValueAtTime(0, noiseStart);
    noiseGain.gain.linearRampToValueAtTime(0.16, noiseStart + 0.1);
    noiseGain.gain.setValueAtTime(0.16, noiseEnd - 0.4);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, noiseEnd);
    noise.start(noiseStart).stop(noiseEnd);
    nodes.push(noise, noiseFilter, noiseGain);

    setTimeout(() => {
      for (const n of nodes) {
        try {
          n.dispose();
        } catch {}
      }
    }, 2200);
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
