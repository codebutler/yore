import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { setBind } from "../../sdk/wren/runtime/form-model.ts";
import { formBindingRows } from "./bindings-view.ts";

const form = (name: string) =>
  parseProject(
    readFileSync(new URL(`../../test-fixtures/wrench/${name}.wrench`, import.meta.url), "utf8"),
  ).forms[0];

test("lists each binding once, including Computeds but not Signal initializers", () => {
  const f = form("todo-form");
  const rows = formBindingRows(f.id, f.doc);
  expect(rows.map((r) => [r.objectId, r.key])).toEqual([
    ["c_list", "items"],
    ["c_done", "checked"],
    ["c_done", "text"],
    ["c_status", "text"],
    ["c_clear", "enabled"],
    ["t_left", "formula"],
  ]);
  expect(rows.every((r) => r.formula.length > 0)).toBe(true);
  expect(rows[0].target).toBe("list.Items");
  // Constants have no drawable wire but must still appear in this list.
  const changed = setBind(f.doc, "c_status", "text", { formula: '"Ready"' });
  expect(
    requiredFixtureValue(
      formBindingRows(f.id, changed).find((r) => r.objectId === "c_status"),
      'lists each binding once, including Computeds but not Signal initializers requires formBindingRows(f.id, changed).find((r) => r.objectId === "c_status")',
    ).formula,
  ).toBe('"Ready"');
  expect(formBindingRows(f.id, setBind(changed, "c_status", "text", null))).toHaveLength(5);
});

test("preserves two-way bindings and stable identities across form changes", () => {
  const f = form("rolodex");
  const rows = formBindingRows(f.id, f.doc);
  expect(
    requiredFixtureValue(
      rows.find((r) => r.objectId === "c_nameBox" && r.key === "value"),
      'preserves two-way bindings and stable identities across form changes requires rows.find((r) => r.objectId === "c_nameBox" && r.key === "value")',
    ).twoWay,
  ).toBe(true);
  expect(formBindingRows("other", f.doc).every((r) => r.id.startsWith("formula:other/"))).toBe(
    true,
  );
});
