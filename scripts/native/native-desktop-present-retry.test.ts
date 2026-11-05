import { expect, test } from "bun:test";

import { createPresentRetryBackoff } from "./native-desktop-present-retry.ts";

test("nothing skipped: a retry is always due", () => {
  const backoff = createPresentRetryBackoff({ initialMs: 4, maxMs: 250 });
  expect(backoff.due(0)).toBe(true);
  expect(backoff.delayMs).toBe(0);
});

test("each skip in a row doubles the wait, from one pump to the cap", () => {
  const backoff = createPresentRetryBackoff({ initialMs: 4, maxMs: 250 });
  const waits: number[] = [];
  let now = 1000;
  for (let i = 0; i < 9; i++) {
    backoff.skipped(now);
    waits.push(backoff.delayMs);
    expect(backoff.due(now + backoff.delayMs - 1)).toBe(false);
    expect(backoff.due(now + backoff.delayMs)).toBe(true);
    now += backoff.delayMs;
  }
  expect(waits).toEqual([4, 8, 16, 32, 64, 128, 250, 250, 250]);
});

test("a shown present resets the wait", () => {
  const backoff = createPresentRetryBackoff({ initialMs: 4, maxMs: 250 });
  for (let i = 0; i < 5; i++) backoff.skipped(0);
  expect(backoff.delayMs).toBe(64);
  backoff.shown();
  expect(backoff.delayMs).toBe(0);
  expect(backoff.due(0)).toBe(true);
  backoff.skipped(10);
  expect(backoff.delayMs).toBe(4);
  expect(backoff.due(13)).toBe(false);
  expect(backoff.due(14)).toBe(true);
});

test("invalid bounds are refused", () => {
  expect(() => createPresentRetryBackoff({ initialMs: 0, maxMs: 250 })).toThrow();
  expect(() => createPresentRetryBackoff({ initialMs: 8, maxMs: 4 })).toThrow();
});
