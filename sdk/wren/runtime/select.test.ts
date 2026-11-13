// A Select filled from a tray Store with no code: its Items and Selected
// rows bound like a ListView's, its row a template (a Text bound to
// item.name), and its Selected linked two ways to the Store's selection,
// as a ListView beside it is. The project's own tests (run as Wrench's
// Test Explorer runs them) pick in each and see the other follow.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import { findClass, outline } from "./code-model.ts";
import { runTests } from "./testing/runner.ts";
import type { TestResult } from "./testing/protocol.ts";

const project = parseProject(
  readFileSync(
    new URL("../../../test-fixtures/wrench/no-code-select.wrench", import.meta.url),
    "utf8",
  ),
);

test("Selected links two ways to a Store's selection", async () => {
  const form = project.forms[0]!.doc;
  expect(findClass(outline(form.code), form.form.name)?.members).toEqual([]);
  const results: TestResult[] = [];
  const problems: string[] = [];
  const summary = await runTests({
    project,
    files: project.tests,
    onResult: (r) => results.push(r),
    onProblem: (p) => problems.push(JSON.stringify(p)),
  }).done;
  expect(problems).toEqual([]);
  expect(
    results
      .filter((r) => r.status !== "pass")
      .map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`),
  ).toEqual([]);
  expect(summary.passed).toBe(2);
}, 60_000);
