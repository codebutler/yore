// Upstream wren-testie's own tests (vendor/wren-testie/fixtures) run on OUR
// module through the runner, and produce the results, reporter call order and
// TAP text upstream's runner produces (expected/*.json, written from upstream's
// source). A difference here is a compatibility bug. One documented
// deviation: tap-fail's last TAP line, `# at line 12`, is our reporter's
// (the runner hands it the failing line), not upstream's.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { blankProject } from "../project-model.ts";
import { runTests } from "./runner.ts";
import type { TestResult } from "./protocol.ts";

const DIR = new URL("../../../../vendor/wren-testie/fixtures/", import.meta.url);
const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".wren"));

// A reporter that prints each call, set on every suite so the order is observable.
const TRACE = `
class TraceReporter_ {
  construct new(name) {}
  start(n) { System.print("start %(n)") }
  section(n) { System.print("section %(n)") }
  success(n) { System.print("success %(n)") }
  fail(n, f) { System.print("fail %(n)") }
  skip(n) { System.print("skip %(n)") }
  done() { System.print("done") }
}
`;

interface Expected {
  results: { path: string[]; status: string; message?: string }[];
  reporter: string[];
  output?: string;
}

/** The same file with every suite's reporter replaced by the tracer. */
function traced(code: string): string {
  return (
    TRACE +
    code
      .replace(
        /Testie\.test\(("[^"]*"),\s*\{[^}]*\}\s*\)/g,
        'Testie.test($1, {"reporter": TraceReporter_})',
      )
      .replace(/Testie\.test\(("[^"]*")\)\s*\{/g, 'Testie.test($1, {"reporter": TraceReporter_}) {')
  );
}

describe("wren-testie conformance", () => {
  test("all five fixtures are present", () => {
    expect(fixtures.length).toBe(5);
  });
  for (const name of fixtures) {
    test(name, async () => {
      const code = readFileSync(new URL(name, DIR), "utf8");
      const expected = JSON.parse(
        readFileSync(new URL(`expected/${name.replace(/\.wren$/, ".json")}`, DIR), "utf8"),
      ) as Expected;
      // Results and the module's own output (the TAP fixtures set their reporter).
      const results: TestResult[] = [];
      let output = "";
      await runTests({
        project: blankProject(),
        files: [{ id: name, name, code }],
        onResult: (r) => results.push(r),
        onOutput: (t) => (output += t),
      }).done;
      expect(
        results.map((r) => ({
          path: r.path,
          status: r.status,
          ...(r.failure ? { message: r.failure.message } : {}),
        })),
      ).toEqual(
        expected.results.map((r) => ({
          path: r.path,
          status: r.status,
          ...(r.message ? { message: r.message } : {}),
        })),
      );
      if (expected.output !== undefined) expect(output).toBe(expected.output);
      // The reporter call order.
      const source = traced(code);
      expect(source).toContain("TraceReporter_})");
      let trace = "";
      await runTests({
        project: blankProject(),
        files: [{ id: name, name, code: source }],
        onResult: () => {},
        onOutput: (t) => (trace += t),
      }).done;
      expect(trace.trimEnd().split("\n")).toEqual(expected.reporter);
    });
  }
});
