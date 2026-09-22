// Scribe layout/path helpers and Wren error presentation (headless, no DOM).

import { describe, expect, test } from "bun:test";
import {
  wrenErrorsToDiagnostics,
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
    // The real embedder names `raise()`, `argumentError(_)`, and `launch(_)`
    // with no class prefix. Those lines live in the stdlib, not the document.
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 470, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 88, message: "argumentError(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 61, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "Host"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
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
        new Set(["App"]),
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
        new Set(["App", "Host"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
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
