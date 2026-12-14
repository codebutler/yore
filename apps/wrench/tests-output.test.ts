import { describe, expect, test } from "bun:test";
import { addModule, addTest, blankProject } from "../../sdk/wren/runtime/project-model.ts";
import { testProblemLine, testResultLine, testStdoutLine } from "./tests-output.ts";

function project() {
  const withTest = addTest(blankProject("f_1"), "t_1");
  const withModule = addModule(withTest.project, "m_1");
  return withModule.project;
}

describe("Run Tests' Output lines", () => {
  test("a new snapshot is a + line naming the pictures it stored", () => {
    const image = { width: 1, height: 1, rgba: new Uint8Array(4), png: new Uint8Array(1) };
    expect(
      testResultLine(project(), {
        file: "t_1",
        path: ["Board", "empty"],
        status: "new-snapshot",
        ms: 2,
        output: [],
        snapshots: [
          {
            name: "empty board",
            status: "new",
            expected: null,
            actual: image,
            diff: null,
            differing: 0,
          },
        ],
      }),
    ).toEqual({ kind: "info", text: '+ Board › empty (2 ms) — new snapshot "empty board"' });
  });

  test("a pass and a skip are info lines with the pass and skip marks, the path joined, no place", () => {
    const p = project();
    expect(
      testResultLine(p, {
        file: "t_1",
        path: ["Score", "adds"],
        status: "pass",
        ms: 3.4,
        output: [],
      }),
    ).toEqual({
      kind: "info",
      text: "✓ Score › adds (3 ms)",
    });
    expect(
      testResultLine(p, {
        file: "t_1",
        path: ["Score", "later"],
        status: "skip",
        ms: 0,
        output: [],
      }),
    ).toEqual({
      kind: "info",
      text: "– Score › later (0 ms)",
    });
  });

  test("a failure is an error line with the fail mark, its message indented under it, and its place", () => {
    const line = testResultLine(project(), {
      file: "t_1",
      path: ["Score", "a tetris"],
      status: "fail",
      ms: 12,
      output: [],
      failure: { message: "expect(received).toEqual(expected)\n\nExpected: 801", line: 5 },
    });
    expect(line).toEqual({
      kind: "error",
      text: "✗ Score › a tetris (12 ms)\n    expect(received).toEqual(expected)\n    \n    Expected: 801",
      unit: "t_1",
      line: 5,
    });
  });

  test("a file-level result names the test file; one with no line has no place", () => {
    const line = testResultLine(project(), {
      file: "t_1",
      path: [],
      status: "fail",
      ms: 0,
      output: [],
      failure: { message: "Timed out after 300 ms", line: null },
    });
    expect(line).toEqual({ kind: "error", text: "✗ Test1 (0 ms)\n    Timed out after 300 ms" });
  });

  test("a problem names its test file, else the project's unit, else the project; the place is file ?? unit", () => {
    const p = project();
    expect(testProblemLine(p, { file: "t_1", line: 3, message: "Unexpected '}'" })).toEqual({
      kind: "error",
      text: "Problem (Test1, line 3): Unexpected '}'",
      unit: "t_1",
      line: 3,
    });
    expect(
      testProblemLine(p, { file: null, unit: "m_1", line: 2, message: "No such module" }),
    ).toEqual({
      kind: "error",
      text: "Problem (Module1, line 2): No such module",
      unit: "m_1",
      line: 2,
    });
    expect(testProblemLine(p, { file: null, unit: "f_1", line: null, message: "x" })).toEqual({
      kind: "error",
      text: "Problem (Window1): x",
    });
    expect(
      testProblemLine(p, { file: null, line: null, message: "The project does not compile" }),
    ).toEqual({
      kind: "error",
      text: "Problem (project): The project does not compile",
    });
  });

  test("System.print's separate newline write is dropped, not a blank line", () => {
    // What a test printing "hello", "x %(1)" and System.print() delivers.
    const lines = ["hello", "\n", "x 1", "\n", "\n"].map(testStdoutLine);
    expect(lines).toEqual([
      { kind: "stdout", text: "hello" },
      null,
      { kind: "stdout", text: "x 1" },
      null,
      null,
    ]);
    expect(testStdoutLine("ok 1 x\n")).toEqual({ kind: "stdout", text: "ok 1 x" });
  });
});
