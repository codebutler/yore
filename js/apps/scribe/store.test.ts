// Scribe layout/path helpers and Wren error presentation (headless, no DOM).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseWrenSymbols } from "../../scripting/dictionary-model.ts";
import {
  libraryFrameNames,
  wrenErrorsToDiagnostics,
  createScribeDiagnostics,
  createWrenErrorPrinter,
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  clampSplit,
  pathLabel,
  SPLIT_MIN,
  SPLIT_MAX,
} from "./store.ts";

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

describe("libraryFrameNames", () => {
  test("library frame names include classes and their members", () => {
    const symbols = parseWrenSymbols(
      ["ensure", "app"].map((f) => readFileSync(`js/wren/stdlib/${f}.wren`, "utf8")).join("\n"),
    );
    const names = libraryFrameNames(symbols);
    for (const name of ["App", "Ensure", "raise", "argumentError", "string", "launch"]) {
      expect(names.has(name)).toBe(true);
    }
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

  test("blames (script) when stdlib frames are unqualified", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 470, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 88, message: "argumentError(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 61, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "Host", "raise", "argumentError", "launch"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
  });

  test("blames a user method even when the frame has no class prefix", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 12, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 8, message: "go()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "raise"]),
      ),
    ).toEqual([{ line: 8, message: "boom", severity: "error" }]);
  });

  test("blames a user method ahead of the top-level script frame", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 470, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 8, message: "Form1.click()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 2, message: "(script)" },
        ],
        new Set(["App", "raise"]),
      ),
    ).toEqual([{ line: 8, message: "boom", severity: "error" }]);
  });

  test("blames the user's frame, not the library frame that raised", () => {
    // App.launch(42) fails inside the stdlib: the innermost frames are App's
    // and Host's own lines, which are meaningless in the user's document.
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 41, message: "App.invoke_(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 61, message: "App.launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "Host", "Ensure", "raise", "argumentError", "launch"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
  });

  test("blames the script when stdlib frames are unqualified", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 20, message: "argumentError(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 25, message: "string(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 52, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["raise", "argumentError", "string", "launch", "App"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
  });

  test("a user class keeps its method even when the verb is also a library member", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 6, message: "Widget.show()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "show", "raise"]),
      ),
    ).toEqual([{ line: 6, message: "boom", severity: "error" }]);
  });

  test("private stdlib methods are library frames even though completion omits them", () => {
    const source = ["bus", "folder-action"]
      .map((f) => readFileSync(`js/wren/stdlib/${f}.wren`, "utf8"))
      .join("\n");
    const completion = libraryFrameNames(parseWrenSymbols(source));
    for (const name of ["BusDispatch_", "register", "fire", "FolderActionHandle_", "stop"]) {
      expect(completion.has(name)).toBe(false);
    }
    const names = libraryFrameNames(parseWrenSymbols(source, { includePrivate: true }));
    for (const name of ["BusDispatch_", "register", "fire", "FolderActionHandle_", "stop"]) {
      expect(names.has(name)).toBe(true);
    }
    // Wren prints `fire()` / `register(_)` with no class. Those line numbers
    // belong to the stdlib. A user class that happens to define `register`
    // stays the blamed frame because the class is not a library class.
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 104, message: "fire(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 78, message: "register(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 53, message: "stop()" },
          {
            type: WREN_ERROR_STACK_TRACE,
            module: "main",
            line: 104,
            message: "BusDispatch_.fire(_,_)",
          },
          {
            type: WREN_ERROR_STACK_TRACE,
            module: "main",
            line: 53,
            message: "FolderActionHandle_.stop()",
          },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 6, message: "Script.register()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "go()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        names,
      ),
    ).toEqual([{ line: 6, message: "boom", severity: "error" }]);
  });

  test("a qualified private class is library even when the name set is empty", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          {
            type: WREN_ERROR_STACK_TRACE,
            module: "main",
            line: 104,
            message: "BusDispatch_.fire(_,_)",
          },
          {
            type: WREN_ERROR_STACK_TRACE,
            module: "main",
            line: 53,
            message: "FolderActionHandle_.stop()",
          },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "go()" },
        ],
        new Set(),
      ),
    ).toEqual([{ line: 4, message: "boom", severity: "error" }]);
  });

  test("unqualified private helpers and setters are library even when hidden from completion", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 40, message: "invoke_()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 18, message: "setProp_(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 7, message: "title=(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "go()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "show"]),
      ),
    ).toEqual([{ line: 4, message: "boom", severity: "error" }]);
  });

  test("blames the innermost user method between library frames and the script", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 52, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "bar()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["raise", "launch"]),
      ),
    ).toEqual([{ line: 4, message: "boom", severity: "error" }]);
  });

  test("falls back to the outermost frame when every frame is library code", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 12, message: "Bus.fire(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 5, message: "App.tell(_,_)" },
        ],
        new Set(["App", "Bus"]),
      ),
    ).toEqual([{ line: 5, message: "boom", severity: "error" }]);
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

  test("a location-less runtime error prints once the turn goes idle", async () => {
    const lines: string[][] = [];
    const p = createWrenErrorPrinter((out) => lines.push([...out]));
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "bus down" })).toEqual(
      [],
    );
    expect(lines).toEqual([]);
    await Promise.resolve();
    expect(lines).toEqual([["bus down"]]);
    expect(p.flush()).toEqual([]);
  });

  test("a stack frame in the same turn keeps the idle release quiet", async () => {
    const lines: string[][] = [];
    const p = createWrenErrorPrinter((out) => lines.push([...out]));
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" });
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "(script)" }),
    ).toEqual(["main:4: boom", "main:4: (script)"]);
    await Promise.resolve();
    expect(lines).toEqual([]);
    expect(p.flush()).toEqual([]);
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

  test("prints every frame of a deep stack under the message", () => {
    const p = createWrenErrorPrinter();
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG" });
    expect(
      p.push({
        type: WREN_ERROR_STACK_TRACE,
        module: "main",
        line: 41,
        message: "App.invoke_(_,_)",
      }),
    ).toEqual(["main:41: BAD_ARG", "main:41: App.invoke_(_,_)"]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" }),
    ).toEqual(["main:3: (script)"]);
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
    const model = createScribeDiagnostics({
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
