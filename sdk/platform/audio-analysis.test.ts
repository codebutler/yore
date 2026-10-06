import { expect, test } from "bun:test";
import { createAudioSpectrum } from "./audio-analysis.ts";

test("Blackman spectrum matches the browser OfflineAudioContext control, smooths and resets", () => {
  const spectrum = createAudioSpectrum();
  const samples = Float32Array.from(
    { length: 8192 },
    (_, i) => 0.01 * Math.sin((2 * Math.PI * 3000 * i) / 48000),
  );
  // Chromium OfflineAudioContext, 48 kHz, fftSize 128, smoothing .75,
  // default -100/-30 dB range: exact bytes captured through agent-browser.
  const expected = new Uint8Array(64);
  expected.set([50, 108, 125, 108, 50], 6);
  expect(spectrum.read(samples)).toEqual(expected);
  expect(spectrum.read(samples)[8]).toBeGreaterThan(expected[8]);
  spectrum.reset();
  expect(spectrum.read(new Float32Array(128))).toEqual(new Uint8Array(64));
  expect(() => spectrum.read(new Float32Array(127))).toThrow(RangeError);
});
