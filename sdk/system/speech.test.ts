import { expect, test } from "bun:test";
import { createVoice, DEFAULT_VOICE, voiceGroups, voices } from "./speech.ts";

test("voice playback stays lazy until speech is requested", () => {
  const voice = createVoice();
  expect(voice.voice).toBe(DEFAULT_VOICE);
  expect(voice.rate).toBe(1);
  expect(voice.speaking).toBe(false);
  expect(voice.progress()).toBe(1);
  expect(voice.waveform()).toEqual([]);
  voice.dispose();
});

test("a voice's id and rate are kept to what exists", () => {
  const voice = createVoice();
  voice.voice = "no-such-voice";
  expect(voice.voice).toBe(voices()[0]!.id);
  voice.rate = 9;
  expect(voice.rate).toBe(2);
  voice.dispose();
});

test("the voice groups hold every voice once, with short names under their heading", () => {
  const grouped = voiceGroups().flatMap((g) => g.voices);
  expect(grouped.map((v) => v.id).sort()).toEqual(
    voices()
      .map((v) => v.id)
      .sort(),
  );
  const whisper = grouped.find((v) => v.id === "espeak-whisper")!;
  expect(whisper).toMatchObject({ group: "eSpeak", short: "whisper" });
});
