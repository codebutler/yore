// Scribe path helpers and Wren error presentation (headless, no DOM).

import { describe, expect, test } from "bun:test";
import {
  wrenErrorsToDiagnostics,
  createLiveDiagnostics,
  createWrenErrorPrinter,
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
} from "../../sdk/wren/diagnostics.ts";
import {
  pathLabel,
  dropDeadVM,
  stackRows,
  variableRows,
  toggleBreakpoint,
  debugResume,
  debugPause,
  submitReplLine,
  releaseVM,
  type ScribeRuntimeState,
} from "./store.ts";
import type { WrenDebugPause, WrenDebugVariable } from "../../sdk/wren/index.ts";

describe("dropDeadVM", () => {
  test("keeps a live handle and drops one whose worker has died", () => {
    const live = { alive: () => true };
    const dead = { alive: () => false };
    expect(dropDeadVM(live)).toBe(live);
    expect(dropDeadVM(dead)).toBeNull();
    expect(dropDeadVM(null)).toBeNull();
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
        { type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 12, message: "call(_,_)" },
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
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 12, message: "call(_,_)" }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "stdlib", line: 548, message: "read(_)" }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 2, message: "(script)" }),
    ).toEqual([
      "main:2: ENOENT",
      "stdlib:12: call(_,_)",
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
    s.jobs[1].resolve(marked);
    await Promise.resolve();
    expect(s.latest()).toEqual(marked);
    s.jobs[0].resolve([]);
    await Promise.resolve();
    expect(s.latest()).toEqual(marked);
    expect(s.cancels()).toBe(1);
    s.model.edit("fixed");
    expect(s.latest()).toEqual([]);
    await pause();
    s.jobs[2].resolve([]);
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
    s.jobs[0].resolve([]);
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
    s.jobs[0].resolve(marked);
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
    s.jobs[0].reject(new Error("failed"));
    await Promise.resolve();
    expect(s.failures).toHaveLength(1);
    s.model.edit("pending");
    await pause();
    s.model.dispose();
    s.jobs[1].resolve(marked);
    await Promise.resolve();
    expect(s.latest()).toEqual([]);
    expect(s.disposed()).toBe(true);
    s.model.edit("after close");
    await pause();
    expect(s.jobs).toHaveLength(2);
  });
});

describe("debugger rows", () => {
  const frame = (
    fn: string,
    line: number,
    library = false,
    variables: WrenDebugVariable[] = [],
  ) => ({
    function: fn,
    module: library ? "stdlib" : "main",
    line,
    library,
    variables,
  });
  const v = (name: string, value: string, type = "Num"): WrenDebugVariable => ({
    name,
    value,
    type,
  });

  test("stackRows collapses each run of library frames into one row", () => {
    const pause: WrenDebugPause = {
      reason: "breakpoint",
      line: 3,
      frames: [
        frame("handler(_)", 3),
        frame("fire(_,_)", 104, true),
        frame("call(_)", 1, true),
        frame("run()", 9),
        frame("(script)", 12),
      ],
      globals: [],
    };
    expect(stackRows(pause)).toEqual([
      { label: "handler(_)", line: 3, frame: 0 },
      { label: "[library code]", line: null, frame: -1 },
      { label: "run()", line: 9, frame: 3 },
      { label: "(script)", line: 12, frame: 4 },
    ]);
  });

  test("variableRows lists the frame's locals, innermost shadow wins, then globals", () => {
    const pause: WrenDebugPause = {
      reason: "step",
      line: 5,
      frames: [frame("(script)", 5, false, [v("x", "1"), v("i", "2"), v("x", "3")])],
      globals: [v("total", "10"), v("Point", "Point", "Class")],
    };
    expect(variableRows(pause, 0)).toEqual([
      { scope: "local", name: "i", value: "2", type: "Num" },
      { scope: "local", name: "x", value: "3", type: "Num" },
      { scope: "global", name: "total", value: "10", type: "Num" },
      { scope: "global", name: "Point", value: "Point", type: "Class" },
    ]);
    expect(variableRows(pause, 7).map((r) => r.scope)).toEqual(["global", "global"]);
  });
});

describe("breakpoints and resume", () => {
  function fakeEntry() {
    const calls: string[] = [];
    const entry = {
      breakpoints: [] as number[],
      debugState: "idle" as ScribeRuntimeState["debugState"],
      vm: {
        debugger: {
          setBreakpoints: (lines: readonly number[]) => calls.push(`vm ${lines.join(",")}`),
          resume: (action: string) => calls.push(`resume ${action}`),
          pause: () => calls.push("pause"),
        },
      },
      view: {
        setBreakpoints: (lines: readonly number[]) => calls.push(`view ${lines.join(",")}`),
        setDebugState: (state: string) => calls.push(`state ${state}`),
        showPause: (pause: unknown) => calls.push(`show ${pause === null ? "none" : "pause"}`),
        setVmStatus: (label: string) => calls.push(`status ${label}`),
      },
    };
    return { entry: entry as unknown as ScribeRuntimeState, calls };
  }

  test("toggleBreakpoint keeps a sorted set and tells the running VM", () => {
    const { entry, calls } = fakeEntry();
    toggleBreakpoint(entry, 7);
    toggleBreakpoint(entry, 2);
    toggleBreakpoint(entry, 7);
    expect(entry.breakpoints).toEqual([2]);
    expect(calls).toEqual(["view 7", "vm 7", "view 2,7", "vm 2,7", "view 2", "vm 2"]);
  });

  test("resume and pause only act in the matching debug state", () => {
    const { entry, calls } = fakeEntry();
    debugResume(entry, "stepOver");
    debugPause(entry);
    expect(calls).toEqual([]);
    entry.debugState = "running";
    debugPause(entry);
    entry.debugState = "paused";
    debugResume(entry, "stepOver");
    expect(calls).toEqual([
      "pause",
      "state running",
      "show none",
      "status Running…",
      "resume stepOver",
    ]);
  });
});

describe("REPL polish", () => {
  test("submitReplLine suppresses double-print on side-effecting printers and emits per-prompt timing", async () => {
    const out: { text: string; kind: string }[] = [];
    const entry: ScribeRuntimeState = {
      vm: null,
      vmBusy: false,
      foregroundBusy: false,
      blockDebugBusy: false,
      vmEpoch: 0,
      replBuffer: "",
      replCounter: 0,
      runErrors: null,
      breakpoints: [],
      debugState: "idle",
      diagnostics: {
        edit() {},
        beginRun: () => 0,
        finishRun() {},
        dispose() {},
      },
      errorPrinter: createWrenErrorPrinter(),
      view: {
        getEditorValue: () => "",
        appendOutput: (text, kind) => out.push({ text, kind }),
        setVmBusy() {},
        setVmStatus() {},
        setPromptCont() {},
        setBreakpoints() {},
        setDebugState() {},
        showPause() {},
      },
    };
    try {
      await submitReplLine(entry, 'class G { static hi(x) { System.print("Hi, %(x)!") } }');
      out.length = 0;

      await submitReplLine(entry, 'G.hi("Ada")');
      expect(out.filter((e) => e.kind === "stdout").map((e) => e.text)).toEqual(["Hi, Ada!"]);
      expect(out.some((e) => e.kind === "info" && /^\[\d+ms\]$/.test(e.text))).toBe(true);

      out.length = 0;
      await submitReplLine(entry, "2 + 2");
      expect(out.filter((e) => e.kind === "stdout").map((e) => e.text)).toEqual(["4"]);
      expect(out.some((e) => e.kind === "info" && /^\[\d+ms\]$/.test(e.text))).toBe(true);
    } finally {
      releaseVM(entry);
    }
  });
});
