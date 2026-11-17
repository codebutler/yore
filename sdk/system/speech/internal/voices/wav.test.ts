import { test, expect } from "bun:test";
import { parseWav } from "./wav.ts";

// Build a minimal 16-bit PCM mono WAV around the given Int16 samples.
function makeWav(samples: readonly number[], sampleRate = 22050) {
  const bytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const dv = new DataView(buf);
  const put = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i));
  };
  put(0, "RIFF");
  dv.setUint32(4, 36 + bytes, true);
  put(8, "WAVE");
  put(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  put(36, "data");
  dv.setUint32(40, bytes, true);
  for (let i = 0; i < samples.length; i++) dv.setInt16(44 + i * 2, samples[i], true);
  return buf;
}

test("decodes 16-bit PCM to Float32 in [-1,1] with the right sample rate", () => {
  const { pcm, sampleRate } = parseWav(makeWav([0, 16384, -32768, 32767], 24000));
  expect(sampleRate).toBe(24000);
  expect(pcm.length).toBe(4);
  expect(pcm[0]).toBeCloseTo(0, 5);
  expect(pcm[1]).toBeCloseTo(0.5, 3);
  expect(pcm[2]).toBeCloseTo(-1, 5);
  expect(pcm[3]).toBeCloseTo(1, 3);
});

test("accepts a typed-array view, not just a bare ArrayBuffer", () => {
  const wav = makeWav([1000, -1000]);
  const view = new Uint8Array(wav);
  const { pcm } = parseWav(view);
  expect(pcm.length).toBe(2);
});

test("throws on non-WAV input", () => {
  expect(() => parseWav(new ArrayBuffer(8))).toThrow();
});
