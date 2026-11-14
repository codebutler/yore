import { expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  parseFormRecord,
  serializeForm,
  setBind,
  setDataTable,
} from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { readYaml } from "./project-yaml.ts";
import { startTestRun } from "./test-run.ts";

const column = {
  id: "name",
  header: "Name",
  cell: "item",
  width: 160,
  align: "left" as const,
  sortable: true,
};

function tableForm() {
  return addControl(blankForm(), "DataTable", {
    id: "c_table",
    name: "people",
    rect: { x: 10, y: 10 },
  }).doc;
}

test("designed columns and static rows survive serialization and configure the run", async () => {
  const doc = setDataTable(tableForm(), "c_table", {
    source: "static",
    persistKey: "contacts-grid",
    columns: [column, { ...column, id: "age", header: "Age", valueType: "number" }],
    rows: [
      { id: "ada", cells: { name: "Ada", age: 36 } },
      { id: "grace", cells: { name: "Grace", age: 85 } },
    ],
  });
  const saved = serializeForm(doc);
  const reopened = parseFormRecord(readYaml(saved) as Record<string, unknown>);
  expect(reopened.controls[0].table).toEqual(doc.controls[0].table);
  const run = await startTestRun(replaceForm(blankProject(), "f_1", reopened));
  try {
    await run.vm.interpret("System.print(Forms.Form1.people.visibleRowIds())");
    expect(run.vm.output().trim().split("\n").at(-1)).toBe("[ada, grace]");
    expect(run.vm.errors()).toEqual([]);
  } finally {
    await run.vm.dispose();
  }
});

test("Items binding projects live rows and keeps IDs across reorder", async () => {
  let doc = setDataTable(tableForm(), "c_table", {
    source: "items",
    columns: [{ ...column, cell: "item.name" }],
    rows: [],
  });
  doc = setBind(doc, "c_table", "items", { formula: "names" });
  doc = setBind(doc, "c_table", "selected", { formula: "picked", twoWay: true });
  doc = {
    ...doc,
    code: `${doc.code}\nclass Person {\n  construct new(name) { _name = name }\n  name { _name }\n}\n`,
    tray: [
      {
        id: "t_names",
        kind: "Signal",
        name: "names",
        type: "List(of Person)",
        value: '[Person.new("Ada"), Person.new("Grace")]',
        props: {},
      },
      {
        id: "t_picked",
        kind: "Signal",
        name: "picked",
        type: "Person or Null",
        value: "null",
        props: {},
      },
    ],
  };
  const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
  try {
    expect(run.vm.errors()).toEqual([]);
    await run.vm.interpret("System.print(Forms.Form1.people.visibleRowIds())");
    expect(run.vm.output().trim().split("\n").at(-1)).toBe("[0, 1]");
    await run.vm.interpret(
      'Forms.Form1.names.set([Forms.Form1.names.value[1], Forms.Form1.names.value[0], Person.new("Lin")])',
    );
    await run.vm.interpret("System.print(Forms.Form1.people.visibleRowIds())");
    expect(run.vm.output().trim().split("\n").at(-1)).toBe("[1, 0, 2]");
    await run.vm.interpret("Forms.Form1.picked.set(Forms.Form1.names.value[0])");
    expect(run.vm.errors()).toEqual([]);
  } finally {
    await run.vm.dispose();
  }
});

test("a Record Store supplies designed columns and its selection cell", async () => {
  let doc = setDataTable(tableForm(), "c_table", {
    source: "items",
    columns: [{ ...column, cell: "item.name.value" }],
    rows: [],
  });
  doc = setBind(doc, "c_table", "items", { formula: "contacts" });
  doc = setBind(doc, "c_table", "selected", { formula: "contacts.selection", twoWay: true });
  doc = {
    ...doc,
    tray: [
      {
        id: "t_contacts",
        kind: "Store",
        name: "contacts",
        of: "Person",
        props: { initial: '[{"name":"Ada"}]' },
      },
    ],
  };
  const project = {
    ...replaceForm(blankProject(), "f_1", doc),
    records: [
      { id: "r_person", name: "Person", fields: [{ name: "name", type: "String" }], rules: [] },
    ],
  };
  const run = await startTestRun(project);
  try {
    expect(run.vm.errors()).toEqual([]);
    await run.vm.interpret("System.print(Forms.Form1.people.visibleRowIds())");
    expect(run.vm.output().trim().split("\n").at(-1)).toBe("[0]");
    await run.vm.interpret(
      "Forms.Form1.contacts.selection.set(Forms.Form1.contacts.items.value[0])",
    );
    expect(run.vm.errors()).toEqual([]);
  } finally {
    await run.vm.dispose();
  }
});
