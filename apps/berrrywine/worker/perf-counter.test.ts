import { expect, test } from "bun:test";
import { createWinePerfCounter } from "./perf-counter.ts";

test("the perf counter reports guest blocks per second since its last report", () => {
  let clock = 1000;
  const perf = createWinePerfCounter(() => clock);
  perf.countBlocks(300_000);
  perf.countBlocks(-5);
  perf.markThrottled(true);
  perf.markThrottled(false);
  perf.guestFrame();
  perf.stepBegin();
  clock += 2000;
  expect(perf.report()).toBe(
    "[wine-perf] 150,000 blocks/s, 2 slices (50% hit the deadline), 0.5 guest frames/s over 2.0 s",
  );
  clock += 1000;
  expect(perf.report()).toBe(
    "[wine-perf] 0 blocks/s, 0 slices (0% hit the deadline), 0.0 guest frames/s over 1.0 s",
  );
});
