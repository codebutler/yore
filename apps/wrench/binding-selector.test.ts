import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { loadWrenLibrary } from "../../sdk/wren/language/library.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { parseProject, blankProject, replaceForm } from "../../sdk/wren/runtime/project-model.ts";
import {
  addControl,
  blankForm,
  setBind,
  setCode,
  formRecord,
  parseFormRecord,
} from "../../sdk/wren/runtime/form-model.ts";
import { startTestRun } from "../../sdk/wren/runtime/test-run.ts";
import { wireByName } from "../../sdk/wren/runtime/test-wiring.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";
import {
  bindingSources,
  selectedBinding,
  transformedBinding,
  type BindingSource,
} from "./binding-selector.ts";

const root = join(import.meta.dir, "../..");
const library = await loadWrenLibrary(
  (p) => Bun.file(join(root, p)).text(),
  APP_TABLE as AppsRegistry,
);
const p = parseProject(
  readFileSync(new URL("../../test-fixtures/wrench/todo-form.wrench", import.meta.url), "utf8"),
);
const provider = wrenchLanguageProvider(
  () => p,
  () => null,
  { service: () => service },
);
const service = createWrenLanguageService({ library: () => library, provider });

test("the picker uses typed form objects, inherited properties and repeater record fields", () => {
  const form = p.forms[0];
  const sources = bindingSources(
    form.doc,
    service.completionScope(`formula:${form.id}/c_done/checked`),
  );
  expect(sources.find((s) => s.expression === "item.done")).toMatchObject({
    writable: true,
    valueExpression: "item.done.value",
  });
  expect(sources.find((s) => s.expression === "todos")).toMatchObject({
    property: "Value",
    writable: true,
    valueExpression: "todos.value",
  });
  expect(sources.find((s) => s.expression === "left")).toMatchObject({
    writable: false,
    valueExpression: "left.value",
  });
  expect(sources.some((s) => s.expression === "entry.visible")).toBe(true);
  expect(sources.some((s) => s.expression === "index")).toBe(true);
  expect(sources.some((s) => s.property === "bindText")).toBe(false);
});

const count: BindingSource = {
  object: "count",
  property: "Value",
  expression: "count",
  valueExpression: "count.value",
  writable: true,
};
test("direct and transformed bindings round-trip; arbitrary expressions remain custom", () => {
  for (const transform of ["", "value * 2", '"value: %(value)"', 'value ? "yes" : "no"']) {
    const formula = transformedBinding(count, transform);
    expect(selectedBinding(formula, [count])).toEqual({ source: count, transform });
  }
  expect(selectedBinding("count.value + other.value", [count])).toBeNull();
  expect(selectedBinding('"value"', [count])).toBeNull();
  expect(selectedBinding("unknown", [count])).toBeNull();
});

test("a saved transformed binding reacts to its signal on the real VM", async () => {
  let doc = addControl(blankForm(), "Text", {
    rect: { x: 10, y: 10 },
    id: "c_label",
    name: "status",
  }).doc;
  doc = {
    ...doc,
    tray: [{ id: "t_count", kind: "Signal", name: "count", type: "Num", value: "2", props: {} }],
  };
  doc = setBind(doc, "c_label", "text", {
    formula: transformedBinding(count, '"%(value * 2) items"'),
  });
  doc = setCode(doc, 'import "gui/form" for Form\nclass Form1 is Form {}\n');
  doc = parseFormRecord(formRecord(doc) as never, "form");
  expect(
    selectedBinding(
      requiredFixtureValue(
        doc.controls[0].binds,
        "a saved transformed binding reacts to its signal on the real VM requires doc.controls[0].binds",
      ).text.formula,
      [count],
    )?.transform,
  ).toBe('"%(value * 2) items"');
  const run = await startTestRun(wireByName(replaceForm(blankProject(), "f_1", doc)));
  try {
    expect(run.get("status", "text")).toBe("4 items");
    await run.vm.interpret("Forms.Form1.count.set(7)");
    expect(run.get("status", "text")).toBe("14 items");
    expect(run.vm.errors()).toEqual([]);
  } finally {
    await run.vm.dispose();
  }
});
