import { expect, test } from "bun:test";
import { NESTED_COMPILER_SIGNAL_EXIT_CODE, shouldRetryHeavyResult } from "./typecheck-retry.mjs";

test("retries signal-killed heavy gates, including nested compilers", () => {
  expect(shouldRetryHeavyResult({ code: 1, signal: "SIGKILL" })).toBe(true);
  expect(shouldRetryHeavyResult({ code: NESTED_COMPILER_SIGNAL_EXIT_CODE, signal: null })).toBe(
    true,
  );
});

test("does not retry ordinary compiler errors", () => {
  for (const code of [0, 1, 2, 127]) {
    expect(shouldRetryHeavyResult({ code, signal: null })).toBe(false);
  }
});
