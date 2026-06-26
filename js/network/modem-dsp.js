// Pure, browser-free DSP for the dial-up modem sounds (issue #104).
//
// Renders each phase of the handshake sample-by-sample into a mono
// Float32Array — the same "render the recipe offline" approach the issue
// used to validate against the canonical windytan spectrogram. Because
// it's pure (no AudioContext, no DOM) it is unit-testable under `bun test`
// (see modem-dsp.test.js): the FSK warble really has two tones, the
// picket-fence comb really has its evenly-spaced peaks, etc.
//
// The player (sounds.js) just wraps these buffers in an AudioBufferSource
// and routes them through the desktop master gain.
//
// Signal chain per render: synth phases mixed → cheap-speaker resonance
// bump → phone-line band-pass (300–3400 Hz) → soft-clip saturation →
// normalize. Frequencies/timings follow the issue's annotated recipe.

// ── deterministic RNG ──────────────────────────────────────────────────
// mulberry32 — small, fast, seedable so renders are bit-identical run to
// run (the tests depend on this; the random FSK bits / QAM symbols are
// the same every time).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TWO_PI = Math.PI * 2;

// Raised-cosine gain at time `t` for a segment [start, end] with `fade`
// second cosine ramps on each edge — avoids the click you get from
// starting/stopping a sine mid-cycle.
function envAt(t, start, end, fade) {
  if (t < start || t > end) return 0;
  const into = t - start;
  const left = end - t;
  let g = 1;
  if (into < fade) g = 0.5 - 0.5 * Math.cos((Math.PI * into) / fade);
  if (left < fade) g *= 0.5 - 0.5 * Math.cos((Math.PI * left) / fade);
  return g;
}

// ── RBJ biquad (cookbook) ──────────────────────────────────────────────
// Returns {b0,b1,b2,a1,a2} normalized by a0. Applied with applyBiquad.
function biquad(type, sr, freq, Q, gainDb = 0) {
  const w0 = (TWO_PI * freq) / sr;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * Q);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === "lowpass") {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "highpass") {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "peaking") {
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  } else {
    throw new Error("unknown biquad type: " + type);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

// In-place direct-form-I biquad over the whole buffer.
function applyBiquad(buf, c) {
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x0 = buf[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    buf[i] = y0;
  }
}

// Phone-line band-pass + cheap-speaker character + soft-clip, then
// normalize to `peak`. This is the global "down the copper" coloring that
// ties every phase together.
function shapeLine(buf, sr, peak = 0.7) {
  // Resonant bump ~1.8 kHz = the boxy little-speaker honk.
  applyBiquad(buf, biquad("peaking", sr, 1800, 1.0, 5));
  // Band-pass 300–3400 Hz (telephone passband): HP then LP, 12 dB/oct.
  applyBiquad(buf, biquad("highpass", sr, 300, 0.707));
  applyBiquad(buf, biquad("lowpass", sr, 3400, 0.707));
  // Soft-clip saturation (tanh) — overdriven-speaker grit without a hard
  // digital edge.
  const k = 1.8;
  const norm = Math.tanh(k);
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(k * buf[i]) / norm;
  // Normalize to target peak.
  let max = 0;
  for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i]));
  if (max > 0) {
    const g = peak / max;
    for (let i = 0; i < buf.length; i++) buf[i] *= g;
  }
  return buf;
}

// ── phase generators (mix into `out`) ──────────────────────────────────

// ANSam answer tone: 2100 Hz, 15 Hz amplitude modulation, and a true
// 180° phase reversal every `period` seconds (the sign flip is the
// physical phase inversion — it makes the characteristic notch/click you
// hear as the "deee… deee" of the answering modem picking up).
function ansam(out, sr, start, end, amp = 0.5) {
  const period = 0.45;
  for (let i = Math.floor(start * sr); i < Math.floor(end * sr) && i < out.length; i++) {
    const t = i / sr;
    const e = envAt(t, start, end, 0.03);
    if (!e) continue;
    const rev = Math.floor((t - start) / period) % 2 === 0 ? 1 : -1;
    const am = 1 + 0.15 * Math.sin(TWO_PI * 15 * t);
    out[i] += amp * e * rev * am * Math.sin(TWO_PI * 2100 * t);
  }
}

// V.8 handshake: continuous-phase FSK of random bits at 300 baud. One
// integrated phase accumulator toggled between mark/space keeps the phase
// continuous across bit boundaries — that smooth warble (no clicks) is
// exactly the iconic gurgle. Wide split (mark/space) for recognizability.
function fsk(out, sr, start, end, amp = 0.34, seed = 1337) {
  const rand = mulberry32(seed);
  const baud = 300;
  const samplesPerBit = sr / baud;
  const mark = 1200;
  const space = 2200;
  let phase = 0;
  let bitEnd = 0;
  let freq = mark;
  for (let i = Math.floor(start * sr); i < Math.floor(end * sr) && i < out.length; i++) {
    const t = i / sr;
    if (i >= bitEnd) {
      freq = rand() < 0.5 ? mark : space;
      bitEnd = i + samplesPerBit;
    }
    phase += (TWO_PI * freq) / sr;
    const e = envAt(t, start, end, 0.02);
    out[i] += amp * e * Math.sin(phase);
  }
}

// V.34 line probing: ~21-tone "picket-fence" comb at 150 Hz spacing
// (150·k for k = 2…22, i.e. 300–3300 Hz). A static harsh chord, not a
// sweep — this is the metallic "channnng" before the data carrier.
function picketFence(out, sr, start, end, amp = 0.5) {
  const spacing = 150;
  const kMin = 2;
  const kMax = 22;
  const n = kMax - kMin + 1;
  for (let i = Math.floor(start * sr); i < Math.floor(end * sr) && i < out.length; i++) {
    const t = i / sr;
    const e = envAt(t, start, end, 0.04);
    if (!e) continue;
    let s = 0;
    for (let k = kMin; k <= kMax; k++) s += Math.sin(TWO_PI * spacing * k * t);
    out[i] += (amp / n) * e * s;
  }
}

// Scrambled data carrier: real QAM. Random I/Q symbols at 2400 baud
// modulate quadrature carriers at 1800 Hz (4-QAM training → 16-QAM data
// midway). The band-pass downstream softens the rectangular symbols into
// the tonal "shhhhh" hiss centered on the carrier.
function qamCarrier(out, sr, start, end, amp = 0.32, seed = 7919) {
  const rand = mulberry32(seed);
  const fc = 1800;
  const baud = 2400;
  const samplesPerSym = sr / baud;
  const startI = Math.floor(start * sr);
  const endI = Math.floor(end * sr);
  let symEnd = 0;
  let I = 0,
    Qd = 0;
  // 4-QAM (±1) for the first third, then 16-QAM (±1, ±3) — the carrier
  // "thickens" partway through, like training giving way to data.
  for (let i = startI; i < endI && i < out.length; i++) {
    const t = i / sr;
    if (i >= symEnd) {
      const frac = (i - startI) / (endI - startI);
      const levels = frac < 0.33 ? [-1, 1] : [-3, -1, 1, 3];
      I = levels[(rand() * levels.length) | 0];
      Qd = levels[(rand() * levels.length) | 0];
      symEnd = i + samplesPerSym;
    }
    const e = envAt(t, start, end, 0.05);
    const sig = I * Math.cos(TWO_PI * fc * t) + Qd * Math.sin(TWO_PI * fc * t);
    out[i] += amp * e * 0.33 * sig; // 0.33 ≈ 1/peak(3+3) keeps headroom
  }
}

// Faint line hiss: low-level white noise, shaped by the global band-pass.
function hiss(out, sr, start, end, amp = 0.05, seed = 4242) {
  const rand = mulberry32(seed);
  for (let i = Math.floor(start * sr); i < Math.floor(end * sr) && i < out.length; i++) {
    const t = i / sr;
    const e = envAt(t, start, end, 0.1);
    out[i] += amp * e * (rand() * 2 - 1);
  }
}

// ── public renders ─────────────────────────────────────────────────────

export const DIAL_SECONDS = 1.12; // 7 digits × 160 ms
export const HANDSHAKE_SECONDS = 2.85;

// DTMF (touch-tone) frequency pairs — Bell System standard. Each digit is
// one low-row + one high-row pure sine.
const DTMF_TONES = {
  0: [941, 1336],
  1: [697, 1209],
  2: [697, 1336],
  3: [697, 1477],
  4: [770, 1209],
  5: [770, 1336],
  6: [770, 1477],
  7: [852, 1209],
  8: [852, 1336],
  9: [852, 1477],
};

// Dial: DTMF of 867-5309 (Jenny). 100 ms tone + 60 ms gap per digit.
export function renderDial(sr, sequence = "8675309") {
  const digit = 0.1;
  const gap = 0.06;
  const total = sequence.length * (digit + gap);
  const out = new Float32Array(Math.ceil(total * sr));
  let t0 = 0;
  for (const d of sequence) {
    const [low, high] = DTMF_TONES[d];
    const start = t0;
    const end = t0 + digit;
    for (let i = Math.floor(start * sr); i < Math.floor(end * sr); i++) {
      const t = i / sr;
      const e = envAt(t, start, end, 0.005);
      out[i] += 0.4 * e * (Math.sin(TWO_PI * low * t) + Math.sin(TWO_PI * high * t));
    }
    t0 += digit + gap;
  }
  shapeLine(out, sr, 0.6);
  return out;
}

// The full handshake screech, in sequence:
//   ANSam answer tone → V.8 FSK warble → V.34 picket-fence probe →
//   QAM data carrier, with a hiss bed under the back half.
export function renderHandshake(sr) {
  const out = new Float32Array(Math.ceil(HANDSHAKE_SECONDS * sr));
  ansam(out, sr, 0.0, 0.85);
  fsk(out, sr, 0.92, 1.7);
  picketFence(out, sr, 1.68, 2.08);
  qamCarrier(out, sr, 1.95, 2.82);
  hiss(out, sr, 0.92, 2.82, 0.05);
  shapeLine(out, sr, 0.72);
  return out;
}

// Rising arpeggio (E5 → A5 → E6) when the link comes up.
export function renderConnect(sr) {
  const notes = [
    [659.25, 0.0, 0.2],
    [880.0, 0.1, 0.24],
    [1318.51, 0.22, 0.3],
  ];
  const total = 0.6;
  const out = new Float32Array(Math.ceil(total * sr));
  for (const [f, start, len] of notes) {
    const end = start + len;
    for (let i = Math.floor(start * sr); i < Math.floor(end * sr); i++) {
      const t = i / sr;
      // Triangle via summed odd harmonics (1, -1/9, 1/25) — soft chime.
      const ph = TWO_PI * f * t;
      const tri = Math.sin(ph) - Math.sin(3 * ph) / 9 + Math.sin(5 * ph) / 25;
      const e = envAt(t, start, end, 0.01) * Math.exp(-3 * (t - start));
      out[i] += 0.4 * e * tri;
    }
  }
  shapeLine(out, sr, 0.5);
  return out;
}

// Two-note low blip on disconnect (A3 → E3).
export function renderHangup(sr) {
  const notes = [
    [220.0, 0.0, 0.12],
    [164.81, 0.13, 0.15],
  ];
  const total = 0.32;
  const out = new Float32Array(Math.ceil(total * sr));
  for (const [f, start, len] of notes) {
    const end = start + len;
    for (let i = Math.floor(start * sr); i < Math.floor(end * sr); i++) {
      const t = i / sr;
      // Square via summed odd harmonics — buzzy hang-up.
      const ph = TWO_PI * f * t;
      const sq = Math.sin(ph) + Math.sin(3 * ph) / 3 + Math.sin(5 * ph) / 5;
      const e = envAt(t, start, end, 0.005) * Math.exp(-6 * (t - start));
      out[i] += 0.3 * e * sq;
    }
  }
  shapeLine(out, sr, 0.4);
  return out;
}
