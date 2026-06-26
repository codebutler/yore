// Spectral sanity checks for the modem DSP (issue #104). These assert the
// synthesized signal actually has the structure the recipe claims — the
// FSK warble has two tones, the picket-fence comb has evenly-spaced peaks,
// ANSam centers on 2100 Hz — rather than just "it produced samples".

import { expect, test } from "bun:test";
import {
  renderDial,
  renderHandshake,
  renderConnect,
  renderHangup,
  DIAL_SECONDS,
  HANDSHAKE_SECONDS,
} from "./modem-dsp.js";

const SR = 44100;

// Naive single-bin Goertzel: energy of `buf[start..end)` at `freq`.
function goertzel(buf, sr, freq, start, end) {
  const w = (2 * Math.PI * freq) / sr;
  const cw = Math.cos(w);
  const coeff = 2 * cw;
  let s0 = 0,
    s1 = 0,
    s2 = 0;
  for (let i = start; i < end; i++) {
    s0 = buf[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const n = end - start;
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / (n / 2);
}

function peak(buf) {
  let m = 0;
  for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]));
  return m;
}

function checkRender(buf, secs) {
  expect(buf.length).toBeGreaterThan(Math.floor(secs * SR * 0.95));
  expect(buf.length).toBeLessThan(Math.ceil(secs * SR * 1.05) + 2);
  for (let i = 0; i < buf.length; i++) expect(Number.isFinite(buf[i])).toBe(true);
  expect(peak(buf)).toBeLessThanOrEqual(1.0001);
  expect(peak(buf)).toBeGreaterThan(0.3); // not silence
}

test("renders are finite, length matches duration, and within [-1,1]", () => {
  checkRender(renderDial(SR), DIAL_SECONDS);
  checkRender(renderHandshake(SR), HANDSHAKE_SECONDS);
});

test("dial: DTMF row tones for digit '8' (852 + 1336 Hz) dominate off-pair", () => {
  const buf = renderDial(SR);
  // First digit '8' lives in [0, 0.1s].
  const a = 0;
  const b = Math.floor(0.1 * SR);
  const e852 = goertzel(buf, SR, 852, a, b);
  const e1336 = goertzel(buf, SR, 1336, a, b);
  const eOff = goertzel(buf, SR, 1500, a, b); // not a DTMF freq
  expect(e852).toBeGreaterThan(eOff * 3);
  expect(e1336).toBeGreaterThan(eOff * 3);
});

test("handshake ANSam segment centers on 2100 Hz", () => {
  const buf = renderHandshake(SR);
  // Measure WITHIN one phase-reversal interval (first flip is at 0.45s) —
  // a window straddling a reversal cancels the 2100 bin.
  const a = Math.floor(0.1 * SR);
  const b = Math.floor(0.4 * SR);
  const e2100 = goertzel(buf, SR, 2100, a, b);
  const e1000 = goertzel(buf, SR, 1000, a, b);
  const e3000 = goertzel(buf, SR, 3000, a, b);
  expect(e2100).toBeGreaterThan(e1000 * 2);
  expect(e2100).toBeGreaterThan(e3000 * 2);
});

test("handshake FSK segment has energy at BOTH mark (1200) and space (2200)", () => {
  const buf = renderHandshake(SR);
  const a = Math.floor(1.0 * SR);
  const b = Math.floor(1.6 * SR);
  const eMark = goertzel(buf, SR, 1200, a, b);
  const eSpace = goertzel(buf, SR, 2200, a, b);
  // Compare against bins OUTSIDE the mark↔space band but still in the
  // telephone passband. (Wideband FSK spreads energy, and the 1.8 kHz
  // resonance bump lifts the middle — so the in-band midpoint is NOT a
  // valid "should be lower" reference; out-of-band bins are.)
  const eLow = goertzel(buf, SR, 750, a, b);
  const eHigh = goertzel(buf, SR, 3200, a, b);
  expect(eMark).toBeGreaterThan(eLow);
  expect(eMark).toBeGreaterThan(eHigh);
  expect(eSpace).toBeGreaterThan(eLow);
  expect(eSpace).toBeGreaterThan(eHigh);
});

test("handshake picket-fence has comb peaks at 150 Hz spacing", () => {
  const buf = renderHandshake(SR);
  const a = Math.floor(1.72 * SR);
  const b = Math.floor(2.04 * SR);
  // Energy on the comb teeth (multiples of 150) should exceed the gaps
  // (odd half-multiples, e.g. 150*k + 75).
  const onTooth = goertzel(buf, SR, 150 * 8, a, b); // 1200 Hz, a tooth
  const inGap = goertzel(buf, SR, 150 * 8 + 75, a, b); // 1275 Hz, a gap
  expect(onTooth).toBeGreaterThan(inGap * 2);
});

test("connect + hangup render non-silent, in-range buffers", () => {
  for (const fn of [renderConnect, renderHangup]) {
    const buf = fn(SR);
    expect(peak(buf)).toBeGreaterThan(0.2);
    expect(peak(buf)).toBeLessThanOrEqual(1.0001);
  }
});

test("renders are deterministic (seeded RNG)", () => {
  const a = renderHandshake(SR);
  const b = renderHandshake(SR);
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i += 257) expect(a[i]).toBe(b[i]);
});
