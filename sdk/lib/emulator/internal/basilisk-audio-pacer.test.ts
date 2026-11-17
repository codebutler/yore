import { expect, test } from "bun:test";
import { createAudioPacer } from "./basilisk-audio-pacer.ts";

// Basilisk's AudioRefresh raises the next audio interrupt only while
// audioBufferSize() < 4 blocks (4 × 768 bytes at 22050 Hz s16 mono).
const BLOCK = 768;
const THRESHOLD = BLOCK * 4;

test("an empty pacer reports nothing buffered, so the first interrupt fires", () => {
  const p = createAudioPacer();
  p.open(22050, 16, 1);
  expect(p.buffered(1000)).toBe(0);
});

test("queued audio drains at the stream's real-time rate", () => {
  const p = createAudioPacer();
  p.open(22050, 16, 1); // 44.1 bytes per ms
  p.enqueue(4410, 0);
  expect(p.buffered(0)).toBe(4410);
  expect(p.buffered(50)).toBe(2205);
  expect(p.buffered(100)).toBe(0);
  expect(p.buffered(1000)).toBe(0);
});

test("a sound that keeps playing gets its interrupts back as the buffer drains", () => {
  // The old estimate only ever grew; once it reached four blocks the Sound
  // Manager never got another interrupt and a synchronous beep never ended.
  const p = createAudioPacer();
  p.open(22050, 16, 1);
  let t = 0;
  let fed = 0;
  for (; t < 2000; t += 16) {
    while (p.buffered(t) < THRESHOLD) {
      p.enqueue(BLOCK, t);
      fed += BLOCK;
    }
  }
  // Two seconds of 22050 Hz s16 mono is 88200 bytes; the guest was paced to
  // within a few blocks of real time instead of stalling.
  expect(fed).toBeGreaterThan(88200 - THRESHOLD);
  expect(fed).toBeLessThan(88200 + 2 * THRESHOLD);
});

test("a stream that ran dry restarts from now", () => {
  const p = createAudioPacer();
  p.open(22050, 16, 1);
  p.enqueue(441, 0);
  expect(p.buffered(5000)).toBe(0);
  p.enqueue(441, 5000);
  expect(p.buffered(5005)).toBe(221);
});

test("the format sets the rate", () => {
  const p = createAudioPacer();
  p.open(44100, 16, 2); // 176.4 bytes per ms
  p.enqueue(1764, 0);
  expect(p.buffered(5)).toBe(882);
});
