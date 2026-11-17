// Lists with no code: a ListView (its default row) and a Repeater (a row
// template) bound to one tray Store, both linking Selected to the Store's
// selection, and a detail field linked to the picked record. The form's class
// has no members at all; the project's own tests (run as Wrench's Test
// Explorer runs them) show every record in both lists, follow a pick from one
// list to the other, edit both rows in place from the field, and write a
// row's Checkbox into its Record.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fixturePromise } from "../../std/testing/promise.ts";
import { parseProject, projectResource } from "./project-model.ts";
import { findClass, outline } from "./code-model.ts";
import { runTests } from "./testing/runner.ts";
import type { TestResult } from "./testing/protocol.ts";
import { snapshotResourceName } from "./testing/snapshots.ts";

const project = parseProject(
  readFileSync(
    new URL("../../../test-fixtures/wrench/no-code-lists.wrench", import.meta.url),
    "utf8",
  ),
);

describe("lists with no code", () => {
  test("the form's class has no members", () => {
    const form = project.forms[0].doc;
    expect(form.controls.map((c) => c.type)).toEqual([
      "ListView",
      "Repeater",
      "Checkbox",
      "Text",
      "Input",
    ]);
    expect(findClass(outline(form.code), form.form.name)?.members).toEqual([]);
  });

  test("its own tests pass", async () => {
    const results: TestResult[] = [];
    const problems: string[] = [];
    const summary = await runTests({
      project,
      files: project.tests,
      onResult: (r) => results.push(r),
      onProblem: (p) => problems.push(JSON.stringify(p)),
      snapshots: {
        read: (snapshot) =>
          fixturePromise(() => projectResource(project, snapshotResourceName(snapshot))),
        write: (snapshot) =>
          fixturePromise(() => {
            throw new Error(`no-code-lists is missing the snapshot "${snapshot}"`);
          }),
      },
    }).done;
    expect(problems).toEqual([]);
    expect(
      results
        .filter((r) => r.status !== "pass")
        .map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`),
    ).toEqual([]);
    expect(summary.passed).toBe(4);
  }, 60_000);
});
