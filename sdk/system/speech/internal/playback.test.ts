import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createSpeechPlayback } from "./playback.ts";
import type { SpeechAudio } from "../../../platform/speech.ts";
import type { SpeechSamples } from "./synthesis.ts";

function fixture() {
  let complete: (() => void) | undefined;
  let render: ((value: SpeechSamples | null) => void) | undefined;
  let plays = 0,
    stops = 0,
    cancelled = 0,
    disposed = 0;
  const audio: SpeechAudio = {
    state: () => "running",
    currentTime: () => 0,
    waveform: () => null,
    resume: async () => {},
    unlock() {},
    dispose() {
      disposed++;
    },
    play(_pcm, _sampleRate, _rate, _lowpass, start, end) {
      plays++;
      complete = end;
      start(1);
      return {
        duration: 1,
        startedAt: 0,
        stop() {
          stops++;
        },
        disconnect() {},
      };
    },
  };
  const voice = createSpeechPlayback(audio, {
    render: () =>
      new Promise((resolve) => {
        render = resolve;
      }),
    cancel() {
      cancelled++;
    },
    dispose: async () => {},
  });
  return {
    voice,
    finish: () => {
      requireFixture(complete, "playback.test.ts:49: expected complete")();
    },
    completion: () => requireFixture(complete, "playback.test.ts:49: expected complete"),
    samples() {
      requireFixture(
        render,
        "playback.test.ts:52: expected render",
      )({ pcm: new Float32Array([0.2]), sampleRate: 8000, energy: new Float32Array(257) });
    },
    counts: () => ({ plays, stops, cancelled, disposed }),
  };
}
async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

test("stop settles synthesis immediately and suppresses its late result", async () => {
  const f = fixture();
  let ended = 0;
  const result = f.voice.speak("hello", "sam", 1, { onEnd: () => ended++ });
  f.voice.stop();
  expect(await result).toBe(false);
  f.samples();
  await settle();
  expect(f.counts().plays).toBe(0);
  expect(ended).toBe(1);
  await f.voice.dispose();
});
test("completion comes from playback, and stale completion cannot stop replacement", async () => {
  const f = fixture();
  const first = f.voice.speak("one", "sam", 1);
  f.samples();
  await settle();
  const stale = f.completion();
  f.voice.stop();
  expect(await first).toBe(false);
  const second = f.voice.speak("two", "sam", 1);
  f.samples();
  await settle();
  stale();
  expect(f.voice.isSpeaking()).toBe(true);
  f.finish();
  expect(await second).toBe(true);
  expect(f.voice.isSpeaking()).toBe(false);
  await f.voice.dispose();
});
test("onStart can dispose the voice without leaving a live source", async () => {
  const f = fixture();
  const result = f.voice.speak("hello", "sam", 1, {
    onStart: () => {
      void f.voice.dispose();
    },
  });
  f.samples();
  expect(await result).toBe(false);
  await f.voice.dispose();
  expect(f.counts().stops).toBe(1);
  {
    expect(f.voice.speak("late", "sam", 1)).rejects.toThrow("disposed");
    await Promise.resolve();
  }
});
test("callback failure keeps its identity and closes playback", async () => {
  const f = fixture(),
    error = new Error("caller failed");
  const result = f.voice.speak("hello", "sam", 1, {
    onStart: () => {
      throw error;
    },
  });
  const check = result.catch((error: unknown) => error);
  f.samples();
  expect(await check).toBe(error);
  expect(f.counts().stops).toBe(1);
  await f.voice.dispose();
});
