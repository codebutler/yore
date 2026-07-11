import { expect, test } from "bun:test";
import { formatSize, spinnerFrame, splitStageDirections, statusLabelText } from "./butler-model.ts";

test("formatSize switches to GB past 1024 MB", () => {
  expect(formatSize(0)).toBe("");
  expect(formatSize(undefined)).toBe("");
  expect(formatSize(400)).toBe("~400 MB");
  expect(formatSize(2200)).toBe("~2.1 GB");
});

test("spinnerFrame cycles through 10 braille frames", () => {
  expect(spinnerFrame(0)).toBe("⠋");
  expect(spinnerFrame(10)).toBe("⠋");
  expect(spinnerFrame(1)).toBe("⠙");
});

test("statusLabelText mirrors the classic ladder", () => {
  const base = {
    loading: false,
    loadProgress: null,
    generating: false,
    synth: false,
    speaking: false,
    ready: false,
    thinkingTick: 0,
  };
  expect(statusLabelText({ ...base, loading: true, loadProgress: 45 })).toBe("Loading 45%");
  expect(statusLabelText({ ...base, loading: true })).toBe("Loading");
  expect(statusLabelText({ ...base, generating: true })).toBe("⠋ Thinking");
  expect(statusLabelText({ ...base, synth: true })).toBe("Synthesizing");
  expect(statusLabelText({ ...base, speaking: true })).toBe("Speaking");
  expect(statusLabelText({ ...base, ready: true })).toBe("Ready");
  expect(statusLabelText(base)).toBe("Asleep");
});

test("splitStageDirections wraps paired *…* runs and keeps ranges in the original", () => {
  const segs = splitStageDirections("Hi *waves* there");
  expect(segs).toEqual([
    { text: "Hi ", em: false, start: 0, end: 3 },
    { text: "waves", em: true, start: 4, end: 9 },
    { text: " there", em: false, start: 10, end: 16 },
  ]);
});

test("splitStageDirections leaves orphan asterisks as literal text", () => {
  const segs = splitStageDirections("a * b");
  expect(segs).toEqual([{ text: "a * b", em: false, start: 0, end: 5 }]);
});

test("splitStageDirections handles a leading direction", () => {
  const segs = splitStageDirections("*poke*");
  expect(segs).toEqual([{ text: "poke", em: true, start: 1, end: 5 }]);
});
