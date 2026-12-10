import { expect, test } from "bun:test";
import { keepNewest, NATIVE_FRAME_SAMPLES_KEPT } from "./frame-profile.ts";

test("a profile left on keeps only the newest samples, dropping the oldest in batches", () => {
  const kept = NATIVE_FRAME_SAMPLES_KEPT;
  const samples: number[] = [];
  let dropped = 0;
  for (let i = 0; i <= kept; i++) {
    samples.push(i);
    dropped += keepNewest(samples, kept);
  }
  expect(samples.length).toBe(kept * 0.9);
  expect(dropped).toBe(kept + 1 - kept * 0.9);
  // The newest survive, in order.
  expect(samples.at(-1)).toBe(kept);
  expect(samples[0]).toBe(kept + 1 - kept * 0.9);
  // Under the cap nothing is dropped.
  expect(keepNewest([1, 2, 3], 3)).toBe(0);
});
