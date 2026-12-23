// A designed control a form puts on its window's toolbar (ToolbarItem) is in
// the window's frame, not its content; a test drives it by name all the same.

import { expect, test } from "bun:test";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import type { TestResult } from "./protocol.ts";
import { runTests } from "./runner.ts";

/** A window whose Go button is on its toolbar, beside a command. */
function withToolbar(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [type, name, y] of [
    ["Button", "go", 10],
    ["Text", "status", 40],
  ] as const)
    doc = addControl(doc, type, { rect: { x: 10, y, width: 100, height: 24 }, name }).doc;
  doc = setCode(
    doc,
    `import "gui/commands" for Command
import "gui/toolbar-item" for ToolbarItem
import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() {
    this.addCommand(Command.new("other", "Other"))
    this.addToolbarItem(ToolbarItem.new("go", "Go").content(go))
    this.toolbar(["go", "other"], {"id": "main"})
  }
  go_Click() { status.text = "went" }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("a test clicks a control that is on the window's toolbar", async () => {
  const results: TestResult[] = [];
  const code = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Toolbar") {|it|
  it.should("reach its controls") {
    var win = TestRun.start()
    win.click("go")
    Expect.value(win["status"].text).toEqual("went")
  }
}
`;
  await runTests({
    project: withToolbar(),
    files: [{ id: "t", name: "T", code }],
    onResult: (r) => results.push(r),
  }).done;
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["reach its controls", "pass", undefined],
  ]);
}, 20000);
