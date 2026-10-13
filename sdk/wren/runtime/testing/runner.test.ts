import { describe, expect, test } from "bun:test";
import { blankProject, addModule, setModuleCode } from "../project-model.ts";
import { runTests } from "./runner.ts";
import type { TestResult } from "./protocol.ts";

function withScore() {
  const { project, id } = addModule(blankProject());
  return setModuleCode(
    project,
    id,
    `class Score {\n  static clear(n) { n == 4 ? 800 : n * 100 }\n}\n`,
  );
}
async function run(code: string, extra: Partial<Parameters<typeof runTests>[0]> = {}) {
  const results: TestResult[] = [];
  const output: string[] = [];
  const handle = runTests({
    project: withScore(),
    files: [{ id: "t_1", name: "ScoreTest", code }],
    onResult: (r) => results.push(r),
    onOutput: (t) => output.push(t),
    ...extra,
  });
  const summary = await handle.done;
  return { results, output, summary };
}

describe("runTests", () => {
  test("runs each test, streams a result per test, project classes are in scope", async () => {
    const { results, summary } = await run(`import "wren-testie/testie" for Testie, Expect
Testie.test("Score") {|it, skip|
  it.describe("line clears") {
    it.should("score 100 for one line") { Expect.value(Score.clear(1)).toEqual(100) }
    it.should("score a tetris") { Expect.value(Score.clear(4)).toEqual(801) }
  }
  skip.should("later") { }
}
`);
    expect(results.map((r) => [r.path.join(" › "), r.status])).toEqual([
      ["Score › line clears › score 100 for one line", "pass"],
      ["Score › line clears › score a tetris", "fail"],
      ["Score › later", "skip"],
    ]);
    expect(results[1]!.failure).toMatchObject({
      message: "expect(received).toEqual(expected)\n\nExpected: 801\nReceived: 800",
      line: 5,
      matcher: "toEqual",
      expected: "801",
      actual: "800",
    });
    expect(results[1]!.file).toBe("t_1");
    expect(summary).toMatchObject({ passed: 1, failed: 1, skipped: 1 });
  });

  test("a runtime error fails that test with its message and line; the rest still run", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie, Expect
Testie.test("S") {|it|
  it.test("boom") { null.count }
  it.test("after") { Expect.value(true).toBe(true) }
}
`);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(results[0]!.failure).toMatchObject({
      message: "Null does not implement 'count'.",
      line: 3,
    });
    // A plain runtime error posts no matcher record.
    expect(results[0]!.failure!.matcher).toBeUndefined();
  });

  test("a filter runs only the tests under a path prefix", async () => {
    const { results } = await run(
      `import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.test("one") {}
  it.test("two") {}
}
Testie.test("B") {|it| it.test("three") {} }
`,
      { filter: { file: "t_1", path: ["A", "two"] } },
    );
    expect(results.map((r) => r.path.join("/"))).toEqual(["A/two"]);
  });

  test("System.print in a test reaches onOutput", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("one") { System.print("hello") } }
`);
    expect(output.join("")).toContain("hello\n");
  });

  test("beforeEach and afterEach run around each test; afterEach runs after a failure", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.beforeEach { System.print("before") }
  it.afterEach { System.print("after") }
  it.test("ok") { System.print("ok") }
  it.test("bad") { Fiber.abort("bad") }
}
`);
    expect(output.join("")).toBe("before\nok\nafter\nbefore\nafter\n");
  });

  test("a failure message is delivered as data, never spliced into Wren source", async () => {
    const { results, output } = await run(`import "wren-testie/testie" for Testie
class R {
  construct new(name) {}
  start(n) {}
  section(n) {}
  success(n) {}
  fail(n, f) { System.print("fail:" + f.error) }
  skip(n) {}
  done() {}
}
Testie.test("A", {"reporter": R}) {|it|
  it.test("odd") { Fiber.abort("a \\%(x) \\\\ \\"q\\"\\nnext") }
}
`);
    const message = 'a %(x) \\ "q"\nnext';
    expect(results[0]!.failure!.message).toBe(message);
    expect(output.join("")).toBe(`fail:${message}\n`);
  });

  test("an afterEach that aborts after a success: one fail result, afterEach runs once", async () => {
    const { results, output, summary } = await run(`import "wren-testie/testie" for Testie
class R {
  construct new(name) {}
  start(n) {}
  section(n) {}
  success(n) { System.print("success " + n) }
  fail(n, f) { System.print("fail " + n) }
  skip(n) {}
  done() { System.print("done") }
}
Testie.test("A", {"reporter": R}) {|it|
  it.afterEach {
    System.print("after")
    Fiber.abort("teardown broke")
  }
  it.test("one") {}
  it.test("two") {}
}
`);
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["one", "fail", "teardown broke"],
      ["two", "fail", "teardown broke"],
    ]);
    // The reporter hears upstream's success-then-afterEach, then the fail
    // (upstream leaves an aborting afterEach undefined); the result stream
    // records one fail per test.
    expect(output.join("")).toBe(
      "success one\nafter\nfail one\nsuccess two\nafter\nfail two\ndone\n",
    );
    expect(summary).toMatchObject({ passed: 0, failed: 2 });
  });

  test("a reporter hears success before afterEach runs, as upstream orders them", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie, Expect
import "wren-testie/reporters/tap" for TapReporter
Testie.test("T", {"reporter": TapReporter}) {|it|
  it.afterEach { System.print("cleanup") }
  it.test("x") { Expect.value(1).toEqual(1) }
}
`);
    expect(output.join("")).toBe("TAP version 13\n1..1\nok 1 x\ncleanup\n");
  });

  test("a test that computes forever is ended by the suite's timeout and fails; the next test runs", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie
Testie.test("Slow", {"timeout": 300}) {|it|
  it.test("spin") {
    while (true) {}
  }
  it.test("after") {}
}
`);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(results[0]!.failure?.message).toBe("Timed out after 300 ms");
    // The ended VM stays usable: the later test is not slowed by the first.
    expect(results[1]!.ms).toBeLessThan(300);
  }, 10000);

  test("a timed-out file is followed by the next file in a fresh VM", async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "Slow",
          code: `import "wren-testie/testie" for Testie
var Spins = 0
Testie.test("Slow", {"timeout": 300}) {|it|
  it.test("spin") {
    Spins = Spins + 1
    while (true) {}
  }
}
`,
        },
        {
          id: "t_2",
          name: "Fast",
          // Redeclaring Spins would not compile in the timed-out file's VM.
          code: `import "wren-testie/testie" for Testie
var Spins = 0
Testie.test("Fast") {|it| it.test("fresh") {} }
`,
        },
      ],
      onResult: (r) => results.push(r),
    });
    await handle.done;
    expect(results.map((r) => [r.file, r.status])).toEqual([
      ["t_1", "fail"],
      ["t_2", "pass"],
    ]);
  }, 10000);

  test("a file whose top level computes forever fails the file by the default timeout", async () => {
    const problems: { message: string }[] = [];
    const { results } = await run(
      `import "wren-testie/testie" for Testie
while (true) {}
`,
      { timeoutMs: 300, onProblem: (p) => problems.push(p) },
    );
    expect(results).toMatchObject([
      { path: [], status: "fail", failure: { message: "Timed out after 300 ms" } },
    ]);
    expect(problems.map((p) => p.message)).toEqual(["Timed out after 300 ms"]);
  }, 10000);

  test("a library that does not resolve fails every file with its message", async () => {
    const { project, id } = addModule(blankProject());
    const problems: { file: string | null; line: number | null; message: string }[] = [];
    const results: TestResult[] = [];
    const handle = runTests({
      project: setModuleCode(project, id, `import "/Home/Missing.wrench" for Thing\n`),
      file: "/Home/Program.wrench",
      libraries: new Map(),
      files: [
        { id: "t_1", name: "A", code: `import "wren-testie/testie" for Testie\n` },
        { id: "t_2", name: "B", code: `import "wren-testie/testie" for Testie\n` },
      ],
      onResult: (r) => results.push(r),
      onProblem: (p) => problems.push(p),
    });
    await handle.done;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: null, line: 1 });
    expect(results.map((r) => [r.file, r.path, r.status])).toEqual([
      ["t_1", [], "fail"],
      ["t_2", [], "fail"],
    ]);
    expect(results[0]!.failure!.message).toBe(
      `The project's libraries do not resolve: ${problems[0]!.message}`,
    );
  });

  test("a reporter that aborts in fail or done is a problem, not silence", async () => {
    const problems: { file: string | null; message: string }[] = [];
    const { results } = await run(
      `import "wren-testie/testie" for Testie
class R {
  construct new(n) {}
  start(n) {}
  section(n) {}
  success(n) {}
  fail(n, f) { Fiber.abort("fail broke") }
  skip(n) { Fiber.abort("skip broke") }
  done() { Fiber.abort("done broke") }
}
Testie.test("A", {"reporter": R}) {|it, skip|
  it.test("bad") { Fiber.abort("bad") }
  skip.test("later") {}
}
`,
      { onProblem: (p) => problems.push(p) },
    );
    expect(results.map((r) => r.status)).toEqual(["fail", "skip"]);
    expect(problems.map((p) => [p.file, p.message])).toEqual([
      ["t_1", "fail broke"],
      ["t_1", "skip broke"],
      ["t_1", "done broke"],
    ]);
  });

  test("a file whose top level throws fails the file with the line, before any test", async () => {
    const problems: unknown[] = [];
    const { results } = await run(
      `import "wren-testie/testie" for Testie
import "nowhere/missing" for Nothing
Testie.test("A") {|it| it.test("one") {} }
`,
      { onProblem: (p) => problems.push(p) },
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ path: [], status: "fail" });
    expect(results[0]!.failure?.line).toBe(2);
    expect(problems).toHaveLength(1);
  });

  test("two suites in a file: a user reporter on the first hears only its own calls", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
class Rec {
  construct new(n) {}
  start(n) { System.print("start %(n)") }
  section(n) {}
  success(n) { System.print("ok %(n)") }
  fail(n, f) {}
  skip(n) {}
  done() { System.print("done") }
}
Testie.test("A", {"reporter": Rec}) {|it| it.test("a1") {} }
Testie.test("B") {|it| it.test("b1") { System.print("in b1") } }
`);
    expect(output.join("")).toBe("start 1\nok a1\ndone\nin b1\n");
  });

  test("stop() ends the run after the current test", async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.test("one") {}
  it.test("two") {}
  it.test("three") {}
}
`,
        },
      ],
      onResult: (r) => {
        results.push(r);
        if (results.length === 1) handle.stop();
      },
    });
    const summary = await handle.done;
    expect(results).toHaveLength(1);
    expect(summary).toMatchObject({ passed: 1, failed: 0 });
  });

  test("stop() during a test lets it finish and reports it as usual", async () => {
    const results: TestResult[] = [];
    let stoppedWith = -1;
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.test("slow") {
    System.print("started")
    var i = 0
    while (i < 3000000) i = i + 1
  }
  it.test("next") {}
}
`,
        },
      ],
      onResult: (r) => results.push(r),
      onOutput: (text) => {
        if (!text.includes("started")) return;
        stoppedWith = results.length;
        handle.stop();
      },
    });
    await handle.done;
    // Stop arrived while "slow" was running.
    expect(stoppedWith).toBe(0);
    expect(results.map((r) => [r.path.at(-1), r.status])).toEqual([["slow", "pass"]]);
  });
});
