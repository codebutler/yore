import { expect, test } from "bun:test";
import { runWithIdleWatchdog } from "./test-idle-watchdog.mjs";

const quiet = { onStdout() {}, onStderr() {} };

test("a child that exits normally keeps its output and status", async () => {
  const result = await runWithIdleWatchdog(process.execPath, ["-e", 'console.log("ready")'], {
    ...quiet,
    idleTimeoutMs: 2000,
  });
  expect(result).toMatchObject({ code: 0, idle: false });
  expect(result.output).toContain("ready");
});

test("a silent child is stopped after the idle deadline", async () => {
  const started = Date.now();
  const result = await runWithIdleWatchdog(
    process.execPath,
    ["-e", 'console.log("ready"); setInterval(() => {}, 1000)'],
    { ...quiet, idleTimeoutMs: 300 },
  );
  expect(result.idle).toBe(true);
  expect(result.code).not.toBe(0);
  expect(result.output).toContain("ready");
  expect(Date.now() - started).toBeLessThan(5000);
});

test("a missing executable reports a failed run", async () => {
  const result = await runWithIdleWatchdog("missing-bun-test-executable", [], {
    ...quiet,
    idleTimeoutMs: 1000,
  });
  expect(result).toMatchObject({ code: 1, idle: false });
  expect(result.output).toContain("missing-bun-test-executable");
});
