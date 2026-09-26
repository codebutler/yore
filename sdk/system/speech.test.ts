import { expect, test } from "bun:test";
import { createVoice, DEFAULT_ENGINE } from "./speech.ts";

test("voice playback stays lazy until speech is requested", () => {
  const voice = createVoice();
  expect(voice.currentEngineId()).toBe(DEFAULT_ENGINE);
  expect(voice.isSpeaking()).toBe(false);
  expect(voice.progress()).toBe(1);
  expect(voice.getWaveform()).toBeNull();
  voice.dispose();
});
