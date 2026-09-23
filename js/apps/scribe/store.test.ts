// Scribe layout/path helpers and Wren error presentation (headless, no DOM).

import { describe, expect, test } from "bun:test";
import {
  wrenErrorsToDiagnostics,
  createLiveDiagnostics,
  createWrenErrorPrinter,
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
} from "../../wren/diagnostics.ts";
import { clampSplit, pathLabel, dropDeadVM, SPLIT_MIN, SPLIT_MAX } from "./store.ts";

describe("dropDeadVM", () => {
  test("keeps a live handle and drops one whose worker has died", () => {
    const live = { alive: () => true };
    const dead = { alive: () => false };
    expect(dropDeadVM(live)).toBe(live);
    expect(dropDeadVM(dead)).toBeNull();
    expect(dropDeadVM(null)).toBeNull();
  });
});

describe("clampSplit", () => {
  test("passes through values inside the range", () => {
    expect(clampSplit(0.5)).toBe(0.5);
  });
  test("clamps below SPLIT_MIN", () => {
    expect(clampSplit(0)).toBe(SPLIT_MIN);
  });
  test("clamps above SPLIT_MAX", () => {
    expect(clampSplit(1)).toBe(SPLIT_MAX);
  });
});

describe("pathLabel", () => {
  test("returns the trailing path segment", () => {
    expect(pathLabel("/Home/Documents/Scribe/hello.wren")).toBe("hello.wren");
  });
  test("falls back to Scribe for a missing path", () => {
    expect(pathLabel(null)).toBe("Scribe");
    expect(pathLabel(undefined)).toBe("Scribe");
    expect(pathLabel("")).toBe("Scribe");
  });
});

describe("wrenErrorsToDiagnostics", () => {
  test("maps every compile error straight across", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_COMPILE, module: "main", line: 2, message: "Expect ')'." },
        { type: WREN_ERROR_COMPILE, module: "main", line: 7, message: "Variable is undefined." },
      ]),
    ).toEqual([
      { line: 2, message: "Expect ')'.", severity: "error" },
      { line: 7, message: "Variable is undefined.", severity: "error" },
    ]);
  });

  test("borrows a runtime error's line from its innermost frame", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "Null does not implement 'x'." },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "(script)" },
      ]),
    ).toEqual([{ line: 4, message: "Null does not implement 'x'.", severity: "error" }]);
  });

  // Frame names below are what Wren really reports (see the executed-VM
  // cases in errors-vm.test.ts): unqualified method signatures, with
  // stdlib frames labelled by createVM's module, not by their name.
  test("blames the user's call site, not the library frame that raised", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "ENOENT" },
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 13, message: "checked_(_)" },
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 16, message: "call(_,_)" },
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 548, message: "read(_)" },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 2, message: "(script)" },
      ]),
    ).toEqual([{ line: 2, message: "ENOENT", severity: "error" }]);
  });

  test("a user method named like a stdlib one is still the user's", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 2, message: "read(_)" },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "(script)" },
      ]),
    ).toEqual([{ line: 2, message: "boom", severity: "error" }]);
  });

  test("marks nothing when every frame is library code", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 830, message: "fire(_,_)" },
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 1, message: "(script)" },
      ]),
    ).toEqual([]);
  });

  test("never invents a line for a runtime error with no stack at all", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
      ]),
    ).toEqual([]);
  });

  test("handles several errors in one run", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_COMPILE, module: "main", line: 1, message: "a" },
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "b" },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "(script)" },
      ]),
    ).toEqual([
      { line: 1, message: "a", severity: "error" },
      { line: 9, message: "b", severity: "error" },
    ]);
  });
});

describe("createWrenErrorPrinter", () => {
  test("labels a runtime error with the line from its first frame", () => {
    const p = createWrenErrorPrinter();
    expect(
      p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "Null has no 'x'." }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 5, message: "(script)" }),
    ).toEqual(["main:5: Null has no 'x'.", "main:5: (script)"]);
    expect(p.flush()).toEqual([]);
  });

  test("passes compile errors straight through", () => {
    const p = createWrenErrorPrinter();
    expect(
      p.push({ type: WREN_ERROR_COMPILE, module: "main", line: 2, message: "Error at ')'." }),
    ).toEqual(["main:2: Error at ')'."]);
  });

  test("still prints a runtime error that never gets a stack", () => {
    const p = createWrenErrorPrinter();
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" })).toEqual([]);
    expect(p.flush()).toEqual(["boom"]);
    expect(p.flush()).toEqual([]);
  });

  test("releases a held message when a second error arrives first", () => {
    const p = createWrenErrorPrinter();
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "first" });
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "second" })).toEqual([
      "first",
    ]);
    expect(p.flush()).toEqual(["second"]);
  });

  test("labels a host error with the user's call line, library frames kept", () => {
    const p = createWrenErrorPrinter();
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "ENOENT" });
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 13, message: "checked_(_)" }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 548, message: "read(_)" }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 2, message: "(script)" }),
    ).toEqual([
      "main:2: ENOENT",
      "stdlib:13: checked_(_)",
      "stdlib:548: read(_)",
      "main:2: (script)",
    ]);
    expect(p.flush()).toEqual([]);
  });

  test("a library-only bus error prints when that interpret settles, not on the next run", () => {
    const p = createWrenErrorPrinter();
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" })).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 830, message: "fire(_,_)" }),
    ).toEqual([]);
    // interpretLibrary's onSettled flushes here. The following Run must not
    // reprint the same failure.
    expect(p.flush()).toEqual(["boom", "stdlib:830: fire(_,_)"]);
    expect(p.flush()).toEqual([]);
  });
});

describe("compile / run diagnostic ownership", () => {
  const marked = [{ line: 2, message: "syntax", severity: "error" as const }];
  const runtime = [{ line: 3, message: "runtime", severity: "error" as const }];
  function setup() {
    const jobs: {
      source: string;
      resolve(value: typeof marked): void;
      reject(error: Error): void;
    }[] = [];
    let latest: readonly { line: number; message: string; severity: string }[] = [];
    let cancels = 0;
    let disposed = false;
    const failures: unknown[] = [];
    const model = createLiveDiagnostics({
      delay: 1,
      checker: {
        checkWren: (source) =>
          new Promise((resolve, reject) => jobs.push({ source, resolve, reject })),
        cancel: () => {
          cancels++;
        },
        dispose: () => {
          disposed = true;
        },
      },
      publish: (list) => {
        latest = list;
      },
      onFailure: (error) => failures.push(error),
    });
    return {
      model,
      jobs,
      failures,
      latest: () => latest,
      cancels: () => cancels,
      disposed: () => disposed,
    };
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 10));

  test("debounces, clears on edit, and latest wins out of order", async () => {
    const s = setup();
    s.model.edit("first");
    s.model.edit("second");
    await pause();
    expect(s.jobs.map((j) => j.source)).toEqual(["second"]);
    s.model.edit("third");
    await pause();
    s.jobs[1]!.resolve(marked);
    await Promise.resolve();
    expect(s.latest()).toEqual(marked);
    s.jobs[0]!.resolve([]);
    await Promise.resolve();
    expect(s.latest()).toEqual(marked);
    expect(s.cancels()).toBe(1);
    s.model.edit("fixed");
    expect(s.latest()).toEqual([]);
    await pause();
    s.jobs[2]!.resolve([]);
    await Promise.resolve();
    expect(s.latest()).toEqual([]);
    s.model.dispose();
  });
  test("Run cancels the debounce and stale check cannot erase runtime marks", async () => {
    const s = setup();
    s.model.edit("old");
    await pause();
    s.model.edit("new");
    const token = s.model.beginRun();
    s.model.finishRun(token, runtime);
    s.jobs[0]!.resolve([]);
    await pause();
    expect(s.jobs).toHaveLength(1);
    expect(s.latest()).toEqual(runtime);
    s.model.dispose();
  });
  test("a late Run cannot overwrite diagnostics for a newer edit", async () => {
    const s = setup();
    const token = s.model.beginRun();
    s.model.edit("new");
    await pause();
    s.jobs[0]!.resolve(marked);
    await Promise.resolve();
    s.model.finishRun(token, runtime);
    expect(s.latest()).toEqual(marked);
    const newerRun = s.model.beginRun();
    expect(s.latest()).toEqual([]);
    s.model.finishRun(newerRun, []);
    expect(s.latest()).toEqual([]);
    s.model.dispose();
  });
  test("failed or disposed checks cannot publish a clean result", async () => {
    const s = setup();
    s.model.edit("broken worker");
    await pause();
    s.jobs[0]!.reject(new Error("failed"));
    await Promise.resolve();
    expect(s.failures).toHaveLength(1);
    s.model.edit("pending");
    await pause();
    s.model.dispose();
    s.jobs[1]!.resolve(marked);
    await Promise.resolve();
    expect(s.latest()).toEqual([]);
    expect(s.disposed()).toBe(true);
    s.model.edit("after close");
    await pause();
    expect(s.jobs).toHaveLength(2);
  });
});
