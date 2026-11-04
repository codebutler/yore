import { describe, expect, test } from "bun:test";
import {
  errorReports,
  fiberEnding,
  postFailureCounter,
  uncompiledLibrary,
  type ErrorReport,
} from "./run-bridge.ts";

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

describe("posts that fail, and the error that stops a fiber", () => {
  const post: ErrorReport = {
    kind: "runtime",
    message: "gui/toolkit.Widget.child: widget cycle",
    line: 3,
    post: true,
  };
  const abort: ErrorReport = { kind: "runtime", message: "Null does not implement 'x'.", line: 4 };
  test("the sheet shows the error that stopped the fiber; the failed posts before it are Output lines", () => {
    expect(fiberEnding([post, abort])).toEqual({ posts: [post], ending: abort });
    // Whatever order they arrived in: a post that failed after the abort
    // (it awaited) is still a post, and the abort still what stopped it.
    expect(fiberEnding([abort, post])).toEqual({ posts: [post], ending: abort });
    // An untagged runtime report before the one that stopped the fiber (a
    // block's own error, reported as it failed) stays an Output line.
    const earlier: ErrorReport = {
      kind: "runtime",
      message: "Num does not implement 'y'.",
      line: 2,
    };
    expect(fiberEnding([earlier, post, abort])).toEqual({ posts: [earlier, post], ending: abort });
    // Code that went on: every runtime report is a post.
    expect(fiberEnding([post, post], false)).toEqual({ posts: [post, post], ending: undefined });
    expect(fiberEnding([])).toEqual({ posts: [], ending: undefined });
  });
  test("the same failed post again is counted, not printed: its count shows at 10, 100", () => {
    const seen = postFailureCounter();
    const said = Array.from({ length: 100 }, () => seen(post));
    expect(said[0]).toBe("print");
    expect(said.filter((s) => s === "print")).toHaveLength(1);
    expect(said.filter((s) => typeof s === "number")).toEqual([10, 100]);
    // Another place prints on its own; a changing value in the message is
    // still the same post.
    expect(seen({ ...post, line: 9 })).toBe("print");
    const values = postFailureCounter();
    expect(values({ ...post, message: "gui/toolkit.Widget.width: bad value 1" })).toBe("print");
    expect(values({ ...post, message: "gui/toolkit.Widget.width: bad value 2" })).toBe("quiet");
    // It forgets the oldest places beyond its cap.
    const capped = postFailureCounter(2);
    capped({ ...post, line: 1 });
    capped({ ...post, line: 2 });
    capped({ ...post, line: 3 });
    expect(capped({ ...post, line: 1 })).toBe("print");
  });
});
