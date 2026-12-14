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
  bindingChildren,
  bindingSources,
  defaultSource,
  selectedBinding,
  transformedBinding,
  type BindingContext,
  type BindingExpectation,
  type BindingSource,
} from "./binding-selector.ts";
import { rowExpectation } from "./binding-fit.ts";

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
  const sources = bindingSources({
    doc: form.doc,
    scope: service.completionScope(`formula:${form.id}/c_done/checked`),
  });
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
  path: [],
  property: "Value",
  expression: "count",
  valueExpression: "count.value",
  writable: true,
  fits: true,
  drill: false,
  leads: false,
  leadsToCell: false,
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
  doc = setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {}\n');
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
    await run.vm.interpret("Windows.Window1.count.set(7)");
    expect(run.get("status", "text")).toBe("14 items");
    expect(run.vm.errors()).toEqual([]);
  } finally {
    await run.vm.dispose();
  }
});

// ── Typed to the row (Task 4d): the no-code lists fixture, a Store of
// Contact records under a ListView, a Repeater and an Input.
const lists = parseProject(
  readFileSync(new URL("../../test-fixtures/wrench/no-code-lists.wrench", import.meta.url), "utf8"),
);
const listsProvider = wrenchLanguageProvider(
  () => lists,
  () => null,
  { service: () => listsService },
);
const listsService = createWrenLanguageService({ library: () => library, provider: listsProvider });
const listsForm = lists.forms[0];
const records = new Set(lists.records.map((r) => r.name));
function listContext(
  objectKey: string,
  expected: BindingExpectation | null,
  link = false,
): BindingContext {
  const unit = `formula:${listsForm.id}/${objectKey}`;
  return {
    doc: listsForm.doc,
    scope: listsService.completionScope(unit),
    typeOf: (expression) =>
      listsService.resolve(unit, expression, { line: 1, col: 1 })?.type ?? null,
    expected,
    records,
    link,
  };
}
const contact = { kind: "class", name: "Contact" } as const;

test("Items offers a tray Store itself, first", () => {
  const sources = bindingSources(listContext("c_people/items", { kind: "list" }));
  expect(sources[0]).toMatchObject({
    object: "contacts",
    path: [],
    expression: "contacts",
    fits: true,
  });
});

test("Items lists list-typed sources before others and greys non-list properties", () => {
  const sources = bindingSources(listContext("c_people/items", { kind: "list" }));
  const items = sources.find((s) => s.expression === "contacts.items");
  const count = sources.find((s) => s.expression === "contacts.count");
  expect(items?.fits).toBe(true);
  // Still offered (a transform can make it fit), but greyed and after.
  expect(count?.fits).toBe(false);
  const firstMiss = sources.findIndex((s) => !s.fits);
  expect(firstMiss).toBeGreaterThan(0);
  expect(sources.slice(firstMiss).every((s) => !s.fits)).toBe(true);
});

test("Selected offers only writable cells, with Link available", () => {
  const sources = bindingSources(listContext("c_people/selected", { kind: "cell", item: contact }));
  expect(sources.find((s) => s.expression === "contacts.selection")).toMatchObject({
    writable: true,
    fits: true,
  });
  expect(sources.every((s) => s.writable || s.leads)).toBe(true);
  expect(sources.some((s) => s.expression === "contacts.items")).toBe(false);
  expect(sources.some((s) => s.expression === "people.selectedItem")).toBe(false);
  // The first that fits is what a pick of `contacts` defaults to.
  expect(
    defaultSource(
      sources,
      "contacts",
      listContext("c_people/selected", { kind: "cell", item: contact }),
    )?.expression,
  ).toBe("contacts.selection");
});

test("a Bool row defaults to the item's Bool cell, not its first field", () => {
  const context = listContext("c_done/checked", {
    kind: "value",
    type: { kind: "class", name: "Bool" },
  });
  const sources = bindingSources(context);
  expect(defaultSource(sources, "item", context)?.expression).toBe("item.done");
});

test("a detail field drills through the Store's selection into the picked record's field", () => {
  // Value is linkable: a two-way cell (or the way to one) comes first.
  const context = listContext(
    "c_nameInput/value",
    { kind: "value", type: { kind: "class", name: "String" } },
    true,
  );
  const sources = bindingSources(context);
  const selection = requiredFixtureValue(
    sources.find((s) => s.expression === "contacts.selection"),
    'binding-selector.test.ts:218: expected sources.find((s) => s.expression === "contacts.selection")',
  );
  // It does not fit a String row itself, but a field under it does.
  expect(selection).toMatchObject({ fits: false, leads: true, drill: true });
  const fields = bindingChildren(selection, context);
  expect(fields.find((s) => s.expression === "contacts.selection.value.name")).toMatchObject({
    object: "contacts",
    path: ["selection", "name"],
    property: "name",
    writable: true,
    fits: true,
  });
  // Picking the object walks down to it: the first source that fits.
  expect(defaultSource(sources, "contacts", context)?.expression).toBe(
    "contacts.selection.value.name",
  );
  // And the drilled binding reopens in the picker.
  expect(selectedBinding("contacts.selection.value.name", sources, context)).toMatchObject({
    source: { expression: "contacts.selection.value.name" },
    transform: "",
  });
});

test("a binding picked for Items round-trips through selectedBinding", () => {
  const context = listContext("c_people/items", { kind: "list" });
  const sources = bindingSources(context);
  const store = requiredFixtureValue(
    sources.find((s) => s.expression === "contacts"),
    'binding-selector.test.ts:243: expected sources.find((s) => s.expression === "contacts")',
  );
  for (const transform of ["", "value.take(2).toList"]) {
    const formula = transformedBinding(store, transform);
    expect(selectedBinding(formula, sources, context)).toEqual({ source: store, transform });
  }
});

test("a row's expectation comes from its spec: Items a list, Selected a cell of the item", () => {
  const items = {
    key: "items",
    label: "Items",
    description: "",
    kind: "formula",
    expects: "list",
  } as const;
  const selected = {
    ...items,
    key: "selected",
    label: "Selected",
    expects: "cell",
    linkable: true,
  } as const;
  const store = { kind: "class", name: "Store", args: [contact] } as const;
  expect(rowExpectation(items, null, null)).toEqual({ kind: "list" });
  expect(rowExpectation(selected, null, store)).toEqual({ kind: "cell", item: contact });
  // Items not bound (or giving Any): any cell.
  expect(rowExpectation(selected, null, null)).toEqual({ kind: "cell", item: null });
  const bool = { kind: "class", name: "Bool" } as const;
  expect(rowExpectation(undefined, bool, null)).toEqual({ kind: "value", type: bool });
  expect(rowExpectation(undefined, null, null)).toBeNull();
});

test("a template's controls are a row's, not the form's: never offered as objects", () => {
  // checklist's doneBox and nameText exist once per row, not on the form.
  const objects = new Set(
    bindingSources(listContext("c_nameInput/value", null)).map((s) => s.object),
  );
  expect(objects.has("doneBox")).toBe(false);
  expect(objects.has("nameText")).toBe(false);
  expect(objects.has("checklist")).toBe(true);
});

test("a control's text is a String to a String row: typed by what it reads back, not what its setter takes", () => {
  // `text` takes a String, a Run or a list of them, and reads back a String.
  const context = listContext("c_nameInput/value", {
    kind: "value",
    type: { kind: "class", name: "String" },
  });
  const all = bindingSources(context);
  const text = all.find((s) => s.expression === "people.text");
  expect(text?.fits).toBe(true);
  expect(
    listsService.resolve(`formula:${listsForm.id}/c_nameInput/value`, "people.text", {
      line: 1,
      col: 1,
    })?.type,
  ).toEqual({ kind: "class", name: "String" });
});
