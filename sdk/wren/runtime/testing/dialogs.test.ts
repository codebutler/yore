// The dialogs of a test (Fake.dialogs) that a form's own dialog is not: the
// folder picker, answered like the file ones, and the "please wait" window.

import { expect, test } from "bun:test";
import { blankProject } from "../project-model.ts";
import type { TestResult } from "./protocol.ts";
import { runTests } from "./runner.ts";

test("a test answers the folder picker, and a progress window opens and closes", async () => {
  const results: TestResult[] = [];
  const code = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for Fake
import "system/dialog" for Dialog
Testie.test("Dialogs") {|it|
  it.should("pick a folder") {
    Fake.dialogs.answer("open-folder", "/Home/Documents")
    Expect.value(Dialog.openFolder({"title": "Where to"})).toEqual("/Home/Documents")
  }
  it.should("show progress") {
    var p = Dialog.progress({"message": "Copying…"}) { Fiber.abort("cancelled") }
    p.setMessage("Copying 1 of 2…")
    p.setProgress(0.5)
    p.close()
    Expect.value(Fake.dialogs.shown).toEqual(["Copying…"])
  }
}
`;
  await runTests({
    project: blankProject(),
    files: [{ id: "t", name: "T", code }],
    onResult: (r) => results.push(r),
  }).done;
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["pick a folder", "pass", undefined],
    ["show progress", "pass", undefined],
  ]);
}, 20000);
