import { describe, expect, test } from "bun:test";
import { errorReports, uncompiledLibrary } from "./run-bridge.ts";

describe("errorReports", () => {
  test("a dispatch blames the handler frame, never its own (script) line", () => {
    const records = [
      { type: 1, module: "", line: -1, message: "boom" },
      { type: 2, module: "stdlib", line: 40, message: "set(_,_,_)" },
      { type: 2, module: "main", line: 7, message: "Button1_Click()" },
      { type: 2, module: "main", line: 1, message: "(script)" },
    ];
    expect(errorReports(records, true)).toEqual([
      { kind: "runtime", message: "boom", line: 7, frame: "Button1_Click()" },
    ]);
    // Only library frames + the dispatch line: no user line to blame.
    expect(errorReports([records[0]!, records[1]!, records[3]!], true)).toEqual([
      { kind: "runtime", message: "boom", line: null },
    ]);
    // The form's own top-level code is the user's (script).
    expect(errorReports([records[0]!, records[3]!], false)[0]!.line).toBe(1);
  });
  test("compile errors keep their lines", () => {
    expect(
      errorReports([{ type: 0, module: "main", line: 3, message: "Error at '}'" }], false),
    ).toEqual([{ kind: "compile", message: "Error at '}'", line: 3 }]);
  });
  test("a library's frames and compile errors name the library", () => {
    const LIB = "/Home/Lib/contacts.wrench";
    const records = [
      { type: 1, module: "", line: -1, message: "boom" },
      { type: 2, module: "stdlib", line: 40, message: "set(_,_,_)" },
      { type: 2, module: LIB, line: 12, message: "add(_,_)" },
      { type: 2, module: "main", line: 7, message: "addButton_Click()" },
    ];
    // The innermost written frame is the library's.
    expect(errorReports(records, true)).toEqual([
      { kind: "runtime", message: "boom", line: 12, module: LIB, frame: "add(_,_)" },
    ]);
    expect(
      errorReports([{ type: 0, module: LIB, line: 3, message: "Error at '}'" }], false),
    ).toEqual([{ kind: "compile", message: "Error at '}'", line: 3, module: LIB }]);
    // The import's own failure is only the consequence.
    expect(
      errorReports(
        [
          { type: 0, module: LIB, line: 27, message: "Error at 'x'" },
          { type: 1, module: "", line: -1, message: `Could not compile module '${LIB}'.` },
          { type: 2, module: "main", line: 2, message: "(script)" },
        ],
        false,
      ),
    ).toEqual([{ kind: "compile", message: "Error at 'x'", line: 27, module: LIB }]);
    expect(uncompiledLibrary(`Could not compile module '${LIB}'.`)).toBe(LIB);
    expect(uncompiledLibrary("Could not compile module 'std/json'.")).toBeNull();
    // Another module's compile error (the stdlib) is not the user's.
    expect(errorReports([{ type: 0, module: "std/json", line: 3, message: "x" }], false)).toEqual(
      [],
    );
  });
});
