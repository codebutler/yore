import { expect, test } from "bun:test";
import { audioHost, bindAudioHost, type AudioHost } from "./audio-host.ts";

test("audio binding rejects overlap and stale release cannot retire the same host's new receipt", () => {
  const host: AudioHost = {
    ensure() {},
    setGain() {},
    playPcm() {},
    createPlayer() {
      return { play() {}, close() {} };
    },
    whenOutput: () => () => {},
    state: null,
    time: 0,
    sampleRate: 48000,
  };
  const a = bindAudioHost(host);
  expect(audioHost()).toBe(host);
  expect(() => bindAudioHost(host)).toThrow("already bound");
  a();
  const b = bindAudioHost(host);
  try {
    a();
    expect(audioHost()).toBe(host);
  } finally {
    b();
  }
  expect(audioHost()).toBeNull();
});
