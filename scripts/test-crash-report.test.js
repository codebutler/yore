import { describe, expect, test } from "bun:test";
import { filesToRerun, parseWorkerCrashes } from "./test-crash-report.mjs";

// Trimmed from CI run 36126670078 (Bun 1.4.2, the FinalizationRegistry crash).
const CRASHED = `
sdk/wren/modules.test.ts:
(pass) main: a registered module loads once, on first import [37.91ms]

sdk/platform/renderer/skia-text.test.ts:
============================================================
Bun v1.4.2 (744846f84) Linux arm64
panic(main thread): Segmentation fault at address 0x38
oh no: Bun has crashed. This indicates a bug in Bun, not your code.

 https://bun.report/1.4.2/Lt1744846fiDogggC2lmwqEuyk

✗ sdk/platform/renderer/skia-text.test.ts (worker crashed: SIGSEGV)

error: a test worker process crashed with SIGSEGV while running sdk/platform/renderer/skia-text.test.ts.
This indicates a bug in Bun or in a native addon, not in the test itself. Aborting.
✗ apps/help/wren-ref.test.ts (aborted: worker panicked)
✗ apps/help/wren-store.test.ts (aborted: worker panicked)

sdk/wren/modules.test.ts:
✗ sdk/wren/modules.test.ts (aborted: sibling worker panicked)

303 tests failed:

 2666 pass
 303 fail
Ran 2969 tests across 644 files. [6.20s]
`;

describe("parseWorkerCrashes", () => {
  test("names the crashed file, its signal and Bun's report link", () => {
    const r = parseWorkerCrashes(CRASHED);
    expect(r.crashed).toEqual([
      { file: "sdk/platform/renderer/skia-text.test.ts", signal: "SIGSEGV" },
    ]);
    expect(r.reports).toEqual(["https://bun.report/1.4.2/Lt1744846fiDogggC2lmwqEuyk"]);
  });

  test("lists every file the dead workers never ran, sibling aborts included", () => {
    expect(parseWorkerCrashes(CRASHED).aborted).toEqual([
      "apps/help/wren-ref.test.ts",
      "apps/help/wren-store.test.ts",
      "sdk/wren/modules.test.ts",
    ]);
  });

  test("a crash alone is not a failing test; a (fail) line or an error count is", () => {
    expect(parseWorkerCrashes(CRASHED).ranFailures).toBe(false);
    expect(parseWorkerCrashes(`${CRASHED}\n(fail) Tree > selects [1.00ms]\n`).ranFailures).toBe(
      true,
    );
    expect(parseWorkerCrashes(" 12 pass\n 0 fail\n 1 error\n").ranFailures).toBe(true);
  });

  test("sees through ANSI colour", () => {
    const r = parseWorkerCrashes("\x1b[31m✗\x1b[0m a.test.ts (worker crashed: SIGBUS)\n");
    expect(r.crashed).toEqual([{ file: "a.test.ts", signal: "SIGBUS" }]);
  });

  test("a clean run has nothing to rerun", () => {
    const r = parseWorkerCrashes(" 12 pass\n 0 fail\nRan 12 tests across 3 files. [1.00s]\n");
    expect(filesToRerun(r)).toEqual([]);
    expect(r.ranFailures).toBe(false);
  });
});

test("filesToRerun: the crashed file first, then the aborted, each once", () => {
  expect(
    filesToRerun({
      crashed: [{ file: "b.test.ts", signal: "SIGSEGV" }],
      aborted: ["a.test.ts", "b.test.ts", "c.test.ts"],
    }),
  ).toEqual(["b.test.ts", "a.test.ts", "c.test.ts"]);
});
