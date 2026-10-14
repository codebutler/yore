import { expect, test } from "bun:test";
import {
  CLICK_SEQUENCE_MS,
  CLICK_SEQUENCE_SLOP_PX,
  EditorClicks,
  continuesClickSequence,
} from "./click-sequence.ts";

test("a press continues the sequence only soon enough and close enough", () => {
  const prior = { x: 10, y: 10, time: 1000 };
  expect(continuesClickSequence(null, prior)).toBe(false);
  expect(continuesClickSequence(prior, { x: 10, y: 10, time: 1000 + CLICK_SEQUENCE_MS })).toBe(
    true,
  );
  expect(continuesClickSequence(prior, { x: 10, y: 10, time: 1000 + CLICK_SEQUENCE_MS + 1 })).toBe(
    false,
  );
  expect(continuesClickSequence(prior, { x: 10 + CLICK_SEQUENCE_SLOP_PX, y: 10, time: 1100 })).toBe(
    true,
  );
  expect(continuesClickSequence(prior, { x: 15, y: 10, time: 1100 })).toBe(false);
  // A clock that went backwards never continues one.
  expect(continuesClickSequence(prior, { x: 10, y: 10, time: 999 })).toBe(false);
});

test("editing clicks count character, word, line and round again", () => {
  const clicks = new EditorClicks();
  expect([0, 100, 200, 300].map((t) => clicks.press(5, 5, t))).toEqual([1, 2, 3, 1]);
  expect(clicks.press(5, 5, 2000)).toBe(1);
  clicks.reset();
  expect(clicks.press(5, 5, 2100)).toBe(1);
});
