import { expect, test } from "bun:test";
import {
  DESKTOP_AUDIO_MAX_FRAMES,
  emitDesktopAudioPcm,
  float32ToPcm16,
  hasDesktopAudioTapSubscribers,
  pcm16BytesToFloat32,
  pcm16ToBytes,
  subscribeDesktopAudioTap,
  type DesktopAudioFrame,
} from "./desktop-audio-tap.ts";

test("float32ToPcm16 and pcm16BytesToFloat32 round-trip mono and stereo with clamping", () => {
  const left = new Float32Array([-1.5, -0.5, 0, 0.5, 1.5, Number.NaN]);
  const right = new Float32Array([1.0, 0.25, -0.25, -1.0, 0, Number.POSITIVE_INFINITY]);
  const frames = float32ToPcm16([left, right], 48000);
  expect(frames).toHaveLength(1);
  const frame = frames[0];
  expect(frame?.sampleRate).toBe(48000);
  expect(frame?.channels).toBe(2);
  expect(frame?.frames).toBe(6);
  if (!frame) throw new Error("expected frame");

  const bytes = pcm16ToBytes(frame.pcm16);
  expect(bytes.byteLength).toBe(6 * 2 * 2);
  const decoded = pcm16BytesToFloat32(bytes, 2, 6);
  expect(decoded).toHaveLength(2);
  expect(decoded?.[0]?.[0]).toBeCloseTo(-1, 3);
  expect(decoded?.[0]?.[1]).toBeCloseTo(-0.5, 3);
  expect(decoded?.[0]?.[2]).toBe(0);
  expect(decoded?.[0]?.[3]).toBeCloseTo(0.5, 3);
  expect(decoded?.[0]?.[4]).toBeCloseTo(1, 3);
  expect(decoded?.[0]?.[5]).toBe(0);
  expect(decoded?.[1]?.[0]).toBeCloseTo(1, 3);
  expect(decoded?.[1]?.[5]).toBe(0);

  // Mono roundtrip and invalid byte-length rejection.
  const mono = float32ToPcm16([new Float32Array([0.25, -0.75])], 16000);
  expect(mono).toHaveLength(1);
  const firstMono = mono[0];
  if (!firstMono) throw new Error("expected mono frame");
  const monoBytes = pcm16ToBytes(firstMono.pcm16);
  const monoDecoded = pcm16BytesToFloat32(monoBytes, 1, 2);
  expect(monoDecoded).toHaveLength(1);
  expect(monoDecoded?.[0]?.[0]).toBeCloseTo(0.25, 3);
  expect(monoDecoded?.[0]?.[1]).toBeCloseTo(-0.75, 3);
  expect(pcm16BytesToFloat32(monoBytes.subarray(0, 2), 1, 2)).toBeNull();
  expect(pcm16BytesToFloat32(monoBytes, 1, DESKTOP_AUDIO_MAX_FRAMES + 1)).toBeNull();
});

test("float32ToPcm16 splits oversized buffers and rejects out-of-range sample rates", () => {
  expect(float32ToPcm16([new Float32Array(16)], 4000)).toEqual([]);
  expect(float32ToPcm16([new Float32Array(16)], 96000)).toEqual([]);
  expect(float32ToPcm16([], 48000)).toEqual([]);

  const large = new Float32Array(DESKTOP_AUDIO_MAX_FRAMES * 2 + 123);
  const chunks = float32ToPcm16([large], 44100);
  expect(chunks.map((c) => c.frames)).toEqual([
    DESKTOP_AUDIO_MAX_FRAMES,
    DESKTOP_AUDIO_MAX_FRAMES,
    123,
  ]);
});

test("audio tap subscription tracks active listeners and isolates listener failures", () => {
  expect(hasDesktopAudioTapSubscribers()).toBe(false);
  const received: DesktopAudioFrame[] = [];
  const offBad = subscribeDesktopAudioTap(() => {
    throw new Error("boom");
  });
  const offGood = subscribeDesktopAudioTap((frame) => {
    received.push(frame);
  });
  expect(hasDesktopAudioTapSubscribers()).toBe(true);
  try {
    emitDesktopAudioPcm(48000, [new Float32Array([0.5, -0.5])]);
    expect(received).toHaveLength(1);
    expect(received[0]?.frames).toBe(2);
  } finally {
    offBad();
    offGood();
  }
  expect(hasDesktopAudioTapSubscribers()).toBe(false);
  emitDesktopAudioPcm(48000, [new Float32Array([0.5])]);
  expect(received).toHaveLength(1);
});
