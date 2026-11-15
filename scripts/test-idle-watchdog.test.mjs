import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

for (const { failure, serial } of [
  { failure: "idle", serial: false },
  { failure: "timeout", serial: false },
  { failure: "idle", serial: true },
]) {
  test(`a ${failure} retry preserves ${serial ? "explicit shared-process" : "isolated"} module mocks`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "yore-test-retry-"));
    try {
      writeFileSync(join(directory, "subject.ts"), 'export const value = "real";');
      /** @param {string} name */
      const firstAttempt = (name) => `
        if (!existsSync(${JSON.stringify(name)})) {
          writeFileSync(${JSON.stringify(name)}, "started");
          console.log("intentional ${failure}: ${name}");
          ${failure === "idle" ? "while (true) {}" : "await new Promise(() => {});"}
        }
      `;
      const imports = `
        import { expect, mock, test } from "bun:test";
        import { existsSync, writeFileSync } from "node:fs";
      `;
      writeFileSync(
        join(directory, "a.test.ts"),
        `${imports}
        test("mock is local to this file", async () => {
          ${firstAttempt("a-started")}
          mock.module("./subject.ts", () => ({ value: "mock" }));
          expect((await import("./subject.ts")).value).toBe("mock");
        }, ${String(failure === "idle" ? 60000 : 500)});`,
      );
      writeFileSync(
        join(directory, "b.test.ts"),
        `${imports}
        test("another file sees the expected module", async () => {
          ${failure === "timeout" ? firstAttempt("b-started") : ""}
          expect((await import("./subject.ts")).value).toBe(${JSON.stringify(serial ? "mock" : "real")});
        }, 500);`,
      );
      const child = Bun.spawn(
        [
          process.execPath,
          fileURLToPath(new URL("./test.mjs", import.meta.url)),
          ...(serial ? ["--serial"] : []),
          "./a.test.ts",
          "./b.test.ts",
        ],
        {
          cwd: directory,
          env: { ...process.env, BUN_TEST_IDLE_TIMEOUT_MS: "3000", GITHUB_ACTIONS: "" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = stdout + stderr;
      expect({ code, output: code === 0 ? "passed" : output }).toEqual({
        code: 0,
        output: "passed",
      });
      expect(output).toContain("2 pass");
      expect(output).toContain(serial ? "Serial retry" : "Isolated single-worker");
      expect(output).toContain(failure === "idle" ? "stopped this shard" : "Retried after timeout");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20000);
}
