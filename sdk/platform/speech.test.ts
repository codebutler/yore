import { expect, test } from "bun:test";
import { bindSpeechAudio, createSpeechAudio, type SpeechAudio } from "./speech.ts";
test("speech has no implicit browser implementation without a host", () => {
  expect(() => createSpeechAudio()).toThrow("Speech audio host is not bound");
});
test("speech binding disposal cannot release a later binding of the same factory", () => {
  const audio = {} as SpeechAudio;
  const factory = () => audio;
  const old = bindSpeechAudio(factory);
  expect(createSpeechAudio()).toBe(audio);
  expect(() => bindSpeechAudio(factory)).toThrow("already bound");
  old();
  const current = bindSpeechAudio(factory);
  try {
    old();
    expect(createSpeechAudio()).toBe(audio);
  } finally {
    current();
  }
});
