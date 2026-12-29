import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, jest, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  blankProject,
  addModule,
  codeOnlyProject,
  parseProject,
  replaceForm,
  setModuleCode,
  terminalProject,
  type ProjectDoc,
} from "../project-model.ts";
import { addControl, setCode } from "../form-model.ts";
import { wireByName } from "../test-wiring.ts";
import { currentTest, setTestingHost, testingHost } from "../../../system/testing/internal/host.ts";
import { runTests } from "./runner.ts";
import { createFakes } from "./fakes.ts";
import * as fakeServices from "./fakes.ts";
import { createTestVM, tick } from "../../test-vm.ts";
import type { TestResult } from "./protocol.ts";
import type { SnapshotStore } from "./snapshots.ts";
import type { RunPause } from "../runtime.ts";
import type { WrenDebugAction, WrenVM } from "../../types.ts";
import { createRasterizer } from "../../../platform/drawing/raster.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { GENERATED_BINDINGS } from "../../generated/host.ts";
import { installSpiedDesktop } from "./spied-desktop.ts";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { signal } from "../../../std/signal.ts";
import { DocumentLayout } from "../../../gui/internal/widgets/document-layout.ts";
import type { DocumentLayoutTab } from "../../../gui/internal/widgets/document-tab-row.ts";
import { Text } from "../../../gui/internal/widgets/text.ts";
import { Window } from "../../../gui/internal/widgets/window.ts";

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
    expect(results[1].failure).toMatchObject({
      message: "expect(received).toEqual(expected)\n\nExpected: 801\nReceived: 800",
      line: 5,
      matcher: "toEqual",
      expected: "801",
      actual: "800",
    });
    expect(results[1].file).toBe("t_1");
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
    expect(results[0].failure).toMatchObject({
      message: "Null does not implement 'count'.",
      line: 3,
    });
    // A plain runtime error posts no matcher record.
    expect(
      requireFixture(results[0].failure, "runner.test.ts:96: expected results[0].failure").matcher,
    ).toBeUndefined();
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

  test("several filters run every test any of them selects, across files", async () => {
    const results: TestResult[] = [];
    const code = (name: string) => `import "wren-testie/testie" for Testie
Testie.test("${name}") {|it|
  it.test("one") {}
  it.test("two") {}
}
`;
    await runTests({
      project: withScore(),
      files: [
        { id: "t_1", name: "A", code: code("A") },
        { id: "t_2", name: "B", code: code("B") },
        { id: "t_3", name: "C", code: code("C") },
      ],
      filter: [
        { file: "t_1", path: ["A", "two"] },
        { file: "t_2", path: ["B", "one"] },
      ],
      onResult: (r) => results.push(r),
    }).done;
    expect(results.map((r) => `${r.file}:${r.path.join("/")}`)).toEqual(["t_1:A/two", "t_2:B/one"]);
  });

  test("System.print in a test reaches onOutput", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("one") { System.print("hello") } }
`);
    expect(output.join("")).toContain("hello\n");
  });

  test("each result carries what was printed while it ran", async () => {
    const { results, output } = await run(`import "wren-testie/testie" for Testie
System.print("top level")
Testie.test("A") {|it|
  it.test("one") {
    System.print("a")
    System.write("b")
    System.print("c")
    System.print()
  }
  it.test("two") { }
}
`);
    expect(results[0].output).toEqual([
      { source: "test", text: "a" },
      { source: "test", text: "bc" },
      { source: "test", text: "" },
    ]);
    expect(results[1].output).toEqual([]);
    expect(output.join("")).toContain("top level");
  });

  test("a failed test's output includes its afterEach; a trailing partial line is kept", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.afterEach { System.write("after") }
  it.test("bad") {
    System.print("before")
    Fiber.abort("bad")
  }
}
`);
    expect(results[0].output).toEqual([
      { source: "test", text: "before" },
      { source: "test", text: "after" },
    ]);
  });

  test("a failure carries the Wren stack in the test file, innermost first", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie
class Helper {
  static boom() { null.count }
}
Testie.test("A") {|it|
  it.test("bad") { Helper.boom() }
}
`);
    const failure = requireFixture(
      results[0].failure,
      "runner.test.ts:191: expected results[0].failure",
    );
    expect(failure.line).toBe(3);
    expect(failure.stack?.map((f) => f.line)).toEqual([3, 6]);
    expect(failure.stack?.[0]?.fn).toContain("boom");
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
    expect(
      requireFixture(results[0].failure, "runner.test.ts:225: expected results[0].failure").message,
    ).toBe(message);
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
    let vms = 0;
    const { results } = await run(
      `import "wren-testie/testie" for Testie
Testie.test("Slow", {"timeout": 300}) {|it|
  it.test("spin") {
    while (true) {}
  }
  it.test("after") {}
}
`,
      { onVM: () => void vms++ },
    );
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(results[0].failure?.message).toBe("Timed out after 300 ms");
    // The ended VM stays usable: the later test runs in it, not in a new one.
    expect(vms).toBe(1);
  }, 15000);

  test("a main-thread stall past both deadlines still lets End land; the file's later tests run", async () => {
    // The host call returns at once, then blocks the page for longer than
    // the suite's timeout and the backstop's grace together, while the test
    // computes: the watchdog's timer and the backstop are both due when the
    // page wakes. The backstop must wait for the End, not dispose the VM.
    let vms = 0;
    const { results } = await run(
      `import "wren-testie/testie" for Testie
Testie.test("Stall", {"timeout": 300}) {|it|
  it.test("spin") {
    Host.call("stall", "")
    while (true) {}
  }
  it.test("after") {}
}
`,
      {
        onVM: () => void vms++,
        methods: {
          stall: () => {
            setTimeout(() => {
              const until = performance.now() + 2500;
              while (performance.now() < until) {}
            }, 0);
            return null;
          },
        },
      },
    );
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["spin", "fail", "Timed out after 300 ms"],
      ["after", "pass", undefined],
    ]);
    expect(vms).toBe(1);
  }, 20000);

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

  test("a project whose top level computes forever, or never comes back, fails the file with a project message", async () => {
    const { project, id } = addModule(blankProject());
    for (const [code, extra] of [
      ["while (true) {}\n", {}],
      ['Host.call("never", "")\n', { methods: { never: () => new Promise(() => {}) } }],
    ] as const) {
      const results: TestResult[] = [];
      const problems: { file: string | null; message: string }[] = [];
      const handle = runTests({
        project: setModuleCode(project, id, code),
        files: [{ id: "t_1", name: "T", code: `import "wren-testie/testie" for Testie\n` }],
        timeoutMs: 300,
        onResult: (r) => results.push(r),
        onProblem: (p) => problems.push(p),
        ...extra,
      });
      await handle.done;
      const message = "The project's top level timed out after 300 ms";
      expect(results).toMatchObject([
        { file: "t_1", path: [], status: "fail", failure: { message } },
      ]);
      expect(problems).toEqual([{ file: null, line: null, message }]);
    }
  }, 20000);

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
    expect(problems[0]).toMatchObject({ file: null, unit: id, line: 1 });
    expect(results.map((r) => [r.file, r.path, r.status])).toEqual([
      ["t_1", [], "fail"],
      ["t_2", [], "fail"],
    ]);
    expect(
      requireFixture(results[0].failure, "runner.test.ts:426: expected results[0].failure").message,
    ).toBe(`The project's libraries do not resolve: ${problems[0].message}`);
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
    expect(results[0].failure?.line).toBe(2);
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

  test("stop() during a test disposes the VM; the interrupted test is not reported", async () => {
    const results: TestResult[] = [];
    let stoppedWith = -1;
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie
Testie.test("A", {"timeout": 30000}) {|it|
  it.test("spin") {
    System.print("started")
    while (true) {}
  }
  it.test("next") {}
}
`,
        },
        { id: "t_2", name: "U", code: `import "wren-testie/testie" for Testie\n` },
      ],
      onResult: (r) => results.push(r),
      onOutput: (text) => {
        if (!text.includes("started")) return;
        stoppedWith = results.length;
        handle.stop();
      },
    });
    const begun = performance.now();
    const summary = await handle.done;
    // Stop arrived while "spin" was running, and did not wait for its
    // 30 s timeout (the bound leaves a loaded host room to make the VMs).
    expect(stoppedWith).toBe(0);
    expect(performance.now() - begun).toBeLessThan(10000);
    expect(results).toEqual([]);
    expect(summary).toMatchObject({ passed: 0, failed: 0, skipped: 0 });
  }, 20000);

  test("stop() during a test parked in a host call resolves done promptly", async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie
Testie.test("A", {"timeout": 30000}) {|it|
  it.test("parked") { Host.call("never", "") }
}
`,
        },
      ],
      methods: {
        never: () => {
          setTimeout(() => {
            handle.stop();
          }, 50);
          return new Promise(() => {});
        },
      },
      onResult: (r) => results.push(r),
    });
    const begun = performance.now();
    await handle.done;
    // Well inside the suite's 30 s timeout.
    expect(performance.now() - begun).toBeLessThan(10000);
    expect(results).toEqual([]);
  }, 20000);

  test("a test parked in a host call that never answers times out by the page timer; the file's rest is not run, the next file runs", async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "Parked",
          code: `import "wren-testie/testie" for Testie
Testie.test("P", {"timeout": 300}) {|it, skip|
  it.test("parked") { Host.call("never", "") }
  it.test("later") {}
  skip.test("skipped") {}
}
`,
        },
        {
          id: "t_2",
          name: "Fast",
          code: `import "wren-testie/testie" for Testie
Testie.test("Fast") {|it| it.test("fresh") {} }
`,
        },
      ],
      methods: { never: () => new Promise(() => {}) },
      onResult: (r) => results.push(r),
    });
    const begun = performance.now();
    const summary = await handle.done;
    // The backstop is the 300 ms timeout plus its 1 s floor; a suite option
    // that was missed would take at least 10 s (the 5 s default, doubled).
    expect(performance.now() - begun).toBeLessThan(8000);
    expect(results.map((r) => [r.file, r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["t_1", "parked", "fail", "Timed out after 300 ms"],
      ["t_1", "later", "fail", "Not run: an earlier test in this file timed out"],
      ["t_1", "skipped", "skip", undefined],
      ["t_2", "fresh", "pass", undefined],
    ]);
    expect(summary).toMatchObject({ passed: 1, failed: 2, skipped: 1 });
  }, 15000);

  test("a worker that dies mid-test fails that test and the next file still runs", async () => {
    const results: TestResult[] = [];
    let vms = 0;
    let killFirst: (() => void) | null = null;
    const handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "Dies",
          code: `import "wren-testie/testie" for Testie
Testie.test("D") {|it|
  it.test("dies") { Host.call("kill", "") }
  it.test("later") {}
}
`,
        },
        {
          id: "t_2",
          name: "Fast",
          code: `import "wren-testie/testie" for Testie
Testie.test("Fast") {|it| it.test("fresh") {} }
`,
        },
      ],
      onVM: (vm) => {
        vms++;
        if (vms === 1) killFirst = () => void vm.dispose();
      },
      methods: {
        kill: () => {
          killFirst?.();
          return new Promise(() => {});
        },
      },
      onResult: (r) => results.push(r),
    });
    const summary = await handle.done;
    expect(results.map((r) => [r.file, r.path.at(-1), r.status])).toEqual([
      ["t_1", "dies", "fail"],
      ["t_1", "later", "fail"],
      ["t_2", "fresh", "pass"],
    ]);
    expect(
      requireFixture(results[0].failure, "runner.test.ts:670: expected results[0].failure").message,
    ).toBe("The test VM stopped: wren: VM disposed");
    expect(
      requireFixture(results[1].failure, "runner.test.ts:671: expected results[1].failure").message,
    ).toBe("Not run: the test VM stopped");
    expect(summary).toMatchObject({ passed: 1, failed: 2 });
  });

  test("with debug, a breakpoint in the test file stops the test; resume finishes it", async () => {
    const pauses: number[] = [];
    let handle!: ReturnType<typeof runTests>;
    handle = runTests({
      project: withScore(),
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie, Expect
Testie.test("A") {|it|
  it.test("one") {
    var x = Score.clear(1)
    Expect.value(x).toEqual(100)
  }
}
`,
        },
      ],
      onResult: () => {},
      debug: {
        breakpoints: new Map([["t_1", [5]]]),
        onPause: (p) => {
          pauses.push(p.line);
          requireFixture(handle.debug, "runner.test.ts:699: expected handle.debug").resume(
            "continue",
          );
        },
      },
    });
    const summary = await handle.done;
    expect(pauses).toEqual([5]);
    expect(summary.passed).toBe(1);
  }, 10000);

  test("with debug, a failing Expect stops at the failure; a stop holds off the timeout", async () => {
    const stops: { reason: string; unit: string | null; line: number; x: string | null }[] = [];
    const results: TestResult[] = [];
    let handle!: ReturnType<typeof runTests>;
    handle = runTests({
      project: withScore(),
      // Paused well past the backstop (budget + 1 s): the test still finishes.
      timeoutMs: 1_000,
      files: [
        {
          id: "t_1",
          name: "T",
          code: `import "wren-testie/testie" for Testie, Expect
Testie.test("A") {|it|
  it.test("one") {
    var x = Score.clear(1)
    Expect.value(x).toEqual(101)
  }
}
`,
        },
      ],
      onResult: (r) => results.push(r),
      debug: {
        breakpoints: new Map(),
        onPause: (pause) => {
          const frame = pause.frames.find((f) => !f.library);
          stops.push({
            reason: pause.reason,
            unit: pause.unit,
            line: pause.line,
            x: frame?.variables.find((v) => v.name === "x")?.value ?? null,
          });
          expect(
            requireFixture(handle.debug, "runner.test.ts:741: expected handle.debug").paused(),
          ).not.toBeNull();
          setTimeout(() => {
            requireFixture(handle.debug, "runner.test.ts:742: expected handle.debug").resume(
              "continue",
            );
          }, 2200);
        },
      },
    });
    await handle.done;
    expect(stops).toEqual([{ reason: "error", unit: "t_1", line: 5, x: "100" }]);
    expect(results.map((r) => [r.status, r.failure?.line])).toEqual([["fail", 5]]);
    expect(
      requireFixture(results[0].failure, "runner.test.ts:749: expected results[0].failure").message,
    ).toContain("Expected: 101");
    expect(
      requireFixture(handle.debug, "runner.test.ts:750: expected handle.debug").paused(),
    ).toBeNull();
  }, 15000);

  test("without debug a run has no debugger", () => {
    const handle = runTests({ project: withScore(), files: [], onResult: () => {} });
    expect(handle.debug).toBeNull();
    return handle.done;
  });
});

const sample = (file: string) =>
  parseProject(
    readFileSync(new URL(`../../../../apps/wrench/samples/${file}`, import.meta.url), "utf8"),
  );

describe("runTests drives the program", () => {
  test("a Wren test drives the startup form and indexes its live controls", async () => {
    const results: TestResult[] = [];
    await runTests({
      project: sample("tic-tac-toe.wrench"),
      files: [
        {
          id: "t",
          name: "T",
          code: String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
import "gui/toolkit" for Text
Testie.test("Tic-Tac-Toe") {|it|
  it.should("let X win along the top row") {
    var form = TestRun.start()
    for (cell in ["cell0", "cell3", "cell1", "cell4", "cell2"]) form.click(cell)
    var status = form["status"]
    Expect.value(status is Text).toBe(true)
    Expect.value(status.text).toEqual("X wins")
    Expect.value(form["cell0"].text).toEqual("X")
    Expect.value(form["status"]).toBe(status)
    Expect.value(form.shown).toBe(true)
  }
  it.should("start fresh each test") {
    var form = TestRun.start()
    Expect.value(form["status"].text).toEqual("X to play")
    Expect.value(TestRun.start()).toBe(form)
  }
  it.should("refuse a missing subscript, naming the form and control") {
    var form = TestRun.start()
    Expect.that { form["nope"] }.toAbortWith("Match has no control \"nope\"")
  }
  it.should("refuse a hidden control, naming it") {
    var form = TestRun.start()
    form["cell8"].visible(false)
    Expect.that { form.click("cell8") }.toAbortWith("cell8 is hidden")
  }
}
`,
        },
      ],
      onResult: (r) => results.push(r),
    }).done;
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["let X win along the top row", "pass", undefined],
      ["start fresh each test", "pass", undefined],
      ["refuse a missing subscript, naming the form and control", "pass", undefined],
      ["refuse a hidden control, naming it", "pass", undefined],
    ]);
  }, 20000);

  test("TestRun.open boots with the named form; a missing form or project problem fails the test", async () => {
    const results: TestResult[] = [];
    await runTests({
      project: sample("tic-tac-toe.wrench"),
      files: [
        {
          id: "t",
          name: "T",
          code: `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Open") {|it|
  it.test("named") {
    var form = TestRun.open("Match")
    Expect.value(form.name).toEqual("Match")
    Expect.value(TestRun.start()).toBe(form)
    Expect.value(form.app.open("Match")).toBe(form)
  }
  it.test("missing") { TestRun.open("Nope") }
}
`,
        },
      ],
      onResult: (r) => results.push(r),
    }).done;
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["named", "pass", undefined],
      ["missing", "fail", results[1]?.failure?.message],
    ]);
    expect(
      requireFixture(results[1].failure, "runner.test.ts:844: expected results[1].failure").message,
    ).toContain("no form Nope");
  }, 20000);

  test("stop() during TestRun.start() ends the booting program; the next run boots cleanly", async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<null>();
    const calls: unknown[][] = [];
    const results: TestResult[] = [];
    const output: string[] = [];
    const plain = blankProject();
    const loading = wireByName(
      replaceForm(
        plain,
        "f_1",
        setCode(
          requireFixture(plain.forms[0], "expected plain.forms[0]").doc,
          `import "gui/toolkit" for Window
import "system/scripting/apps" for Apps
class Window1 is Window {
  Window_Load() {
    Apps.tell("boot-probe", "ready", null)
    System.print("load returned")
  }
}
`,
        ),
      ),
    );
    // Both VMs use the runner's registered fake service. Reaching this call
    // proves the program's Load is suspended, regardless of boot speed.
    const create = fakeServices.createFakes;
    const factory = spyOn(fakeServices, "createFakes").mockImplementation((options) =>
      create({
        ...options,
        apps: (id, verb, args) => {
          calls.push([id, verb, args]);
          entered.resolve(undefined);
          return release.promise;
        },
      }),
    );
    const handle = runTests({
      project: loading,
      files: [
        {
          id: "t",
          name: "T",
          code: `import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Stop") {|it|
  it.test("boots") { TestRun.start() }
}
`,
        },
      ],
      onResult: (r) => results.push(r),
      onOutput: (text) => output.push(text),
    });
    try {
      await Promise.race([
        entered.promise,
        handle.done.then(() => {
          throw new Error(`run ended before Load waited: ${JSON.stringify(results)}`);
        }),
      ]);
      expect(calls).toEqual([["boot-probe", "ready", null]]);
      expect(output.join("\n")).not.toContain("load returned");
      handle.stop();
      await handle.done;
      expect(results).toEqual([]);
      expect(output.join("\n")).not.toContain("load returned");
    } finally {
      handle.stop();
      release.resolve(null);
      factory.mockRestore();
      await handle.done;
    }
    // A fresh program boots on the same page after that interrupted Load.
    const next: TestResult[] = [];
    await runTests({
      project: plain,
      files: [
        {
          id: "u",
          name: "U",
          code: `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Next") {|it| it.test("boots") { Expect.value(TestRun.start().name).toEqual("Window1") } }
`,
        },
      ],
      onResult: (r) => next.push(r),
    }).done;
    expect(next.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  }, 20000);

  test("stop() before startup begins produces no result or test VM", async () => {
    const results: TestResult[] = [];
    const vms: WrenVM[] = [];
    const handle = runTests({
      project: blankProject(),
      files: [
        {
          id: "t",
          name: "T",
          code: `import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Stop") {|it| it.test("boots") { TestRun.start() } }
`,
        },
      ],
      onVM: (vm) => vms.push(vm),
      onResult: (r) => results.push(r),
    });
    handle.stop();
    await handle.done;
    expect(vms).toEqual([]);
    expect(results).toEqual([]);
  });

  test("afterEach after a failure still sees the test's fakes; the next test starts clean", async () => {
    const { results, output } = await run(`import "wren-testie/testie" for Testie, Expect
import "system/testing" for Fake
import "system/dialog" for Dialog
Testie.test("A") {|it|
  it.afterEach { System.print("shown %(Fake.dialogs.shown)") }
  it.test("bad") {
    Dialog.alert("hello")
    Fiber.abort("bad")
  }
  it.test("clean") { Expect.value(Fake.dialogs.shown).toEqual([]) }
}
`);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(output.join("")).toBe("shown [hello]\nshown []\n");
  });

  test("mail, rooms, chat, Nostr, the shelf and sharing start fresh each test of a file", async () => {
    const { results } = await run(String.raw`import "wren-testie/testie" for Testie, Expect
import "system/mail" for Mail
import "net/rooms" for Rooms
import "net/chat" for Chat
import "system/nostr" for Nostr
import "system/packages" for Packages
import "system/sync" for Sync
import "system/sharing" for Sharing
var State = Fn.new {
  return [
    Mail.list("Drafts").count,
    Rooms.join("lobby").peers(),
    Chat.join("lounge").history().count,
    Nostr.query([{"kinds": [1]}]).count,
    Packages.packages()[0].state,
    Sync.shares()[0].paused,
    Sharing.computerName(),
    Sharing.sharedFolders,
    Sharing.fileSharing
  ]
}
var Fresh = [0, [], 0, 0, "missing", false, "Ada's Desk", ["/Shared"], true]
Testie.test("Hubs") {|it|
  it.test("change everything") {
    Expect.value(State.call()).toEqual(Fresh)
    Mail.saveDraft({"subject": "left behind"})
    Chat.join("lounge").send("hello")
    Nostr.publish({"kind": 1, "content": "hi"})
    Packages.install("omnia")
    Sync.setSharePaused("share-1", true)
    Sharing.setComputerName("Porch")
    Sharing.shareFolder("/Home/Pictures")
    Sharing.setFileSharing(false)
  }
  it.test("sees none of it") { Expect.value(State.call()).toEqual(Fresh) }
}
`);
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["change everything", "pass", undefined],
      ["sees none of it", "pass", undefined],
    ]);
  });

  test("TestRun and Fake reach the test from its own VM only, never page-wide", async () => {
    const before = testingHost();
    // A page-wide provider (another embedder's) whose fakes are told apart by
    // its clock: the run must neither use it nor replace it.
    const decoy = createFakes({ strictDialogs: false, strictHttp: false });
    decoy.clock.set(12345);
    const outside = () => ({
      fakes: decoy,
      start: () => Promise.reject(new Error("decoy")),
      open: () => Promise.reject(new Error("decoy")),
    });
    setTestingHost(null);
    const other: { rc: number; errors: string; providerDuring: unknown }[] = [];
    try {
      // While the test is parked in "probe", another VM on the page tries to
      // reach the active test.
      const { results, output } = await run(
        `import "wren-testie/testie" for Testie, Expect
import "system/testing" for Fake
Testie.test("A") {|it|
  it.test("in") {
    Fake.files.write("/Home/a.txt", "mine")
    Host.call("probe", "")
    System.print(Fake.files.read("/Home/a.txt"))
  }
}
`,
        {
          methods: {
            probe: async () => {
              for (const source of [
                `import "system/testing" for TestRun\nTestRun.start()`,
                `import "system/testing" for Fake\nSystem.print(Fake.files.read("/Home/a.txt"))`,
                `import "net/testing" for FakeNet\nSystem.print(FakeNet.chat.lines("lounge"))`,
              ]) {
                const vm = await createTestVM({ stdlib: true });
                try {
                  const rc = await vm.interpret(source);
                  await tick();
                  other.push({
                    rc,
                    errors:
                      vm
                        .errors()
                        .map((e) => e.message)
                        .join("\n") + vm.output(),
                    providerDuring: testingHost(),
                  });
                } finally {
                  await vm.dispose();
                }
              }
              return null;
            },
          },
        },
      );
      expect(results.map((r) => r.status)).toEqual(["pass"]);
      expect(output.join("")).toBe("mine\n");
      expect(other).toHaveLength(3);
      for (const o of other) {
        expect(o.rc).not.toBe(0);
        expect(o.errors).toContain("TestRun and Fake work only inside a running test.");
        expect(o.providerDuring).toBeNull();
      }
      // With a page-wide provider installed, the run still uses its own fakes.
      setTestingHost(outside);
      const second = await run(`import "wren-testie/testie" for Testie, Expect
import "system/testing" for Fake
Testie.test("A") {|it| it.test("in") { Expect.value(Fake.clock.now == 12345).toEqual(false) } }
`);
      expect(second.results.map((r) => r.status)).toEqual(["pass"]);
      expect(testingHost()).toBe(outside);
      expect(decoy.clock.now()).toBe(12345);
      setTestingHost(null);
      expect(() => currentTest()).toThrow("TestRun and Fake work only inside a running test.");
    } finally {
      setTestingHost(before);
    }
  });

  test("a second run waits for the first, told by onWaiting", async () => {
    const order: string[] = [];
    let waited = 0;
    const slow = runTests({
      project: withScore(),
      files: [
        {
          id: "a",
          name: "A",
          code: `import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("slow") { Host.call("pause", "") } }
`,
        },
      ],
      methods: {
        pause: () =>
          new Promise((resolve) =>
            setTimeout(() => {
              resolve(null);
            }, 300),
          ),
      },
      onResult: (r) => order.push(`a:${r.status}`),
    });
    const second = runTests({
      project: withScore(),
      files: [
        {
          id: "b",
          name: "B",
          code: `import "wren-testie/testie" for Testie
Testie.test("B") {|it| it.test("quick") {} }
`,
        },
      ],
      onWaiting: () => void waited++,
      onResult: (r) => order.push(`b:${r.status}`),
    });
    expect(waited).toBe(1);
    const [a, b] = await Promise.all([
      slow.done.then((x) => (order.push("a:done"), x)),
      second.done,
    ]);
    expect(order).toEqual(["a:pass", "a:done", "b:pass"]);
    expect(a).toMatchObject({ passed: 1 });
    expect(b).toMatchObject({ passed: 1 });
  });

  test("a run stopped while it waits ends at once and runs nothing", async () => {
    const order: string[] = [];
    const file = (id: string, body: string) => ({
      id,
      name: id,
      code: `import "wren-testie/testie" for Testie
Testie.test("${id}") {|it| it.test("t") { ${body} } }
`,
    });
    const slow = runTests({
      project: withScore(),
      files: [file("a", `Host.call("pause", "")`)],
      methods: {
        pause: () =>
          new Promise((resolve) =>
            setTimeout(() => {
              resolve(null);
            }, 300),
          ),
      },
      onResult: (r) => order.push(`a:${r.status}`),
    });
    const stopped = runTests({
      project: withScore(),
      files: [file("b", "")],
      onResult: (r) => order.push(`b:${r.status}`),
    });
    const after = runTests({
      project: withScore(),
      files: [file("c", "")],
      onResult: (r) => order.push(`c:${r.status}`),
    });
    stopped.stop();
    expect(await stopped.done).toMatchObject({ passed: 0, failed: 0 });
    order.push("b:done");
    await Promise.all([slow.done, after.done]);
    expect(order).toEqual(["b:done", "a:pass", "c:pass"]);
  });
});

/** Window1 with four buttons and a label, each button reaching one desktop
 *  service the fakes stand in for. */
function servicesProject(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [name, y] of [
    ["save", 10],
    ["fetch", 40],
    ["stamp", 70],
    ["ask", 100],
  ] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 100, y: 10, width: 200, height: 24 },
    name: "label",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "system/dialog" for Dialog
import "system/files" for Files
import "net/http" for Http
import "std/time" for Date
class Window1 is Window {
  save_Click() {
    if (Dialog.confirm("Save changes?")) Files.writeText("/Home/list.json", "[]")
  }
  fetch_Click() { label.text = Http.fetch("https://api/x").text() }
  stamp_Click() { label.text = "%(Date.now().year)" }
  ask_Click() {
    Dialog.confirm("Really?")
    Http.fetch("https://api/other")
  }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

async function runWren(
  project: ProjectDoc,
  code: string,
  extra: Partial<Parameters<typeof runTests>[0]> = {},
): Promise<TestResult[]> {
  const results: TestResult[] = [];
  await runTests({
    project,
    files: [{ id: "t", name: "T", code }],
    onResult: (r) => results.push(r),
    ...extra,
  }).done;
  return results;
}

test("the fakes drive the program; TestRun.start after close boots a fresh one", async () => {
  const results = await runWren(
    servicesProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Fakes") {|it|
  it.should("answer, store, respond and tell the time") {
    Fake.dialogs.answer("Save", true)
    var f = TestRun.start()
    f.click("save")
    Expect.value(Fake.dialogs.shown).toEqual(["Save changes?"])
    Expect.value(Fake.files.read("/Home/list.json")).toEqual("[]")
    f.close()
    var g = TestRun.start()
    Expect.value(g.shown).toBe(true)
    Expect.value(g == f).toBe(false)
    Fake.http.respond("https://api/x", "pong")
    g.click("fetch")
    Expect.value(g["label"].text).toEqual("pong")
    Expect.value(Fake.http.requests).toEqual(["https://api/x"])
    Fake.clock.set(10000000000)
    g.click("stamp")
    Expect.value(g["label"].text).toEqual("1970")
  }
  it.should("start the next test with fresh fakes") {
    Expect.value(Fake.dialogs.shown).toEqual([])
    Expect.value(Fake.files.exists("/Home/list.json")).toBe(false)
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["answer, store, respond and tell the time", "pass", undefined],
    ["start the next test with fresh fakes", "pass", undefined],
  ]);
}, 20000);

test("an unanswered dialog and an unstubbed request fail the test, naming them", async () => {
  const results = await runWren(
    servicesProject(),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun, Fake
Testie.test("Refusals") {|it|
  it.should("refuse the dialog") { TestRun.start().click("ask") }
  it.should("refuse the request") {
    Fake.dialogs.answer("Really?", true)
    TestRun.start().click("ask")
  }
}
`,
  );
  expect(results.map((r) => r.status)).toEqual(["fail", "fail"]);
  expect(results[0].failure?.message).toContain('no answer was queued for the dialog "Really?"');
  expect(results[1].failure?.message).toContain("no response was stubbed for https://api/other");
}, 20000);

test("a code-built window is a TestWindow without named controls; no window refuses", async () => {
  const windowed = setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "gui/toolkit" for Window, Box
class Main {
  static run() { Window.new().title("Clock").setBodySize(200, 80).children([Box.new()]).show() }
}
`,
  );
  const shown = await runWren(
    windowed,
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Snapshot
Testie.test("Main") {|it|
  it.should("expose the window") {
    var form = TestRun.start()
    Expect.value(form.shown).toBe(true)
    Expect.value(form.name).toEqual("Clock")
    form.press("Escape")
    form.advance(100)
    Expect.that { form["entry"] }.toAbortWith("A window built in code has no named controls; use its widgets' own API.")
    Expect.that { form.paint("canvas1") }.toAbortWith("A window built in code has no named controls; use its widgets' own API.")
    Expect.that { Snapshot.of(form).matches("clock") }.toAbortWith("A window built in code cannot be snapshotted; snapshot its Canvas.")
    form.close()
    Expect.value(form.shown).toBe(false)
    Expect.that { form.press("Escape") }.toAbortWith("press Escape: Clock has closed")
  }
}
`,
  );
  expect(shown.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  const silent = setModuleCode(codeOnlyProject(), "m_main", "class Main {\n  static run() {}\n}\n");
  const none = await runWren(
    silent,
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Main") {|it| it.should("refuse") { TestRun.start() } }
`,
  );
  expect(none[0].failure?.message).toContain("TestRun.start(): the program showed no window.");
}, 20000);

test("a closed program's timers stop at once: advance after close fires nothing", async () => {
  const p = blankProject();
  const doc = setCode(
    p.forms[0].doc,
    `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/files" for Files
class Window1 is Window {
  Window_Load() { Timers.every(100) { Files.writeText("/Home/tick.txt", "x") } }
}
`,
  );
  const results = await runWren(
    wireByName(replaceForm(p, "f_1", doc)),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Closed") {|it|
  it.should("tick while open") {
    TestRun.start().advance(100)
    Expect.value(Fake.files.exists("/Home/tick.txt")).toBe(true)
  }
  it.should("not tick once closed") {
    var f = TestRun.start()
    f.close()
    Fake.clock.advance(500)
    Expect.value(Fake.files.exists("/Home/tick.txt")).toBe(false)
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["tick while open", "pass", undefined],
    ["not tick once closed", "pass", undefined],
  ]);
}, 20000);

test("a code-built window hears press at its root; it ends with the form whose code showed it", async () => {
  const p = blankProject();
  const doc = setCode(
    p.forms[0].doc,
    `import "gui/toolkit" for Window, Box
import "system/files" for Files
class Window1 is Window {
  Window_Load() {
    Window.new().title("Side").setBodySize(100, 60).children([Box.new()])
      .onKeyStroke {|e| Files.writeText("/Home/key.txt", "%(e.kind) %(e.key)") }
      .show()
  }
}
`,
  );
  const results = await runWren(
    wireByName(replaceForm(p, "f_1", doc)),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Mixed") {|it|
  // What a form's code starts ends with it (its Load is the form's own
  // block): the window closes with the form, and the program ends.
  it.should("end the program, window and all, once its form closes") {
    var f = TestRun.start()
    f.close()
    Expect.value(Object.same(TestRun.start(), f)).toBe(false)
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  const windowed = setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "gui/toolkit" for Window, Box
import "system/files" for Files
class Main {
  static run() {
    Window.new().title("Keys").setBodySize(100, 60).children([Box.new()])
      .onKeyStroke {|e| Files.writeText("/Home/key.txt", "%(e.kind) %(e.key)") }
      .show()
  }
}
`,
  );
  const pressed = await runWren(
    windowed,
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Keys") {|it|
  it.should("hear the key") {
    TestRun.start().press("Escape")
    Expect.value(Fake.files.read("/Home/key.txt")).toEqual("up Escape")
  }
}
`,
  );
  expect(pressed.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
}, 20000);

test("a hidden form that is still loaded keeps its program and timers running", async () => {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    name: "hide",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/files" for Files
class Window1 is Window {
  Window_Load() { Timers.every(100) { Files.writeText("/Home/tick.txt", "x") } }
  hide_Click() { this.hide() }
}
`,
  );
  const results = await runWren(
    wireByName(replaceForm(p, "f_1", doc)),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Hidden") {|it|
  it.should("keep running") {
    var f = TestRun.start()
    f.click("hide")
    Expect.value(f.shown).toBe(false)
    Fake.clock.advance(500)
    Expect.value(Fake.files.exists("/Home/tick.txt")).toBe(true)
    Expect.value(TestRun.start()).toBe(f)
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
}, 20000);

/** Window1 with a `hide` button that hides the form, a `boom` button whose
 *  timer aborts, and a 100 ms `every` that counts into a file. */
function drivenProject(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [name, y] of [
    ["hide", 10],
    ["boom", 40],
  ] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/files" for Files
class Window1 is Window {
  Window_Load() {
    __ticks = 0
    Timers.every(100) {
      __ticks = __ticks + 1
      Files.writeText("/Home/ticks.txt", "%(__ticks)")
    }
  }
  hide_Click() { this.hide() }
  boom_Click() { Timers.after(10) { Fiber.abort("kaboom") } }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("driving a control on a hidden form, or after the program ended, fails naming it", async () => {
  const results = await runWren(
    drivenProject(),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Unreachable") {|it|
  it.should("refuse a hidden form") {
    var f = TestRun.start()
    f.click("hide")
    f.click("hide")
  }
  it.should("refuse a press on a hidden form") {
    var f = TestRun.start()
    f.click("hide")
    f.press("Enter")
  }
  it.should("refuse an ended program") {
    var f = TestRun.start()
    f.close()
    f.click("hide")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["refuse a hidden form", "fail", "hide is hidden: Window1 is not shown"],
    ["refuse a press on a hidden form", "fail", "press Enter: Window1 is not shown"],
    ["refuse an ended program", "fail", "hide cannot be reached: Window1 has closed"],
  ]);
}, 20000);

test("a timer's runtime error fails Fake.clock.advance as it fails form.advance", async () => {
  const results = await runWren(
    drivenProject(),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun, Fake
Testie.test("Errors") {|it|
  it.should("fail form.advance") {
    var f = TestRun.start()
    f.click("boom")
    f.advance(50)
  }
  it.should("fail Fake.clock.advance") {
    var f = TestRun.start()
    f.click("boom")
    Fake.clock.advance(50)
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["fail form.advance", "fail", "advance 50 failed: kaboom"],
    ["fail Fake.clock.advance", "fail", "advance 50 failed: kaboom"],
  ]);
}, 20000);

test("Fake.clock.set far ahead re-bases the timers: no catching up", async () => {
  const results = await runWren(
    drivenProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Set") {|it|
  it.should("fire once per interval from the new now") {
    var f = TestRun.start()
    Fake.clock.set(Fake.clock.now + 365 * 24 * 3600 * 1000)
    f.advance(99)
    Expect.value(Fake.files.exists("/Home/ticks.txt")).toBe(false)
    f.advance(1)
    Expect.value(Fake.files.read("/Home/ticks.txt")).toEqual("1")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["fire once per interval from the new now", "pass", undefined],
  ]);
}, 20000);

test("a form test's result carries the program's output too", async () => {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    name: "go",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
class Window1 is Window {
  go_Click() { System.print("clicked") }
}
`,
  );
  const results = await runWren(
    wireByName(replaceForm(p, "f_1", doc)),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Go") {|it|
  it.should("print from both") {
    var f = TestRun.start()
    System.print("before")
    f.click("go")
    System.print("after")
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  expect(results[0].output).toEqual([
    { source: "test", text: "before" },
    { source: "program", text: "clicked" },
    { source: "test", text: "after" },
  ]);
}, 20000);

test("driving a control inside a hidden or disabled container fails naming both", async () => {
  let doc = drivenProject().forms[0].doc;
  const box = addControl(doc, "Box", {
    rect: { x: 100, y: 10, width: 120, height: 80 },
    name: "panel",
  });
  doc = addControl(box.doc, "Button", {
    rect: { x: 4, y: 4, width: 60, height: 24 },
    name: "inner",
    parent: box.control.id,
  }).doc;
  const results = await runWren(
    wireByName(replaceForm(drivenProject(), "f_1", doc)),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Containers") {|it|
  it.should("refuse a control in a hidden container") {
    var f = TestRun.start()
    f["panel"].visible(false)
    f.click("inner")
  }
  it.should("refuse a control in a disabled container") {
    var f = TestRun.start()
    f["panel"].enabled(false)
    f.click("inner")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["refuse a control in a hidden container", "fail", "inner is hidden: panel is hidden"],
    ["refuse a control in a disabled container", "fail", "inner is disabled: panel is disabled"],
  ]);
}, 20000);

// test-painter.test.ts's GAME form: a 200×100 Canvas `canvas1` whose Paint
// draws one rectangle and its size (duplicated: importing a test file would
// run its tests here too).
const PAINT_GAME = `import "gui/toolkit" for Window
import "gui/drawing" for Paint
import "std/color" for Color
class Window1 is Window {
  Window_Load() { _x = 10 }
  canvas1_Paint(e) {
    var p = e.painter
    p.clear(Color.window)
    p.save()
    p.translate(1, 2)
    p.drawRect(_x, 20, 8, 8, Paint.new().color(Color.accent))
    p.restore()
    p.drawText("size %(p.width)x%(p.height)", 4, 90, Paint.new())
  }
}
`;

test("TestWindow.paint: what a Canvas drew on the worker program VM, as queries and pixels", async () => {
  const p = blankProject();
  const placed = addControl(p.forms[0].doc, "Canvas", {
    rect: { x: 0, y: 0, width: 200, height: 100 },
    id: "c_1",
  });
  const results = await runWren(
    wireByName(replaceForm(p, "f_1", setCode(placed.doc, PAINT_GAME))),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Paint") {|it|
  it.should("read the frame") {
    var f = TestRun.start().paint("canvas1")
    Expect.value(f.rects.count).toEqual(1)
    Expect.value(f.rects[0].x).toEqual(10)
    Expect.value(f.rects[0].color).toEqual("accent")
    Expect.value(f.textAt(5, 88)).toEqual("size 200x100")
    Expect.value(f.textAt(5, 95)).toEqual(null)
    Expect.value(f.size.width).toEqual(200)
    Expect.value(f.commands[0]["op"]).toEqual("clear")
    var px = f.pixel(0, 0)
    Expect.value(px.count).toEqual(4)
    Expect.value(px[3]).toEqual(255)
  }
  it.should("refuse a pixel outside the frame") {
    TestRun.start().paint("canvas1").pixel(200, 0)
  }
  it.should("refuse a control that is not a Canvas") {
    TestRun.start().paint("nope")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["read the frame", "pass", undefined],
    ["refuse a pixel outside the frame", "fail", "pixel(200, 0) is outside the 200×100 frame"],
    ["refuse a control that is not a Canvas", "fail", 'Window1 has no control "nope"'],
  ]);
}, 30000);

// Picture snapshots against an in-memory store: new on the first run, a
// pass on the second, and a changed drawing fails with the different entry
// (nothing written). The whole form includes its Shape.
test("Snapshot.of(…).matches: new, then pass, then different; a form snapshot draws its Shape", async () => {
  const map = new Map<string, Uint8Array>();
  const snapshots: SnapshotStore = {
    read: (name) => fixturePromise(() => map.get(name) ?? null),
    write: (name, png) => fixturePromise(() => void map.set(name, png)),
  };
  const game = (x: number) => {
    const p = blankProject();
    let doc = addControl(p.forms[0].doc, "Canvas", {
      rect: { x: 0, y: 0, width: 200, height: 100 },
      id: "c_1",
    }).doc;
    doc = addControl(doc, "Shape", {
      rect: { x: 220, y: 10, width: 30, height: 30 },
      id: "c_2",
    }).doc;
    return wireByName(
      replaceForm(p, "f_1", setCode(doc, PAINT_GAME.replace("_x = 10", `_x = ${String(x)}`))),
    );
  };
  const tests = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Snapshot
Testie.test("Board") {|it|
  it.should("look the same") {
    Snapshot.of(TestRun.start().paint("canvas1")).matches("empty board")
  }
  it.should("show the whole form") {
    Snapshot.of(TestRun.start()).matches("form")
  }
}
`;
  const first = await runWren(game(10), tests, { snapshots });
  expect(first.map((r) => [r.status, r.snapshots?.map((x) => [x.name, x.status])])).toEqual([
    ["new-snapshot", [["empty board", "new"]]],
    ["new-snapshot", [["form", "new"]]],
  ]);
  expect([...map.keys()]).toEqual(["empty board", "form"]);
  const board = requireFixture(
    first[0].snapshots,
    "runner.test.ts:1685: expected first[0].snapshots",
  )[0];
  expect([board.actual.width, board.actual.height]).toEqual([200, 100]);
  expect(board.expected).toBeNull();
  expect(map.get("empty board")).toEqual(board.actual.png);
  // The form: its designed size, the window colour where nothing draws, and
  // the Shape's outline at its place.
  const form = requireFixture(
    first[1].snapshots,
    "runner.test.ts:1691: expected first[1].snapshots",
  )[0].actual;
  const px = (x: number, y: number) => [
    ...form.rgba.subarray((y * form.width + x) * 4, (y * form.width + x) * 4 + 4),
  ];
  const window = [...themePalette("light").window.rgb, 255];
  expect(px(form.width - 1, form.height - 1)).toEqual(window);
  expect(px(220, 25)).not.toEqual(window);
  expect(px(235, 25)).toEqual(window);
  // The board's rectangle (accent) at 1 + 10, 2 + 20.
  expect(px(13, 24)).toEqual([...themePalette("light").accent.rgb, 255]);

  const second = await runWren(game(10), tests, { snapshots });
  expect(second.map((r) => [r.status, r.snapshots])).toEqual([
    ["pass", undefined],
    ["pass", undefined],
  ]);

  const stored = new Map(map);
  const third = await runWren(game(11), tests, { snapshots });
  expect(third.map((r) => r.status)).toEqual(["fail", "fail"]);
  const entry = requireFixture(
    third[0].snapshots,
    "runner.test.ts:1711: expected third[0].snapshots",
  )[0];
  expect(entry.status).toBe("different");
  expect(entry.differing).toBeGreaterThan(0);
  expect(entry.expected?.png).toEqual(stored.get("empty board"));
  expect(entry.diff).toMatchObject({ width: 200, height: 100 });
  expect(third[0].failure?.message).toBe(
    `Snapshot "empty board" differs (${String(entry.differing)} pixels) — review it in the Tests panel.`,
  );
  expect(map).toEqual(stored);
}, 60000);

test("Snapshot needs a store and a file name; a size change says both sizes", async () => {
  const p = blankProject();
  const placed = addControl(p.forms[0].doc, "Canvas", {
    rect: { x: 0, y: 0, width: 200, height: 100 },
    id: "c_1",
  });
  const project = wireByName(replaceForm(p, "f_1", setCode(placed.doc, PAINT_GAME)));
  const code = String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun, Snapshot
Testie.test("S") {|it|
  it.should("keep it") { Snapshot.of(TestRun.start().paint("canvas1")).matches("board") }
  it.should("name a file") { Snapshot.of(TestRun.start().paint("canvas1")).matches("a/b") }
}
`;
  const none = await runWren(project, code);
  expect(none.map((r) => r.failure?.message)).toEqual([
    "Snapshots need a project to keep them in.",
    "Snapshots need a project to keep them in.",
  ]);
  // A stored picture of another size.
  const raster = createRasterizer();
  const small = await raster.encodePng({ width: 2, height: 2, rgba: new Uint8Array(16) });
  raster.dispose();
  const map = new Map([["board", small]]);
  const sized = await runWren(project, code, {
    snapshots: {
      read: (name) => fixturePromise(() => map.get(name) ?? null),
      write: (name, png) => fixturePromise(() => void map.set(name, png)),
    },
  });
  expect(sized.map((r) => r.failure?.message)).toEqual([
    'Snapshot "board" is 200×100, expected 2×2 — review it in the Tests panel.',
    'Snapshot names are file names: "a/b" is not one.',
  ]);
  expect(sized[0].snapshots?.[0]).toMatchObject({ status: "different", differing: 0, diff: null });
}, 30000);

/** Window1 that follows the mailbox and what the desktop shares, and reads
 *  the packages, synced folders and computer name when asked. */
function networkedProject(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [name, y] of [
    ["refresh", 10],
    ["send", 40],
  ] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  for (const [name, y] of [
    ["inbox", 10],
    ["shared", 40],
    ["sharing", 70],
    ["shelf", 100],
  ] as const)
    doc = addControl(doc, "Text", { rect: { x: 100, y, width: 300, height: 24 }, name }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "system/mail" for Mail
import "system/sharing" for Sharing
import "system/packages" for Packages
import "system/sync" for Sync
class Window1 is Window {
  Window_Load() {
    Mail.watch {|change|
      if (change.kind == "received") {
        if (change.item.envelope.subject == "boom") Fiber.abort("the watch broke")
        inbox.text = "%(change.item.envelope.fromName): %(change.item.envelope.subject)"
      }
    }
    Sharing.onSharedFoldersChange {|e| shared.text = e.value.join(",") }
    Sharing.onFileSharingChange {|e| sharing.text = e.value ? "on" : "off" }
  }
  refresh_Click() {
    var p = Packages.packages()[0]
    var s = Sync.shares()
    shelf.text = "%(p.id) %(p.state) %(s.count) %(s[-1].paused) %(Sharing.computerName())"
  }
  send_Click() { Mail.send({"to": "${"cd".repeat(32)}", "subject": "Re: Lunch"}) }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("Fake.mail, Fake.shelf and Fake.sharing drive the program; each test starts fresh", async () => {
  const results = await runWren(
    networkedProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Networked") {|it|
  it.should("deliver mail, change the shelf and what is shared") {
    Fake.shelf.setPackageState("omnia", "current")
    Fake.shelf.createShare("Photos", "/Home/Photos")
    Fake.shelf.setSharePaused("share-2", true)
    Fake.sharing.setComputerName("Porch")
    var form = TestRun.start()
    form.click("refresh")
    Expect.value(form["shelf"].text).toEqual("omnia current 2 true Porch")

    var letter = Fake.mail.receive({"fromName": "Grace", "subject": "Lunch?"})
    Expect.value(form["inbox"].text).toEqual("Grace: Lunch?")
    Expect.value(Fake.mail.list("Inbox")[0].id).toEqual(letter.id)

    form.click("send")
    Expect.value(Fake.mail.sent.map {|m| m.envelope.subject }.toList).toEqual(["Re: Lunch"])

    Fake.sharing.shareFolder("/Home/Photos")
    Expect.value(form["shared"].text).toEqual("/Shared,/Photos")
    Fake.sharing.unshareFolder("/Shared")
    Expect.value(form["shared"].text).toEqual("/Photos")
    Fake.sharing.setFileSharing(false)
    Expect.value(form["sharing"].text).toEqual("off")
  }
  it.should("start the next test with a fresh mailbox, shelf and sharing") {
    Expect.value(Fake.mail.list("Inbox")).toEqual([])
    Expect.value(Fake.mail.sent).toEqual([])
    Expect.value(Fake.sharing.sharedFolders).toEqual(["/Shared"])
    Expect.value(Fake.sharing.fileSharing).toBe(true)
    var form = TestRun.start()
    form.click("refresh")
    Expect.value(form["shelf"].text).toEqual("omnia missing 1 false Ada's Desk")
  }
  it.should("fail receive when the program's watch fails") {
    TestRun.start()
    Expect.that { Fake.mail.receive({"subject": "boom"}) }.toAbortWith("Fake.mail.receive failed: the watch broke")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["deliver mail, change the shelf and what is shared", "pass", undefined],
    ["start the next test with a fresh mailbox, shelf and sharing", "pass", undefined],
    ["fail receive when the program's watch fails", "pass", undefined],
  ]);
}, 20000);

test("a handler a finished test registered stays silent in the next test", async () => {
  // The test VM's own blocks run once the test's fiber gives the VM back, so
  // each test reads what the one before it heard.
  const results = await runWren(
    networkedProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
import "system/mail" for Mail
import "system/sharing" for Sharing
class Heard {
  static count { __count || 0 }
  static count=(n) { __count = n }
}
Testie.test("Handlers") {|it|
  it.should("register and change things") {
    Mail.watch {|change| Heard.count = Heard.count + 1 }
    Sharing.onSharedFoldersChange {|e| Heard.count = Heard.count + 1 }
    Fake.mail.receive({"subject": "one"})
    Fake.sharing.shareFolder("/Home/Photos")
  }
  it.should("have heard them, then change things again") {
    Expect.value(Heard.count).toEqual(2)
    Fake.mail.receive({"subject": "two"})
    Fake.sharing.shareFolder("/Home/Music")
    var form = TestRun.start()
    Fake.mail.receive({"fromName": "Grace", "subject": "three"})
    Expect.value(form["inbox"].text).toEqual("Grace: three")
  }
  it.should("not have heard the second test's changes") {
    Expect.value(Heard.count).toEqual(2)
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["register and change things", "pass", undefined],
    ["have heard them, then change things again", "pass", undefined],
    ["not have heard the second test's changes", "pass", undefined],
  ]);
}, 20000);

/** Window1 in a YoreNet room, a chat room and (when asked) a YoreLink
 *  session, showing what it hears. */
function netProject(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [name, y] of [
    ["host", 10],
    ["join", 40],
    ["mark", 70],
    ["post", 100],
    ["cheat", 130],
  ] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  for (const [name, y] of [
    ["peers", 10],
    ["heard", 40],
    ["said", 70],
    ["members", 100],
    ["topic", 130],
    ["board", 160],
  ] as const)
    doc = addControl(doc, "Text", { rect: { x: 100, y, width: 300, height: 24 }, name }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "net/rooms" for Rooms
import "net/chat" for Chat
import "net/yorelink" for YoreLink
import "net/testing" for FakeNet
import "system/files" for Files
class Window1 is Window {
  Window_Load() {
    _room = Rooms.join("lounge")
    _room.onJoin {|e| peers.text = _room.peers().join(",") }
    _room.onLeave {|e| peers.text = _room.peers().join(",") }
    var ch = _room.channel("chat")
    ch.onMessage {|e|
      if (e.data["text"] == "boom") Fiber.abort("the room broke")
      heard.text = "%(e.from): %(e.data["text"])"
      ch.send({"text": "got %(e.data["text"])"}, e.from)
    }
    // A room message the program answers on the other hubs.
    _room.channel("relay").onMessage {|e|
      _chat.send("relayed %(e.data)")
      if (_session != null) _session.map("board").set("relay", e.data)
    }
    _chat = Chat.join("#Lounge")
    _chat.onMessage {|line|
      if (line.text == "boom") Fiber.abort("the chat broke")
      said.text = "%(line.screenName): %(line.text)"
    }
    _chat.onMembersChange {|e| members.text = _chat.members().map {|m| m.screenName }.join(",") }
    _chat.onTopic {|e| topic.text = e.text }
  }
  follow_(session) {
    _session = session
    _session.map("board").onChange {|e|
      if (e.value == "boom") Fiber.abort("the board broke")
      board.text = "%(e.key)=%(e.value)"
    }
  }
  host_Click() { follow_(YoreLink.host({"name": "Board"})) }
  join_Click() { follow_(YoreLink.join(Files.readText("/Home/invite.txt"))) }
  mark_Click() { _session.map("board").set("5", "O") }
  post_Click() { _chat.send("hi from Ada") }
  cheat_Click() { said.text = Fiber.new { FakeNet.chat.lines("lounge") }.try() }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("FakeNet's rooms, chat and sessions drive the program; each test starts fresh", async () => {
  const results = await runWren(
    netProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
import "net/testing" for FakeNet
Testie.test("Net") {|it|
  it.should("act as other peers in the program's room") {
    var form = TestRun.start()
    var bob = FakeNet.rooms.join("lounge", "bob")
    Expect.value(form["peers"].text).toEqual("bob")
    Expect.value(bob.peers()).toEqual(["me"])
    FakeNet.rooms.join("lounge", "bob")
    Expect.value(form["peers"].text).toEqual("bob")
    bob.send("chat", {"text": "hi"})
    Expect.value(form["heard"].text).toEqual("bob: hi")
    var sent = FakeNet.rooms.sent
    Expect.value(sent.count).toEqual(1)
    Expect.value([sent[0].room, sent[0].channel, sent[0].from, sent[0].to]).toEqual(["lounge", "chat", "me", "bob"])
    Expect.value(sent[0].data["text"]).toEqual("got hi")
    var eve = FakeNet.rooms.join("lounge", "eve")
    Expect.value(form["peers"].text).toEqual("bob,eve")
    eve.send("chat", {"text": "psst"}, "bob")
    Expect.value(form["heard"].text).toEqual("bob: hi")
    bob.leave()
    Expect.value(form["peers"].text).toEqual("eve")
    Expect.that { eve.send("chat", {"text": "boom"}) }.toAbortWith("FakeRoomPeer.send failed: the room broke")
  }
  it.should("act as other people in the program's chat room") {
    var form = TestRun.start()
    var grace = FakeNet.chat.join("lounge", "Grace")
    Expect.value(form["members"].text).toEqual("Grace")
    Expect.value(FakeNet.chat.members("lounge").map {|m| m.screenName }.toList).toEqual(["Ada", "Grace"])
    grace.send("hello")
    Expect.value(form["said"].text).toEqual("Grace: hello")
    form.click("post")
    var lines = FakeNet.chat.lines("lounge")
    Expect.value(lines.map {|l| "%(l.screenName) %(l.fromSelf)" }.toList).toEqual(["Grace false", "Ada true"])
    grace.setTopic("Tea at four")
    Expect.value(form["topic"].text).toEqual("Tea at four")
    Expect.value(FakeNet.chat.topic("lounge")).toEqual("Tea at four")
    Expect.that { grace.send("boom") }.toAbortWith("FakeChatMember.send failed: the chat broke")
    grace.leave()
    Expect.value(form["members"].text).toEqual("")
  }
  it.should("join the program's session and host one it joins") {
    var form = TestRun.start()
    form.click("host")
    Expect.value(FakeNet.sessions.invites.count).toEqual(1)
    var linus = FakeNet.sessions.join(FakeNet.sessions.invites[0], "Linus")
    Expect.value(linus.canEdit).toBe(true)
    linus.map("board").set("4", "X")
    FakeNet.sessions.sync()
    Expect.value(form["board"].text).toEqual("4=X")
    form.click("mark")
    Expect.value(linus.map("board").get("5")).toEqual("O")
    linus.map("board").set("6", "boom")
    Expect.that { FakeNet.sessions.sync() }.toAbortWith("FakeNet.sessions.sync failed: the board broke")

    var grace = FakeNet.sessions.host("Grace", {"name": "Chess"})
    Fake.files.write("/Home/invite.txt", grace.invite)
    form.click("join")
    grace.map("board").set("1", "K")
    FakeNet.sessions.sync()
    Expect.value(form["board"].text).toEqual("1=K")
  }
  it.should("wait for what the program answers on the other hubs") {
    var form = TestRun.start()
    form.click("host")
    var linus = FakeNet.sessions.join(FakeNet.sessions.invites[0], "Linus")
    FakeNet.rooms.join("lounge", "bob").send("relay", "ping")
    Expect.value(form["said"].text).toEqual("Ada: relayed ping")
    Expect.value(linus.map("board").get("relay")).toEqual("ping")
  }
  it.should("refuse FakeNet to the program under test") {
    var form = TestRun.start()
    form.click("cheat")
    Expect.value(form["said"].text).toEqual("FakeNet.chat is not available in a test run")
  }
  it.should("start the next test with an empty network") {
    Expect.value(FakeNet.rooms.sent).toEqual([])
    Expect.value(FakeNet.chat.lines("lounge")).toEqual([])
    Expect.value(FakeNet.chat.members("lounge")).toEqual([])
    Expect.value(FakeNet.sessions.invites).toEqual([])
    var bob = FakeNet.rooms.join("lounge", "bob")
    Expect.value(bob.peers()).toEqual([])
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["act as other peers in the program's room", "pass", undefined],
    ["act as other people in the program's chat room", "pass", undefined],
    ["join the program's session and host one it joins", "pass", undefined],
    ["wait for what the program answers on the other hubs", "pass", undefined],
    ["refuse FakeNet to the program under test", "pass", undefined],
    ["start the next test with an empty network", "pass", undefined],
  ]);
}, 30000);

/** Window1 that answers every message in its room by sending it to itself
 *  again: it never stops talking. */
function chattyProject(): ProjectDoc {
  const p = blankProject();
  const doc = setCode(
    p.forms[0].doc,
    `import "gui/toolkit" for Window
import "net/rooms" for Rooms
class Window1 is Window {
  Window_Load() {
    var room = Rooms.join("echo")
    var ch = room.channel("ping")
    ch.onMessage {|e| ch.send(e.data, room.peerId) }
  }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("a program that never stops talking fails the driver call instead of returning unsettled", async () => {
  const results = await runWren(
    chattyProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
import "net/testing" for FakeNet
Testie.test("Echo") {|it|
  it.should("give up loudly") {
    TestRun.start()
    var bob = FakeNet.rooms.join("echo", "bob")
    Expect.that { bob.send("ping", 1) }.toAbortWith("FakeRoomPeer.send did not settle: still delivering after 16 rounds")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["give up loudly", "pass", undefined],
  ]);
}, 30000);

test("a FakeNet peer or member kept past its test aborts", async () => {
  const results = await runWren(
    netProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "net/testing" for FakeNet
class Kept {
  static peer { __peer }
  static peer=(p) { __peer = p }
  static member { __member }
  static member=(m) { __member = m }
}
Testie.test("Stale") {|it|
  it.should("keep them") {
    Kept.peer = FakeNet.rooms.join("lounge", "bob")
    Kept.member = FakeNet.chat.join("lounge", "Grace")
  }
  it.should("refuse them in the next test") {
    Expect.value(Kept.peer.joined).toBe(false)
    Expect.that { Kept.peer.send("chat", "hi") }.toAbortWith("FakeRoomPeer \"bob\" belongs to a test that has ended.")
    Expect.that { Kept.member.send("hi") }.toAbortWith("FakeChatMember \"Grace\" belongs to a test that has ended.")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["keep them", "pass", undefined],
    ["refuse them in the next test", "pass", undefined],
  ]);
}, 20000);

test("a room or chat handler a finished test registered stays silent in the next test", async () => {
  const results = await runWren(
    netProject(),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "net/testing" for FakeNet
import "net/rooms" for Rooms
import "net/chat" for Chat
class Heard {
  static count { __count || 0 }
  static count=(n) { __count = n }
}
Testie.test("Handlers") {|it|
  it.should("register and hear") {
    Rooms.join("lounge").channel("chat").onMessage {|e| Heard.count = Heard.count + 1 }
    Chat.join("lounge").onMessage {|line| Heard.count = Heard.count + 1 }
    FakeNet.rooms.join("lounge", "bob").send("chat", {"text": "one"})
    FakeNet.chat.join("lounge", "Grace").send("one")
  }
  it.should("have heard them, then send again") {
    Expect.value(Heard.count).toEqual(2)
    FakeNet.rooms.join("lounge", "bob").send("chat", {"text": "two"})
    FakeNet.chat.join("lounge", "Grace").send("two")
  }
  it.should("not have heard the second test's") {
    Expect.value(Heard.count).toEqual(2)
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["register and hear", "pass", undefined],
    ["have heard them, then send again", "pass", undefined],
    ["not have heard the second test's", "pass", undefined],
  ]);
}, 20000);

/** A terminal project whose Main.run() is `code`'s (Terminal imported). */
function terminalOf(code: string): ProjectDoc {
  return setModuleCode(
    terminalProject(),
    "m_main",
    `import "system/terminal" for Terminal\n${code}`,
  );
}

const ECHO = `import "std/timers" for Timers
class Main {
  static run() {
    if (Terminal.args().count > 0) System.print("args: %(Terminal.args().join(","))")
    while (true) {
      Terminal.write("> ")
      var line = Terminal.readLine()
      if (line == null || line == "quit") break
      if (line == "boom") Fiber.abort("boom!")
      if (line == "tick") Timers.every(100) { System.print("tick") }
      System.print("echo: %(line)")
    }
    System.print("bye")
  }
}
`;

test("a terminal program: TestRun.terminal types lines into it and reads what it wrote", async () => {
  const results = await runWren(
    terminalOf(ECHO),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Echo") {|it|
  it.should("prompt, answer and end") {
    Expect.value(Fake.terminal.ended).toBe(false)
    var term = TestRun.terminal()
    Expect.value(term).toBe(Fake.terminal)
    Expect.value(TestRun.terminal()).toBe(term)
    Expect.value(term.waiting).toBe(true)
    Expect.value(term.output).toEqual("> ")
    Expect.value(term.exitCode).toBe(null)
    term.type("hi")
    Expect.value(term.output).toEqual("> echo: hi\n> ")
    term.type("quit")
    Expect.value(term.waiting).toBe(false)
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(0)
    Expect.value(term.error).toBe(null)
    Expect.value(term.output.endsWith("> bye\n")).toBe(true)
    Expect.that { term.type("again") }.toAbortWith("Fake.terminal.type: the program has ended.")
  }
  it.should("start with its arguments, fresh each test") {
    Expect.value(Fake.terminal.args).toEqual([])
    Expect.value(Fake.terminal.output).toEqual("")
    Expect.that { Fake.terminal.type("x") }.toAbortWith("Fake.terminal.type: the program has not started; call TestRun.terminal() first.")
    Fake.terminal.setArgs(["a", "b"])
    var term = TestRun.terminal()
    Expect.value(term.output).toEqual("args: a,b\n> ")
    Expect.that { term.setArgs([]) }.toAbortWith("Fake.terminal.setArgs: the program has already started; set its arguments before TestRun.terminal().")
    Expect.that { term.type("a\nb") }.toAbortWith("Fake.terminal.type: type one line at a time; a line has no line break.")
  }
  it.should("end at the end of input") {
    var term = TestRun.terminal()
    term.close()
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(0)
    Expect.value(term.output).toEqual("> bye\n")
  }
  it.should("end with exit code 1 when it fails") {
    var term = TestRun.terminal()
    term.type("boom")
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(1)
    Expect.value(term.error).toEqual("boom!")
  }
  it.should("run its timers while it waits for input") {
    var term = TestRun.terminal()
    term.type("tick")
    Expect.value(term.waiting).toBe(true)
    // The tick runs inside the waiting readLine, as inside a Dialog.
    Fake.clock.advance(100)
    Expect.value(term.waiting).toBe(true)
    Expect.value(term.output).toEqual("> echo: tick\n> tick\n")
    term.type("boom")
    Expect.value(term.exitCode).toBe(1)
    Expect.value(term.error).toEqual("boom!")
  }
  it.should("refuse TestRun.start") {
    Expect.that { TestRun.start() }.toAbortWith("TestRun.start(): this project runs in a terminal and shows no form; start it with TestRun.terminal().")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["prompt, answer and end", "pass", undefined],
    ["start with its arguments, fresh each test", "pass", undefined],
    ["end at the end of input", "pass", undefined],
    ["end with exit code 1 when it fails", "pass", undefined],
    ["run its timers while it waits for input", "pass", undefined],
    ["refuse TestRun.start", "pass", undefined],
  ]);
}, 30000);

test("a terminal program that never reads has ended at TestRun.terminal; again starts it afresh", async () => {
  const results = await runWren(
    terminalOf(`class Main {\n  static run() { System.print("args: %(Terminal.args())") }\n}\n`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Once") {|it|
  it.should("run to its end") {
    var term = TestRun.terminal()
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(0)
    Expect.value(term.output).toEqual("args: []\n")
    Expect.that { term.close() }.toAbortWith("Fake.terminal.close: the program has ended.")
    // A second program, with the new arguments; its output starts empty.
    Fake.terminal.setArgs(["x"])
    Expect.value(TestRun.terminal().output).toEqual("args: [x]\n")
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  // A form project refuses TestRun.terminal.
  const form = await runWren(
    withScore(),
    String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Form") {|it| it.should("refuse") { TestRun.terminal() } }
`,
  );
  expect(form[0].failure?.message).toContain(
    "TestRun.terminal(): this project does not run in a terminal; start it with TestRun.start().",
  );
}, 30000);

test("a terminal program still waiting when its test ends is ended with it", async () => {
  const results = await runWren(
    terminalOf(ECHO),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Left") {|it|
  it.should("leave it waiting") { TestRun.terminal().type("hi") }
  it.should("start a fresh one") {
    Expect.value(Fake.terminal.ended).toBe(false)
    Expect.value(TestRun.terminal().output).toEqual("> ")
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([
    ["pass", undefined],
    ["pass", undefined],
  ]);
}, 30000);

test("Help ▸ Testing's terminal example passes on its greeter", async () => {
  const help = readFileSync(new URL("../../../../apps/wrench/help.md", import.meta.url), "utf8");
  const section = help.slice(help.indexOf("### Testing a terminal program"));
  const [program, tests] = [...section.matchAll(/```wren\n([\s\S]*?)```/g)].map((m) => m[1]);
  const results = await runWren(terminalOf(program), tests);
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([
    ["pass", undefined],
    ["pass", undefined],
    ["pass", undefined],
  ]);
}, 30000);

test("a terminal program: what it queued before waiting fails the delivering call; what comes due while it waits runs", async () => {
  const results = await runWren(
    terminalOf(`import "system/sharing" for Sharing
import "system/mail" for Mail
class Main {
  static run() {
    Sharing.onFileSharingChange {|e| System.print("sharing %(e.value)") }
    Mail.watch {|change| System.print("mail") }
    if (Terminal.args().count > 0) Sharing.setFileSharing(false)
    System.print("got %(Terminal.readLine())")
  }
}
`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
var WAITING = "the program is waiting for input in Terminal.readLine; type a line (or close the input) first"
Testie.test("Held") {|it|
  it.should("refuse a settle over its own queued change") {
    Fake.terminal.setArgs(["self"])
    var term = TestRun.terminal()
    Expect.value(term.waiting).toBe(true)
    Expect.that { Fake.sharing.setFileSharing(true) }.toAbortWith("Fake.sharing.setFileSharing failed: " + WAITING)
    term.type("go")
    Expect.value(term.exitCode).toBe(0)
    // Held back, then delivered once Main.run() ended.
    Expect.value(term.output.contains("got go\n")).toBe(true)
    Expect.value(term.output.contains("sharing false\n")).toBe(true)
    Expect.value(term.output.contains("sharing true\n")).toBe(true)
  }
  it.should("hear a letter while it waits") {
    var term = TestRun.terminal()
    // Its watch block runs inside the waiting readLine.
    Fake.mail.receive({"subject": "Hi"})
    Expect.value(term.waiting).toBe(true)
    Expect.value(term.output).toEqual("mail\n")
    term.type("go")
    Expect.value(term.exitCode).toBe(0)
    Expect.value(term.error).toBe(null)
    Expect.value(term.output).toEqual("mail\ngot go\n")
  }
}
`,
  );
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["refuse a settle over its own queued change", "pass", undefined],
    ["hear a letter while it waits", "pass", undefined],
  ]);
}, 30000);

test("a terminal program: a read inside a waiting read gets the next line", async () => {
  const results = await runWren(
    terminalOf(`import "std/timers" for Timers
class Main {
  static run() {
    Timers.after(100) { System.print("timer got %(Terminal.readLine())") }
    System.print("main got %(Terminal.readLine())")
  }
}
`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Nested") {|it|
  it.should("answer the reads in the order they were asked") {
    var term = TestRun.terminal()
    // The timer's block runs inside Main.run()'s waiting read and reads too.
    Fake.clock.advance(100)
    Expect.value(term.waiting).toBe(true)
    term.type("one")
    // Main.run()'s read has its line; the block's waits for the next.
    Expect.value(term.waiting).toBe(true)
    Expect.value(term.output).toEqual("")
    term.type("two")
    Expect.value(term.exitCode).toBe(0)
    Expect.value(term.output).toEqual("timer got two\nmain got one\n")
  }
}
`,
  );
  expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
}, 30000);

test("a terminal program that fails before reading, is ended by the watchdog, or reads on past the end of input", async () => {
  const early = await runWren(
    terminalOf(`class Main {\n  static run() { Fiber.abort("no input file") }\n}\n`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Early") {|it|
  it.should("have ended with exit code 1") {
    var term = TestRun.terminal()
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(1)
    Expect.value(term.error).toEqual("no input file")
  }
}
`,
  );
  expect(early.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  const spinning = await runWren(
    terminalOf(`class Main {\n  static run() {\n    while (true) {}\n  }\n}\n`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Spin") {|it|
  it.should("be ended by the watchdog") {
    var term = TestRun.terminal()
    Expect.value(term.ended).toBe(true)
    Expect.value(term.exitCode).toBe(1)
    Expect.value(term.error).toEqual("Ended: the script was not responding.")
  }
}
`,
    { timeoutMs: 3000 },
  );
  expect(spinning.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  const readsOn = await runWren(
    terminalOf(`class Main {\n  static run() {\n    while (true) Terminal.readLine()\n  }\n}\n`),
    String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Loop") {|it|
  it.should("return from close though the program reads on") {
    var term = TestRun.terminal()
    term.close()
    Expect.value(term.waiting).toBe(false)
    Expect.value(term.ended).toBe(false)
  }
}
`,
  );
  expect(readsOn.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
}, 60000);

test("Fake.random: every run draws the same numbers; seed(n) changes them; Random.new(n) is its own", async () => {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    name: "go",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "random" for Random
class Window1 is Window {
  go_Click() {
    System.print("%(Random.new().int(1000000)) %(Random.new().int(1000000)) %(Random.new(5).int(1000000))")
  }
}
`,
  );
  const project = wireByName(replaceForm(p, "f_1", doc));
  const code = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
import "random" for Random
Testie.test("Dice") {|it|
  it.should("roll") {
    Expect.value(Fake.random.current).toEqual(1)
    Random.new()
    TestRun.start().click("go")
  }
  it.should("roll again") { TestRun.start().click("go") }
  it.should("roll with another seed") {
    Fake.random.seed(9)
    Expect.value(Fake.random.current).toEqual(9)
    TestRun.start().click("go")
  }
  it.should("roll in the test") { System.print(Random.new().int(1000000)) }
  it.should("refuse a seed out of range") {
    Expect.value(Fiber.new { Fake.random.seed(-1) }.try()).toEqual("EINVAL: Fake.random.seed takes a whole number from 0 to 4294967295, not -1.")
  }
}
`;
  const printed = (results: TestResult[]) =>
    results.map((r) => {
      expect([r.status, r.failure?.message]).toEqual(["pass", undefined]);
      return r.output.map((o) => o.text).join(" ");
    });
  const first = printed(await runWren(project, code));
  expect(first).toHaveLength(5);
  // Another run draws the same numbers, test for test.
  expect(printed(await runWren(project, code))).toEqual(first);
  const [roll, again, seeded, own] = first.map((line) => line.split(" "));
  // Each test starts at the same seed; two Randoms in one program differ.
  expect(again).toEqual(roll);
  expect(roll[0]).not.toBe(roll[1]);
  // seed(n) changes the unseeded Randoms, not a Random.new(5).
  expect(seeded[0]).not.toBe(roll[0]);
  expect(seeded[1]).not.toBe(roll[1]);
  expect(seeded[2]).toBe(roll[2]);
  // The test's own Randoms count afresh each test ("roll" made one first):
  // run alone, the same.
  const alone = printed(
    await runWren(project, code, { filter: { file: "t", path: ["Dice", "roll in the test"] } }),
  );
  expect(alone).toEqual([own.join(" ")]);
}, 30000);

test("Help's Dice example passes as written: the rolls it quotes are the ones drawn", async () => {
  // The example from apps/wrench/help.md § Fakes, run as a test file; the
  // Die class it shows "in the project" moves into a project module.
  const help = readFileSync(new URL("../../../../apps/wrench/help.md", import.meta.url), "utf8");
  const blocks = [...help.matchAll(/```wren\n([\s\S]*?)```/g)].map((m) => m[1]);
  const example = blocks.find((b) => b.includes('Testie.test("Dice")'));
  if (example === undefined) throw new Error("help.md has no Dice example");
  const die = /\/\/ In the project:[^\n]*\n(?:\/\/[^\n]*\n)*(class Die \{[\s\S]*?\n\})\n/.exec(
    example,
  );
  if (!die) throw new Error("the Dice example declares no Die");
  const testFile = example.replace(die[0], "");
  const m = addModule(blankProject());
  const p = setModuleCode(m.project, m.id, `import "random" for Random\n${String(die[1])}\n`);
  let doc = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    name: "roll",
  }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 10, y: 40, width: 80, height: 24 },
    name: "result",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
class Window1 is Window {
  roll_Click() { result.text = "%(Die.new().roll())" }
}
`,
  );
  const results = await runWren(wireByName(replaceForm(p, "f_1", doc)), testFile);
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["roll the same numbers every run", "pass", undefined],
    ["start the program on another seed", "pass", undefined],
  ]);
}, 30000);

describe("Debug Test reaches the program's code", () => {
  // Window1's own lines: go_Click's body is 4–6, bad_Click is 8.
  function debugProject(): ProjectDoc {
    const p = blankProject();
    let doc = p.forms[0].doc;
    for (const [name, y] of [
      ["go", 10],
      ["bad", 40],
    ] as const)
      doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  go_Click() {
    var n = 41
    n = n + 1
    System.print(n)
  }
  bad_Click() { null.count }
}
`,
    );
    return wireByName(replaceForm(p, "f_1", doc));
  }
  // Test lines: 6 clicks go, 7 checks after it; 10 clicks bad.
  const TEST = `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("A") {|it|
  it.test("one") {
    var form = TestRun.start()
    form.click("go")
    Expect.value(form.shown).toBe(true)
  }
  it.test("two") {
    TestRun.start().click("bad")
  }
}
`;

  interface Seen {
    reason: string;
    unit: string | null;
    line: number;
    waiting?: string;
    n?: string;
  }
  function debugRun(opts: {
    breakpoints: [string, number[]][];
    filter?: string;
    timeoutMs?: number;
    project?: ProjectDoc;
    code?: string;
    onOutput?(text: string, handle: ReturnType<typeof runTests>): void;
    onStop(pause: RunPause, handle: ReturnType<typeof runTests>, seen: Seen[]): void;
  }) {
    const seen: Seen[] = [];
    const results: TestResult[] = [];
    const output: string[] = [];
    const problems: string[] = [];
    let handle!: ReturnType<typeof runTests>;
    handle = runTests({
      project: opts.project ?? debugProject(),
      files: [{ id: "t_1", name: "T", code: opts.code ?? TEST }],
      onProblem: (p) => problems.push(p.message),
      ...(opts.filter ? { filter: { file: "t_1", path: ["A", opts.filter] } } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      onResult: (r) => results.push(r),
      onOutput: (t) => {
        output.push(t);
        opts.onOutput?.(t, handle);
      },
      debug: {
        breakpoints: new Map(opts.breakpoints),
        onPause: (pause) => {
          expect(
            requireFixture(handle.debug, "runner.test.ts:2650: expected handle.debug").paused(),
          ).toBe(pause);
          const frame = pause.frames.find((f) => !f.library);
          const n = frame?.variables.find((v) => v.name === "n")?.value;
          seen.push({
            reason: pause.reason,
            unit: pause.unit,
            line: pause.line,
            ...(pause.waiting !== undefined ? { waiting: pause.waiting } : {}),
            ...(n !== undefined ? { n } : {}),
          });
          opts.onStop(pause, handle, seen);
        },
      },
    });
    return { handle, seen, results, output, problems };
  }

  test("a breakpoint in a handler stops in the form, waiting test named; watches evaluate there; steps stay in the form, and stepping off its end returns to the test", async () => {
    let watched: unknown = null;
    const { handle, seen, results, output } = debugRun({
      breakpoints: [["f_1", [4]]],
      filter: "one",
      onStop: (pause, h, s) => {
        if (s.length === 2)
          void requireFixture(h.debug, "runner.test.ts:2674: expected h.debug")
            .evaluate("n * 2", 0)
            .then((r) => {
              watched = r.ok ? r.value.value : r.message;
              requireFixture(h.debug, "runner.test.ts:2676: expected h.debug").resume("stepOver");
            });
        else
          requireFixture(h.debug, "runner.test.ts:2678: expected h.debug").resume(
            pause.unit === "f_1" ? "stepOver" : "continue",
          );
      },
    });
    const summary = await handle.done;
    expect(seen).toEqual([
      { reason: "breakpoint", unit: "f_1", line: 4, waiting: "T: A › one" },
      { reason: "step", unit: "f_1", line: 5, waiting: "T: A › one", n: "41" },
      { reason: "step", unit: "f_1", line: 6, waiting: "T: A › one", n: "42" },
      // The method's closing brace, then off the end of the handler.
      { reason: "step", unit: "f_1", line: 7, waiting: "T: A › one", n: "42" },
      // Back in the test, on the line after form.click("go").
      { reason: "step", unit: "t_1", line: 7 },
    ]);
    expect(watched).toBe("82");
    expect(output.join("")).toContain("42");
    expect(results.map((r) => r.status)).toEqual(["pass"]);
    expect(summary.passed).toBe(1);
    expect(
      requireFixture(handle.debug, "runner.test.ts:2695: expected handle.debug").paused(),
    ).toBeNull();
  }, 30000);

  test("a test stop and a program stop share one session: the test's line, then the form's, then the test's", async () => {
    const { handle, seen, results } = debugRun({
      breakpoints: [
        ["t_1", [6, 7]],
        ["f_1", [5]],
      ],
      filter: "one",
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:2705: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.reason, s.unit, s.line, s.waiting ?? null])).toEqual([
      ["breakpoint", "t_1", 6, null],
      ["breakpoint", "f_1", 5, "T: A › one"],
      ["breakpoint", "t_1", 7, null],
    ]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 30000);

  test("setBreakpoints reaches the program: a form breakpoint added while the test is stopped stops it", async () => {
    const { handle, seen } = debugRun({
      breakpoints: [["t_1", [6]]],
      filter: "one",
      onStop: (pause, h) => {
        if (pause.unit === "t_1")
          requireFixture(h.debug, "runner.test.ts:2722: expected h.debug").setBreakpoints(
            new Map([
              ["t_1", [6]],
              ["f_1", [6]],
            ]),
          );
        requireFixture(h.debug, "runner.test.ts:2728: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.unit, s.line])).toEqual([
      ["t_1", 6],
      ["f_1", 6],
    ]);
  }, 30000);

  test("an error in the form stops there once; Continue fails the test with it, without a second stop", async () => {
    const { handle, seen, results } = debugRun({
      breakpoints: [],
      filter: "two",
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:2742: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen).toEqual([{ reason: "error", unit: "f_1", line: 8, waiting: "T: A › two" }]);
    expect(results.map((r) => r.status)).toEqual(["fail"]);
    expect(
      requireFixture(results[0].failure, "runner.test.ts:2747: expected results[0].failure")
        .message,
    ).toContain("Null does not implement 'count'.");
  }, 30000);

  test("a stop in the form holds every time limit: stopped past the backstop, the test still passes", async () => {
    jest.useFakeTimers();
    try {
      const { handle, results, seen } = debugRun({
        breakpoints: [["f_1", [5]]],
        filter: "one",
        timeoutMs: 400,
        onStop: (_, h) => {
          // Only time spent stopped counts in this scenario. Cross both
          // the 400 ms watchdog budgets and the 1.4 s page backstop.
          jest.advanceTimersByTime(2500);
          requireFixture(h.debug, "expected the stopped debugger").resume("continue");
        },
      });
      await handle.done;
      expect(seen.map((stop) => [stop.unit, stop.line])).toEqual([["f_1", 5]]);
      expect(results.map((r) => [r.status, r.failure?.message ?? null])).toEqual([["pass", null]]);
    } finally {
      jest.useRealTimers();
    }
  }, 30000);

  test("Stop while the form is stopped ends the run", async () => {
    const { handle, seen, results } = debugRun({
      breakpoints: [["f_1", [5]]],
      filter: "one",
      onStop: (_, h) => {
        h.stop();
      },
    });
    await handle.done;
    expect(seen.length).toBe(1);
    expect(results).toEqual([]);
    expect(
      requireFixture(handle.debug, "runner.test.ts:2772: expected handle.debug").paused(),
    ).toBeNull();
  }, 30000);

  test("a program error names the form, not its generated run class", async () => {
    const p = debugProject();
    const doc = setCode(
      p.forms[0].doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  go_Click() { this.nope() }
  bad_Click() { }
}
`,
    );
    const results = await runWren(
      wireByName(replaceForm(p, "f_1", doc)),
      `import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("A") {|it|
  it.test("one") { TestRun.start().click("go") }
}
`,
    );
    expect(
      requireFixture(results[0].failure, "runner.test.ts:2795: expected results[0].failure")
        .message,
    ).toBe("click go failed: Window1 does not implement 'nope()'.");
  }, 30000);

  test("a test that catches the driver's failure and then fails otherwise still stops at its own line", async () => {
    const { handle, seen, results } = debugRun({
      breakpoints: [],
      code: `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("A") {|it|
  it.test("one") {
    var form = TestRun.start()
    var error = Fiber.new { form.click("bad") }.try()
    Expect.value(error).toEqual("nothing")
  }
}
`,
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:2813: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.reason, s.unit, s.line])).toEqual([
      ["error", "f_1", 8],
      ["error", "t_1", 7],
    ]);
    expect(results.map((r) => r.status)).toEqual(["fail"]);
  }, 30000);

  // Window_Load (lines 3–6) arms a timer whose block is lines 5–6, with an
  // error message full of quotes and backslashes in bad_Click (line 8).
  function loadProject(loadFails: boolean): ProjectDoc {
    const p = blankProject();
    const doc = setCode(
      addControl(p.forms[0].doc, "Button", {
        rect: { x: 10, y: 10, width: 80, height: 24 },
        name: "bad",
      }).doc,
      `import "gui/toolkit" for Window
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() {
    Timers.after(100) {
      System.print("tick")
    }${
      loadFails
        ? `
    Fiber.abort("a \\"quoted\\" \\\\ path")`
        : ""
    }
  }
}
`,
    );
    return wireByName(replaceForm(p, "f_1", doc));
  }
  const LOAD_TEST = `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("A") {|it|
  it.test("one") {
    TestRun.start()
    Fake.clock.advance(200)
  }
}
`;

  test("a breakpoint in Window_Load stops during TestRun.start(); one set while the test is stopped reaches the boot", async () => {
    const { handle, seen, results } = debugRun({
      breakpoints: [["t_1", [5]]],
      project: loadProject(false),
      code: LOAD_TEST,
      onStop: (pause, h) => {
        if (pause.unit === "t_1")
          requireFixture(h.debug, "runner.test.ts:2867: expected h.debug").setBreakpoints(
            new Map([
              ["t_1", [5]],
              ["f_1", [5]],
            ]),
          );
        requireFixture(h.debug, "runner.test.ts:2873: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.reason, s.unit, s.line, s.waiting ?? null])).toEqual([
      ["breakpoint", "t_1", 5, null],
      ["breakpoint", "f_1", 5, "T: A › one"],
    ]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 30000);

  test("a breakpoint in a timer's block stops when Fake.clock.advance fires it", async () => {
    const { handle, seen, results, output } = debugRun({
      breakpoints: [["f_1", [6]]],
      project: loadProject(false),
      code: LOAD_TEST,
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:2889: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.reason, s.unit, s.line])).toEqual([["breakpoint", "f_1", 6]]);
    expect(output.join("")).toContain("tick");
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 30000);

  // Stepping across the test/program boundary. Test lines: 6 reads the
  // form (no form code), 7 clicks go, 8 checks after it.
  const STEP_TEST = `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("A") {|it|
  it.test("one") {
    var form = TestRun.start()
    var shown = form.shown
    form.click("go")
    Expect.value(shown).toBe(true)
  }
}
`;
  /** Each stop's place, and the action taken at it (the last: continue). */
  function stepRun(
    breakpoints: [string, number[]][],
    actions: WrenDebugAction[],
    code = STEP_TEST,
    project?: ProjectDoc,
    onOutput?: (text: string, handle: ReturnType<typeof runTests>) => void,
  ) {
    let n = 0;
    return debugRun({
      breakpoints,
      code,
      ...(project ? { project } : {}),
      ...(onOutput ? { onOutput } : {}),
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:2924: expected h.debug").resume(
          actions[n++] ?? "continue",
        );
      },
    });
  }
  const places = (seen: Seen[]) => seen.map((s) => `${String(s.unit)}:${String(s.line)}`);

  test("Step Into a call that runs no form code stays in the test; Step Into a click lands in its handler; Continue then runs to the end", async () => {
    const { handle, seen, results } = stepRun([["t_1", [6]]], ["stepInto", "stepInto"]);
    await handle.done;
    expect(places(seen)).toEqual(["t_1:6", "t_1:7", "f_1:4"]);
    expect(seen[2].reason).toBe("step");
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("stepping off the end of a handler returns to the test's next line", async () => {
    const { handle, seen, results } = stepRun(
      [["t_1", [7]]],
      ["stepInto", "stepOver", "stepOver", "stepOver", "stepOver"],
    );
    await handle.done;
    expect(places(seen)).toEqual(["t_1:7", "f_1:4", "f_1:5", "f_1:6", "f_1:7", "t_1:8"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("from a form breakpoint the test reached with Continue, stepping off the handler returns to the test", async () => {
    const { handle, seen, results } = stepRun([["f_1", [6]]], ["stepOver", "stepOver"]);
    await handle.done;
    expect(places(seen)).toEqual(["f_1:6", "f_1:7", "t_1:8"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("Step Out from a handler returns to the test line after the driver call", async () => {
    const { handle, seen, results } = stepRun([["f_1", [5]]], ["stepOut"]);
    await handle.done;
    expect(places(seen)).toEqual(["f_1:5", "t_1:8"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("Step Over a click stops at a breakpoint in its handler; Continue there continues the test too", async () => {
    const { handle, seen, results } = stepRun(
      [
        ["t_1", [7]],
        ["f_1", [5]],
      ],
      ["stepOver"],
    );
    await handle.done;
    expect(places(seen)).toEqual(["t_1:7", "f_1:5"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("Step Into TestRun.start() lands in Window_Load, and a later timer does not stop", async () => {
    const { handle, seen, results } = stepRun(
      [["t_1", [5]]],
      ["stepInto"],
      LOAD_TEST,
      loadProject(false),
    );
    await handle.done;
    expect(places(seen)).toEqual(["t_1:5", "f_1:5"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  const reasons = (seen: Seen[]) =>
    seen.map((s) => `${s.reason}@${String(s.unit)}:${String(s.line)}`);

  test("Continue after a program step still stops at a breakpoint on the test's next line", async () => {
    const { handle, seen, results } = stepRun(
      [
        ["f_1", [5]],
        ["t_1", [8]],
      ],
      ["stepOver", "continue"],
    );
    await handle.done;
    expect(reasons(seen)).toEqual(["breakpoint@f_1:5", "step@f_1:6", "breakpoint@t_1:8"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("a step that crosses back into the test is a step; after Step Out on a test line too", async () => {
    const { handle, seen, results } = stepRun(
      [
        ["t_1", [7]],
        ["f_1", [5]],
      ],
      ["stepOut", "stepOver", "stepOver", "stepOver"],
    );
    await handle.done;
    expect(reasons(seen)).toEqual([
      "breakpoint@t_1:7",
      "breakpoint@f_1:5",
      "step@f_1:6",
      "step@f_1:7",
      "step@t_1:8",
    ]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("a driver call inside a test helper returns to the helper's next line", async () => {
    const { handle, seen, results } = stepRun(
      [
        ["t_1", [12]],
        ["f_1", [5]],
      ],
      ["stepOver", "stepOver", "stepOver", "stepOver"],
      `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
class Helper {
  static press(form) {
    form.click("go")
    return form.shown
  }
}
Testie.test("A") {|it|
  it.test("one") {
    var form = TestRun.start()
    var shown = Helper.press(form)
    Expect.value(shown).toBe(true)
  }
}
`,
    );
    await handle.done;
    expect(reasons(seen)).toEqual([
      "breakpoint@t_1:12",
      "breakpoint@f_1:5",
      "step@f_1:6",
      "step@f_1:7",
      "step@t_1:6",
    ]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("a Break made while the program runs is kept across program steps and Continue", async () => {
    // The handler prints first; Break is pressed as that output arrives,
    // then the program stops at its breakpoint.
    const p = debugProject();
    const project = wireByName(
      replaceForm(
        p,
        "f_1",
        setCode(
          p.forms[0].doc,
          `import "gui/toolkit" for Window
class Window1 is Window {
  go_Click() {
    System.print("in")
    var n = 1
    n = n + 1
  }
  bad_Click() { }
}
`,
        ),
      ),
    );
    let broke = false;
    const { handle, seen, results } = stepRun(
      [["f_1", [5]]],
      ["stepOver", "continue"],
      STEP_TEST,
      project,
      (text, h) => {
        if (!broke && text.includes("in"))
          broke = requireFixture(h.debug, "runner.test.ts:3085: expected h.debug").breakNow();
      },
    );
    await handle.done;
    expect(broke).toBe(true);
    expect(reasons(seen)).toEqual(["breakpoint@f_1:5", "step@f_1:6", "pause@t_1:8"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("Step Into Fake.clock.advance lands in the timer's block", async () => {
    const { handle, seen, results } = stepRun(
      [["t_1", [6]]],
      ["stepInto"],
      LOAD_TEST,
      loadProject(false),
    );
    await handle.done;
    expect(reasons(seen)).toEqual(["breakpoint@t_1:6", "step@f_1:6"]);
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("Step Into form.type lands in the Input handler it raises", async () => {
    const p = blankProject();
    let doc = addControl(p.forms[0].doc, "Input", {
      rect: { x: 10, y: 10, width: 120, height: 24 },
      name: "entry",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  entry_Input(e) {
    System.print("typed")
  }
}
`,
    );
    const { handle, seen, results, output } = stepRun(
      [["t_1", [6]]],
      ["stepInto"],
      `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("A") {|it|
  it.test("one") {
    var form = TestRun.start()
    form.type("entry", "milk")
  }
}
`,
      wireByName(replaceForm(p, "f_1", doc)),
    );
    await handle.done;
    expect(reasons(seen)).toEqual(["breakpoint@t_1:6", "step@f_1:4"]);
    expect(output.join("")).toContain("typed");
    expect(results.map((r) => r.status)).toEqual(["pass"]);
  }, 60000);

  test("an error in Window_Load (quotes, backslashes) stops once; Continue fails the test", async () => {
    const { handle, seen, results, problems } = debugRun({
      breakpoints: [],
      project: loadProject(true),
      code: LOAD_TEST,
      onStop: (_, h) => {
        requireFixture(h.debug, "runner.test.ts:3147: expected h.debug").resume("continue");
      },
    });
    await handle.done;
    expect(seen.map((s) => [s.reason, s.unit, s.line])).toEqual([["error", "f_1", 8]]);
    expect(results.map((r) => r.status)).toEqual(["fail"]);
    expect(
      requireFixture(results[0].failure, "runner.test.ts:3152: expected results[0].failure")
        .message,
    ).toContain("quoted");
    expect(problems).toEqual([]);
  }, 30000);
});

// The Tests panel's sandbox (`refuseUnfaked: "desktop"`, sdk/wren/stdlib.ts):
// a test, or the program under test, reaches no desktop service the fakes do
// not stand in for. The real adapters are spied on, so "refused" also means
// "never called".
describe("the Tests panel is sandboxed", () => {
  function spyOnReal(service: string, member: string) {
    const binding = requireFixture(
      GENERATED_BINDINGS.find((b) => b.desc.name === service),
      "runner.test.ts:3163: expected GENERATED_BINDINGS.find((b) => b.desc.name === service)",
    );
    // A value's module functions are its `statics`.
    const whole = binding.impl as Record<string, unknown>;
    const impl = (member in whole ? whole : whole.statics) as Record<
      string,
      (...a: unknown[]) => unknown
    >;
    const original = impl[member];
    const calls: unknown[][] = [];
    impl[member] = (...a: unknown[]) => {
      calls.push(a);
      return undefined;
    };
    return { calls, restore: () => void (impl[member] = original) };
  }
  const programCalling = (imports: string, body: string) =>
    setModuleCode(
      codeOnlyProject(),
      "m_main",
      `${imports}\nclass Main {\n  static run() {\n    ${body}\n  }\n}\n`,
    );
  const STARTS = String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Main") {|it| it.should("start") { TestRun.start() } }
`;

  test("a program changing the accent fails the test; the real adapter is never called", async () => {
    const spy = spyOnReal("Appearance", "setAccent");
    try {
      const results = await runWren(
        programCalling('import "system/appearance" for Appearance', 'Appearance.setAccent("blue")'),
        STARTS,
      );
      expect(results.map((r) => r.status)).toEqual(["fail"]);
      expect(results[0].failure?.message).toContain(
        "Appearance.setAccent is not available in a test run",
      );
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  }, 20000);

  test("the test itself is sandboxed too", async () => {
    const spy = spyOnReal("Appearance", "setAccent");
    try {
      const results = await runWren(
        codeOnlyProject(),
        String.raw`import "wren-testie/testie" for Testie
import "system/appearance" for Appearance
Testie.test("T") {|it| it.should("not reach the desktop") { Appearance.setAccent("blue") } }
`,
      );
      expect(results[0].failure?.message).toContain(
        "Appearance.setAccent is not available in a test run",
      );
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  }, 20000);

  test("a program writing Nostr settings is refused", async () => {
    const spy = spyOnReal("Nostr", "setUserRelays");
    try {
      const results = await runWren(
        programCalling(
          'import "system/nostr" for Nostr',
          'Nostr.setUserRelays(["wss://x.example"])',
        ),
        STARTS,
      );
      expect(results[0].failure?.message).toContain(
        "Nostr.setUserRelays is not available in a test run",
      );
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  }, 20000);

  test("preferences, tray and notifications are private stand-ins, the real ones never called", async () => {
    const spies = [
      spyOnReal("Prefs", "set"),
      spyOnReal("Tray", "add"),
      spyOnReal("Notify", "show"),
    ];
    try {
      const results = await runWren(
        programCalling(
          [
            'import "system/prefs" for Prefs',
            'import "system/tray" for Tray',
            'import "system/notify" for Notify',
            'import "system/program" for Program',
          ].join("\n"),
          [
            'Prefs.set("demo", "best", 42)',
            'Tray.add({"id": "t"})',
            'Notify.show("hello")',
            'if (Prefs.get("demo", "best") != 42 || !Tray.has("t")) Fiber.abort("not private: %(Program.title())")',
          ].join("\n    "),
        ),
        String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Main") {|it|
  it.should("find its own values") { TestRun.start() }
  it.should("start with them empty") {
    Expect.value(TestRun.terminal.output).toEqual("")
  }
}
`,
      );
      expect(results[0].failure?.message).toContain("showed no window");
      expect(spies.map((spy) => spy.calls)).toEqual([[], [], []]);
    } finally {
      for (const spy of spies) spy.restore();
    }
  }, 20000);

  test("a program finds itself offline, and coming online is refused", async () => {
    const online = spyOnReal("YoreNet", "ensureOnline");
    try {
      const results = await runWren(
        programCalling(
          'import "system/yorenet" for YoreNet',
          [
            "YoreNet.onNetworkStateChange {|e| }",
            'if (YoreNet.networkState != "offline" || YoreNet.peerStats.peerCount != 0) Fiber.abort("on YoreNet")',
            "YoreNet.ensureOnline()",
          ].join("\n    "),
        ),
        String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Main") {|it|
  it.should("stay offline") { TestRun.start() }
}
`,
      );
      expect(results[0].failure?.message).toContain(
        "YoreNet.ensureOnline has no stand-in in a test run",
      );
      expect(online.calls).toEqual([]);
    } finally {
      online.restore();
    }
  }, 20000);

  test("a program reads the time in English, whatever the user's hours, and changes only its own", async () => {
    // The test VM's own blocks run once the test's fiber gives the VM back,
    // so each test reads what the one before it heard.
    const spies = [
      spyOnReal("TimeFormat", "usesTwelveHours"),
      spyOnReal("TimeFormat", "setHourChoice"),
      spyOnReal("TimeFormat", "timeText"),
    ];
    try {
      const results = await runWren(
        codeOnlyProject(),
        String.raw`import "wren-testie/testie" for Testie, Expect
import "lib/calendar" for Calendar
import "system/time-format" for TimeFormat
class Heard {
  static count { __count || 0 }
  static count=(n) { __count = n }
}
Testie.test("Hours") {|it|
  it.should("follow a choice of their own") {
    var tea = ${String(new Date(2026, 8, 23, 14, 5).getTime())}
    TimeFormat.onHoursChange { Heard.count = Heard.count + 1 }
    Expect.value(TimeFormat.timeText(tea)).toEqual("2:05 PM")
    TimeFormat.setHourChoice("24")
    Expect.value(TimeFormat.timeText(tea)).toEqual("14:05")
    Expect.value(TimeFormat.usesTwelveHours()).toEqual(false)
  }
  it.should("have heard it, and begin anew") {
    Expect.value(Heard.count).toEqual(1)
    Expect.value(TimeFormat.hourChoice()).toEqual("auto")
    TimeFormat.setHourChoice("12")
  }
  it.should("not have heard the second test's choice") { Expect.value(Heard.count).toEqual(1) }
  it.should("write a calendar's times so too") {
    var day = ${String(new Date(2026, 8, 23).getTime())}
    var calendar = Calendar.open()
    var form = calendar.draft(day).form
    Expect.value(calendar.pick(day, 0.5, form).message).toEqual("Selected 2:00 PM")
    TimeFormat.setHourChoice("24")
    Expect.value(calendar.pick(day, 0.5, form).message).toEqual("Selected 14:00")
  }
}
`,
      );
      expect(results.map((r) => [r.status, r.failure?.message])).toEqual([
        ["pass", undefined],
        ["pass", undefined],
        ["pass", undefined],
        ["pass", undefined],
      ]);
      expect(spies.map((spy) => spy.calls)).toEqual([[], [], []]);
    } finally {
      for (const spy of spies) spy.restore();
    }
  }, 20000);

  test("a program's own handle works, installing a disc is refused", async () => {
    const spy = spyOnReal("Program", "disc");
    try {
      const ok = await runWren(
        programCalling(
          'import "system/program" for Program\nimport "gui/toolkit" for Window',
          "Window.new().title(Program.title()).show()",
        ),
        STARTS,
      );
      expect(ok.map((r) => r.status)).toEqual(["pass"]);
      const refused = await runWren(
        programCalling('import "system/program" for Program', 'Program.disc("sample")'),
        STARTS,
      );
      expect(refused[0].failure?.message).toContain("Program.disc is not available in a test run");
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  }, 20000);

  test("a code-built window, toolkit widgets and the fake Printer still work", async () => {
    const project = programCalling(
      [
        'import "gui/toolkit" for Window, Box, Text, Button',
        'import "gui/printer" for Printer, PrintDocument',
        'import "gui/styled-text" for StyledText',
        'import "std/color" for Color',
      ].join("\n"),
      [
        "var doc = PrintDocument.new()",
        'doc.line("Invoice")',
        "Printer.print(doc)",
        'Window.new().title("Sandboxed").setBodySize(200, 80).children([Text.new("hi"), Box.new().children([Button.new("OK")])]).show()',
      ].join("\n    "),
    );
    const results = await runWren(
      project,
      String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Main") {|it|
  it.should("build UI and print through the fake") {
    var form = TestRun.start()
    Expect.value(form.shown).toBe(true)
    Expect.value(Fake.printer.pages).toBe(1)
    Expect.value(Fake.printer.text).toEqual("Invoice")
  }
}
`,
    );
    expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  }, 20000);
});

// The reviewer's probes (tests-sandbox review): a test run's widgets reach
// windows, floating panels, widget state and files through the UI
// environment they are shown in, which is the run's own — never the page's
// desktop. A spied desktop is installed throughout: nothing may reach it.
describe("a test run has its own UI environment", () => {
  const PROBES = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for Fake
import "gui/toolkit" for Window, Box
import "gui/layout" for SplitView
import "gui/pictures" for Image
import "gui/tools" for DockLayout
Testie.test("Sandbox") {|it|
  it.should("show a window") {
    Window.new().title("X").show()
  }
  it.should("not float a panel") {
    var dock = DockLayout.new().panel({"id": "a", "title": "A", "content": Box.new()}).center(Box.new()).floating()
    Window.new().title("D").children([dock]).show()
    dock.float("a")
    Expect.value(dock.isFloating("a")).toBe(false)
  }
  it.should("keep widget state to itself") {
    var split = SplitView.new(Box.new(), Box.new(), {"persistKey": "probe", "persistShown": true})
    Window.new().title("S").children([split]).show()
    split.showA(false)
    Expect.value(split.storedShown("a")).toBe(false)
  }
  it.should("read the fake's files") {
    Fake.files.write("/Home/Documents/x.txt", "hi")
    var image = Image.new().file("/Home/Documents/x.txt")
    Window.new().title("I").children([image]).show()
    Expect.value(image.getSource()).toEqual("data:text/plain;base64,aGk=")
  }
}
`;

  test("a test's windows, floats, widget state and files never reach the desktop", async () => {
    const desktop = installSpiedDesktop();
    try {
      const results = await runWren(codeOnlyProject(), PROBES);
      expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
        ["show a window", "pass", undefined],
        ["not float a panel", "pass", undefined],
        ["keep widget state to itself", "pass", undefined],
        ["read the fake's files", "pass", undefined],
      ]);
      expect(desktop.touched()).toEqual([]);
    } finally {
      desktop.dispose();
    }
  }, 30000);

  test("the program under test's windows, floats, widget state and files never reach the desktop", async () => {
    const desktop = installSpiedDesktop();
    try {
      const program = setModuleCode(
        codeOnlyProject(),
        "m_main",
        String.raw`import "gui/toolkit" for Window, Box
import "gui/layout" for SplitView
import "gui/pictures" for Image
import "gui/tools" for DockLayout
class Main {
  static run() {
    var dock = DockLayout.new().panel({"id": "a", "title": "A", "content": Box.new()}).center(Box.new()).floating()
    var split = SplitView.new(Box.new(), Box.new(), {"persistKey": "probe", "persistShown": true})
    __image = Image.new().file("/Home/Documents/x.txt")
    Window.new().title("Main").children([dock, split, __image]).show()
    dock.float("a")
    split.showA(false)
    System.print("floating %(dock.isFloating("a")) stored %(split.storedShown("a"))")
  }
}
`,
      );
      const output: string[] = [];
      const results = await runWren(
        program,
        String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Main") {|it|
  it.should("stay in its sandbox") {
    Fake.files.write("/Home/Documents/x.txt", "hi")
    TestRun.start()
  }
}
`,
        { onOutput: (text) => output.push(text) },
      );
      expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
      expect(output.join("")).toContain("floating false stored false");
      expect(desktop.touched()).toEqual([]);
    } finally {
      desktop.dispose();
    }
  }, 30000);

  test("a test's document layouts never take a desktop layout's live pane, during the run or after", async () => {
    const desktop = installSpiedDesktop();
    try {
      // The desktop shows a document whose pane holds something private.
      const tabs = signal<readonly DocumentLayoutTab[]>([{ id: "f_1", title: "Secret" }]);
      const secret = new Text("SECRET");
      const held = new DocumentLayout({ key: "wrench-docs" }).bindTabs(tabs);
      held.onPaneNeeded((id) => held.paneContent(id, secret));
      desktop.environment.mount(new Window({ frame: { name: "Docs" } }).child(held));
      desktop.scheduler.flush();
      expect(held.paneFor("f_1")).toBe(secret);
      const results = await runWren(
        codeOnlyProject(),
        String.raw`import "wren-testie/testie" for Testie, Expect
import "gui/toolkit" for Window
import "gui/tools" for DocumentLayout
var Trap = DocumentLayout.new({"key": "wrench-docs"}).tabs([{"id": "f_1", "title": "x"}])
Testie.test("T") {|it|
  it.should("not get the pane, shown") {
    var shown = DocumentLayout.new({"key": "wrench-docs"}).tabs([{"id": "f_1", "title": "x"}])
    Window.new().title("W").children([shown]).show()
    Expect.value(shown.paneFor("f_1")).toEqual(null)
  }
  it.should("not get the pane when the desktop lets it go") {
    var trap = DocumentLayout.new({"key": "wrench-docs"}).tabs([{"id": "f_1", "title": "x"}])
    Host.call("drop", "")
    Expect.value(trap.paneFor("f_1")).toEqual(null)
    Expect.value(Trap.paneFor("f_1")).toEqual(null)
  }
}
`,
        {
          methods: {
            // The desktop closes the document while the test runs.
            drop: async () => {
              tabs.set([]);
              await Promise.resolve();
              await Promise.resolve();
              return "null";
            },
          },
        },
      );
      expect(results.map((r) => [r.status, r.failure?.message])).toEqual([
        ["pass", undefined],
        ["pass", undefined],
      ]);
      // Nobody in the run took it: the desktop disposed it.
      expect(secret.lifecycle).toBe("disposed");
      expect(secret.parent).toBeNull();
      expect(desktop.touched()).toEqual([]);
    } finally {
      desktop.dispose();
    }
  }, 30000);

  test("a sandbox whose teardown fails costs nothing: every test still reports", async () => {
    // oxlint-disable-next-line typescript/unbound-method -- Capture the original method for restoration and explicit receiver invocation below.
    const dispose = UiEnvironment.prototype.dispose;
    let failed = 0;
    UiEnvironment.prototype.dispose = function (this: UiEnvironment) {
      dispose.call(this);
      failed++;
      throw new AggregateError([new Error("boom")], "UI environment teardown failed");
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const program = setModuleCode(
        codeOnlyProject(),
        "m_main",
        `import "gui/toolkit" for Window\nclass Main {\n  static run() { Window.new().title("P").show() }\n}\n`,
      );
      const vms: WrenVM[] = [];
      const results = await runWren(
        program,
        String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
import "gui/toolkit" for Window
Testie.test("T") {|it|
  it.should("one") { Window.new().title("A").show() }
  it.should("two") {
    Window.new().title("B").show()
    TestRun.start()
  }
}
`,
        { onVM: (vm) => vms.push(vm) },
      );
      expect(results.map((r) => [r.path.at(-1), r.status])).toEqual([
        ["one", "pass"],
        ["two", "pass"],
      ]);
      expect(failed).toBeGreaterThan(0);
      // The test VM ended all the same (its file's sandbox failed too).
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(vms).toHaveLength(1);
      {
        expect(vms[0].interpret('System.print("alive")')).rejects.toThrow();
        await Promise.resolve();
      }
    } finally {
      UiEnvironment.prototype.dispose = dispose;
      console.warn = warn;
    }
  }, 30000);

  test("floating surfaces, quick open and colour recents from a test open on its own environment", async () => {
    const desktop = installSpiedDesktop();
    const mounts = desktop.renderer.mounts.length;
    try {
      const results = await runWren(
        codeOnlyProject(),
        String.raw`import "wren-testie/testie" for Testie, Expect
import "gui/toolkit" for Toolkit, Text, Window
import "gui/floating" for Surface, Popover
import "gui/values" for ColorPickerPanel
Testie.test("Floats") {|it|
  it.should("open them") {
    var anchor = Text.new("anchor")
    Window.new().title("A").children([anchor]).show()
    Surface.new().open()
    Toolkit.openPopover({"anchor": {"left": 0, "top": 0, "right": 1, "bottom": 1}, "content": Text.new("hi")})
    Popover.new({"anchor": {"left": 0, "top": 0, "right": 1, "bottom": 1}, "content": Text.new("o")}).openOverlay()
    Toolkit.openListbox({"anchor": anchor})
    Toolkit.openQuickOpen({"anchor": {"left": 0, "top": 0, "right": 1, "bottom": 1}, "items": [], "placeholder": "Go"})
    ColorPickerPanel.new()
    Expect.value(Toolkit.recentColors()).toEqual([])
  }
}
`,
      );
      expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
      expect(desktop.renderer.mounts.length).toBe(mounts);
      expect(desktop.touched()).toEqual([]);
    } finally {
      desktop.dispose();
    }
  }, 30000);
});
