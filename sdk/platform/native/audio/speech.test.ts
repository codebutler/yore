import { expect, test } from "bun:test";
import { createAudioOutput, type AudioDriver } from "./output.ts";
import { createNativeSpeechAudio } from "./speech.ts";

test("speech queue is bounded, cannot complete while stalled, and preserves pump errors", async () => {
  let queued = 0,
    closed = 0,
    writes = 0;
  let failure: unknown = null;
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open: () => 1,
    format() {},
    gain() {},
    readGain: () => 0,
    put(_id, data) {
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/only-throw-error
      if (failure) throw failure;
      queued += data.byteLength;
      writes++;
    },
    queued: () => queued,
    flush() {},
    close() {
      closed++;
      queued = 0;
    },
    dispose() {},
  };
  const host = createAudioOutput(driver),
    audio = createNativeSpeechAudio(host);
  let ended = 0,
    error: unknown;
  await audio.resume();
  const pcm = new Float32Array(48000 * 10);
  audio.play(
    pcm,
    48000,
    1,
    undefined,
    () => {},
    () => ended++,
    (e) => {
      error = e;
    },
  );
  for (let i = 0; i < 1000; i++) host.pump();
  expect(writes).toBeLessThan(5);
  expect(queued).toBeLessThan(48000 * 4 * 0.2);
  expect(ended).toBe(0);
  const original = new Error("device lost");
  failure = original;
  queued = 0;
  host.pump();
  expect(error).toBe(original);
  expect(ended).toBe(0);
  expect(closed).toBe(1);
  expect(host.resources).toBe(0);
  audio.dispose();
  host.dispose();
});
