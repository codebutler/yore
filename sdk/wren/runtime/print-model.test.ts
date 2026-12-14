import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import { formAsText, printsSomething } from "./print-model.ts";

const hello = parseProject(
  readFileSync(
    new URL("../../../test-fixtures/wrench/legacy-samples/hello.wrench", import.meta.url),
    "utf8",
  ),
).forms[0].doc;

test("formAsText lists the form, then each control's geometry and changed props", () => {
  const text = formAsText(hello);
  expect(text.startsWith('Window Form1\n  text        = "Hello"\n  width       = 320\n')).toBe(
    true,
  );
  expect(text).toContain("  Text greeting\n    left     = 20\n");
  expect(text).toContain(
    '    format   = "markdown"\n    text     = "What\'s your **name**?"\n  End',
  );
  // Defaults are left out: a Label's alignment, a TextBox's multiline.
  expect(text).not.toContain("alignment");
  expect(text).not.toContain("multiline");
  expect(text).toContain("  Button helloButton\n");
  expect(text.endsWith("End\n")).toBe(true);
});

test("Print… needs something ticked", () => {
  expect(printsSomething({ formImage: false, code: false, formAsText: false })).toBe(false);
  expect(printsSomething({ formImage: false, code: true, formAsText: false })).toBe(true);
});
