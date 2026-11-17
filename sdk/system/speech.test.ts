import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createVoice, DEFAULT_VOICE, voiceGroups, voices } from "./speech.ts";
import { bindSpeechAudio, type SpeechAudio } from "../platform/speech.ts";

function withSpeechHost(run: () => void): void {
  const audio: SpeechAudio = {
    state: () => null,
    currentTime: () => 0,
    waveform: () => null,
    resume: async () => {},
    play() {
      throw new Error("Unexpected speech playback");
    },
    unlock() {},
    dispose() {},
  };
  const release = bindSpeechAudio(() => audio);
  try {
    run();
  } finally {
    release();
  }
}

test("voice playback stays lazy until speech is requested", () => {
  withSpeechHost(() => {
    const voice = createVoice();
    expect(voice.voice).toBe(DEFAULT_VOICE);
    expect(voice.rate).toBe(1);
    expect(voice.speaking).toBe(false);
    expect(voice.progress()).toBe(1);
    expect(voice.waveform()).toEqual([]);
    voice.dispose();
  });
});

test("a voice's id and rate are kept to what exists", () => {
  withSpeechHost(() => {
    const voice = createVoice();
    voice.voice = "no-such-voice";
    expect(voice.voice).toBe(voices()[0].id);
    voice.rate = 9;
    expect(voice.rate).toBe(2);
    voice.dispose();
  });
});

test("the voice groups hold every voice once, with short names under their heading", () => {
  const grouped = voiceGroups().flatMap((g) => g.voices);
  expect(grouped.map((v) => v.id).sort()).toEqual(
    voices()
      .map((v) => v.id)
      .sort(),
  );
  const whisper = requireFixture(
    grouped.find((v) => v.id === "espeak-whisper"),
    'speech.test.ts:55: expected grouped.find((v) => v.id === "espeak-whisper")',
  );
  expect(whisper).toMatchObject({ group: "eSpeak", short: "whisper" });
});
