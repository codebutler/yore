import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CodeEditor, Select, type Widget } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { root } from "../../sdk/std/signal.ts";
import { bindingMenuEntries, buildBindingEditor } from "./binding-editor.ts";
import { bindingSources, type BindingContext, type BindingSource } from "./binding-selector.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { loadWrenLibrary } from "../../sdk/wren/language/library.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";

const source: BindingSource = {
  object: "count",
  property: "Value",
  expression: "count",
  valueExpression: "count.value",
  writable: true,
  path: [],
  fits: true,
  drill: false,
  leads: false,
  leadsToCell: false,
};
function setup(
  initial: string,
  preferCustom = false,
  more: Partial<Parameters<typeof buildBindingEditor>[0]> = {},
) {
  return root((dispose) => {
    const { environment, renderer } = recordingEnvironment();
    const editor = buildBindingEditor({
      initial,
      preferCustom,
      sources: [source],
      customEditor: new CodeEditor().doc(initial),
      onFormula() {},
      submit() {},
      ...more,
    });
    const mounted = environment.mount(editor.root);
    const query = (label: string): Widget | undefined => {
      const visit = (node: Widget): Widget | undefined =>
        node.state.semantics.label === label
          ? node
          : node.childNodes.map((child) => visit(child as Widget)).find(Boolean);
      return visit(editor.root);
    };
    const find = (label: string): Widget =>
      requiredFixtureValue(query(label), `binding-editor.test.ts: no widget labelled ${label}`);
    return {
      editor,
      find,
      query,
      mode: find("Binding mode") as Select,
      change(label: string, value: string, checked: boolean | null = null) {
        renderer.emit({ type: "change", id: find(label).id, value, checked });
      },
      dispose() {
        mounted.unmount();
        dispose();
      },
    };
  });
}

test("an expression action opens a new binding in custom mode", () => {
  const s = setup("", true);
  try {
    expect(s.mode.getValue()).toBe("custom");
    expect(s.editor.canWriteBack.get()).toBe(true);
  } finally {
    s.dispose();
  }
});

test("source selection requires a source, transforms disable write-back and empty transforms cannot commit", () => {
  const s = setup("");
  try {
    expect(s.editor.ready.get()).toBe(false);
    s.change("Source object", "count");
    expect(s.editor.expression.get()).toBe("count");
    expect(s.editor.ready.get()).toBe(true);
    expect(s.editor.canWriteBack.get()).toBe(true);
    s.change("Transform value", "", true);
    expect(s.editor.canWriteBack.get()).toBe(false);
    expect(s.editor.ready.get()).toBe(false);
    s.change("Transform value", "", false);
    expect(s.editor.canWriteBack.get()).toBe(true);
    expect(s.editor.ready.get()).toBe(true);
  } finally {
    s.dispose();
  }
});

test("visiting the picker does not discard an arbitrary custom expression", () => {
  const s = setup("count.value + other.value");
  try {
    s.change("Binding mode", "source");
    expect(s.editor.ready.get()).toBe(false);
    s.change("Binding mode", "custom");
    expect(s.editor.expression.get()).toBe("count.value + other.value");
  } finally {
    s.dispose();
  }
});

test("a transformed binding reopens with its source and transform intact", () => {
  const s = setup("Fn.new {|value| value * 2 }.call(count.value)");
  try {
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
    expect(s.editor.canWriteBack.get()).toBe(false);
    expect(s.editor.ready.get()).toBe(true);
    s.change("Binding mode", "custom");
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
    s.change("Binding mode", "source");
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
  } finally {
    s.dispose();
  }
});

test("two-way is a labelled Link checkbox, enabled only by a writable cell", () => {
  const s = setup("", false, { linkable: true });
  try {
    const link = s.find("Link (two-way)");
    expect(link).toBeTruthy();
    expect(link.isEnabled()).toBe(false);
    s.change("Source object", "count");
    expect(link.isEnabled()).toBe(true);
    s.change("Link (two-way)", "", true);
    expect(s.editor.twoWay.get()).toBe(true);
    // A transform cannot write back.
    s.change("Transform value", "", true);
    expect(s.editor.twoWay.get()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("a row without Link (a command's) shows no Link checkbox", () => {
  const s = setup("", false, { linkable: false });
  try {
    expect(s.query("Link (two-way)")).toBeUndefined();
  } finally {
    s.dispose();
  }
});

const listSource = (property: string, fits: boolean): BindingSource => ({
  ...source,
  object: "contacts",
  path: [property],
  property,
  expression: `contacts.${property}`,
  valueExpression: `contacts.${property}`,
  writable: false,
  fits,
});
test("picking an object takes its first source that fits; the rest are offered dimmed", () => {
  const s = setup("", false, { sources: [listSource("count", false), listSource("items", true)] });
  try {
    s.change("Source object", "contacts");
    expect(s.editor.expression.get()).toBe("contacts.items");
    const entries = (s.find("Property") as Select).getEntries();
    expect(entries).toContainEqual({ value: "contacts.items", label: "items" });
    expect(entries).toContainEqual({ value: "contacts.count", label: "count", muted: true });
  } finally {
    s.dispose();
  }
});

// The no-code lists fixture: a detail Input bound through the Store's selection.
const repo = join(import.meta.dir, "../..");
const library = await loadWrenLibrary(
  (p) => Bun.file(join(repo, p)).text(),
  APP_TABLE as AppsRegistry,
);
const lists = parseProject(
  readFileSync(join(repo, "test-fixtures/wrench/no-code-lists.wrench"), "utf8"),
);
const provider = wrenchLanguageProvider(
  () => lists,
  () => null,
  { service: () => service },
);
const service = createWrenLanguageService({ library: () => library, provider });
function listsContext(objectKey: string, expected: BindingContext["expected"], link = false) {
  const unit = `formula:${lists.forms[0].id}/${objectKey}`;
  return {
    doc: lists.forms[0].doc,
    scope: service.completionScope(unit),
    typeOf: (e: string) => service.resolve(unit, e, { line: 1, col: 1 })?.type ?? null,
    expected,
    records: new Set(lists.records.map((r) => r.name)),
    link,
  } satisfies BindingContext;
}

test("a record's field is picked a level at a time, through the cell that holds it", () => {
  const context = listsContext(
    "c_nameInput/value",
    { kind: "value", type: { kind: "class", name: "String" } },
    true,
  );
  const s = setup("", false, { sources: bindingSources(context), context, linkable: true });
  try {
    s.change("Source object", "contacts");
    expect(s.editor.expression.get()).toBe("contacts.selection.value.name");
    expect((s.find("Property") as Select).getValue()).toBe("contacts.selection");
    const field = s.find("Field") as Select;
    expect(field.getValue()).toBe("contacts.selection.value.name");
    // The level's own value is one of its choices.
    s.change("Field", "contacts.selection");
    expect(s.editor.expression.get()).toBe("contacts.selection");
  } finally {
    s.dispose();
  }
});

test("a drilled binding reopens on its levels; a Selected row hides Transform", () => {
  const context = listsContext("c_people/selected", {
    kind: "cell",
    item: { kind: "class", name: "Contact" },
  });
  const s = setup("contacts.selection", false, {
    sources: bindingSources(context),
    context,
    linkable: true,
  });
  try {
    expect((s.find("Source object") as Select).getValue()).toBe("contacts");
    expect((s.find("Property") as Select).getValue()).toBe("contacts.selection");
    expect(s.find("Transform value").isVisible()).toBe(false);
  } finally {
    s.dispose();
  }
});

test("a level's own value is offered plain: no chevron, dimmed when it does not fit", () => {
  const context = listsContext(
    "c_nameInput/value",
    { kind: "value", type: { kind: "class", name: "String" } },
    true,
  );
  const s = setup("", false, { sources: bindingSources(context), context, linkable: true });
  try {
    s.change("Source object", "contacts");
    const property = (s.find("Property") as Select).getEntries();
    expect(property).toContainEqual({
      value: "contacts.selection",
      label: "selection",
      trailingIcon: "chevron-right",
    });
    const itself = (s.find("Field") as Select).getEntries()[0];
    expect(itself).toEqual({ value: "contacts.selection", label: "(itself)", muted: true });
  } finally {
    s.dispose();
  }
});

test("an unbound row offers Bind to… (the picker) before Set Expression…; a bound row Edit Expression…", () => {
  expect(bindingMenuEntries(false)).toEqual([
    { label: "Bind to…", icon: "link", preferCustom: false },
    { label: "Set Expression…", icon: "script", preferCustom: true },
  ]);
  expect(bindingMenuEntries(true)).toEqual([
    { label: "Edit Expression…", icon: "script", preferCustom: true },
  ]);
});

test("Bind to… opens an unbound widget row in Source mode, ready to pick", () => {
  const [bindTo] = bindingMenuEntries(false);
  const s = setup(
    "",
    requiredFixtureValue(bindTo, "binding-editor.test.ts:278: expected bindTo").preferCustom,
  );
  try {
    expect(s.mode.getValue()).toBe("source");
    s.change("Source object", "count");
    expect(s.editor.expression.get()).toBe("count");
  } finally {
    s.dispose();
  }
});

test("Edit Expression… on a bound row keeps Custom, even for a formula the picker reads", () => {
  const [edit] = bindingMenuEntries(true);
  const s = setup(
    "count",
    requiredFixtureValue(edit, "binding-editor.test.ts:290: expected edit").preferCustom,
  );
  try {
    expect(s.mode.getValue()).toBe("custom");
    expect(s.editor.expression.get()).toBe("count");
  } finally {
    s.dispose();
  }
});

test("picking a level and picking its object end on the same binding on a linkable row", () => {
  const context = listsContext(
    "c_nameInput/value",
    { kind: "value", type: { kind: "class", name: "String" } },
    true,
  );
  const s = setup("", false, { sources: bindingSources(context), context, linkable: true });
  try {
    s.change("Source object", "contacts");
    const byObject = s.editor.expression.get();
    // Pick a different property, then the one the object pick chose.
    s.change("Property", "contacts.items");
    s.change("Property", "contacts.selection");
    expect(s.editor.expression.get()).toBe(byObject);
  } finally {
    s.dispose();
  }
});
