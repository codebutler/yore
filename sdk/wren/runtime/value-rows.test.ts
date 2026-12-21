// A control whose widget declares a structured design property
// (`@wren-spec`) and rows that are values (`@wren-rows`): the toolkit's
// DataTable, and the same declarations under another name. Nothing here
// (or in the runtime) reads the name DataTable: the specs, the Items and
// Selected rows and the row values all come from the declarations.

import { describe, expect, test } from "bun:test";
import type { DataTable } from "../../gui/lists.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import type { DesignerControl } from "../bindings/designer.ts";
import { DataTableDesign } from "../generated/designer/DataTable.ts";
import { controlMetadata } from "./controls/metadata.ts";
import {
  addControl,
  blankForm,
  parseFormRecord,
  serializeForm,
  setBind,
  setSpec,
} from "./form-model.ts";
import { formDesigned } from "./prelude.ts";
import { buildClassSource, rowBuilderName } from "./control-source.ts";
import { slotNames as slotNamesOf } from "./control-tree.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { readYaml } from "./project-yaml.ts";
import {
  parseSpecs,
  rowValueSource,
  sketchRows,
  specFormulaText,
  specFormulas,
  withSpecFormula,
} from "./spec-model.ts";
import { startTestRun } from "./test-run.ts";
import { required as requireFixture } from "../../std/testing/required.ts";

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

/** The text of every body cell a table shows, row by row. */
function cellTexts(table: WidgetNode): string[][] {
  const body = table.childNodes[0]?.childNodes[1];
  return (body?.childNodes ?? []).map((row) =>
    row.childNodes.map((cell) => cell.state.content.text ?? ""),
  );
}

describe("a designed table", () => {
  test("a new control gets its specs' defaults; designed columns and static rows survive serialization and configure the run", async () => {
    expect(tableForm().controls[0].specs).toEqual({
      columns: requireFixture(
        DataTableDesign.specs,
        "value-rows.test.ts:61: expected DataTableDesign.specs",
      )[0].default,
    });
    const doc = setSpec(tableForm(), "c_table", "columns", {
      source: "static",
      persistKey: "contacts-grid",
      columns: [column, { ...column, id: "age", header: "Age", valueType: "number" }],
      rows: [
        { id: "ada", cells: { name: "Ada", age: 36 } },
        { id: "grace", cells: { name: "Grace", age: 85 } },
      ],
    });
    const saved = serializeForm(doc);
    expect(saved).toContain("specs:");
    expect(saved).not.toMatch(/^\s+table:/m);
    const reopened = parseFormRecord(readYaml(saved) as Record<string, unknown>);
    expect(reopened.controls[0].specs).toEqual(doc.controls[0].specs);
    const run = await startTestRun(replaceForm(blankProject(), "f_1", reopened));
    try {
      await run.vm.interpret("System.print(Windows.Window1.people.visibleRowIds())");
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("[ada, grace]");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a control field this reader does not know is refused, naming it: never dropped on the next save", () => {
    const saved = readYaml(serializeForm(tableForm())) as Record<string, unknown>;
    const control = (saved.controls as Record<string, unknown>[])[0];
    // The shape an older Wrench wrote a table's columns in.
    const old = {
      ...saved,
      controls: [{ ...control, table: { source: "items", columns: [], rows: [] } }],
    };
    expect(() => parseFormRecord(old)).toThrow("controls[0].table is not a control field");
    // Any other unknown field, the same way.
    const bogus = { ...saved, controls: [{ ...control, bogus: 1 }] };
    expect(() => parseFormRecord(bogus)).toThrow("controls[0].bogus is not a control field");
    // What the writer writes reads back.
    expect(parseFormRecord(saved).controls[0].specs).toEqual(control.specs);
  });

  test("a stored spec that does not fit its schema is refused, naming it", () => {
    expect(() =>
      parseSpecs(
        "DataTable",
        { columns: { source: "static", columns: [], rows: [], extra: 1 } },
        "c",
      ),
    ).toThrow("c.columns.extra is not a field.");
    expect(() => parseSpecs("DataTable", { widths: {} }, "c")).toThrow("has no spec widths");
    // A left-out spec is its default.
    expect(parseSpecs("DataTable", {}, "c")).toEqual({
      columns: requireFixture(
        DataTableDesign.specs,
        "value-rows.test.ts:113: expected DataTableDesign.specs",
      )[0].default,
    });
  });

  test("Items fill value rows kept by identity; a field edit changes its cell, never its row's id", async () => {
    let doc = setSpec(tableForm(), "c_table", "columns", {
      source: "items",
      columns: [
        { ...column, cell: "item.name.value" },
        { ...column, id: "age", header: "Age", cell: "item.age", sort: "" },
      ],
      rows: [],
    });
    doc = setBind(doc, "c_table", "items", { formula: "names" });
    doc = {
      ...doc,
      code: `${doc.code}\nclass Person {\n  construct new(name, age) {\n    _name = Signal.new(name)\n    _age = age\n  }\n  name { _name }\n  age { _age }\n}\n`,
      tray: [
        {
          id: "t_names",
          kind: "Signal",
          name: "names",
          type: "List(of Person)",
          value: '[Person.new("Ada", 36), Person.new("Grace", 85)]',
          props: {},
        },
      ],
    };
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      expect(run.vm.errors()).toEqual([]);
      const ids = async () => {
        await run.vm.interpret("System.print(Windows.Window1.people.visibleRowIds())");
        return run.vm.output().trim().split("\n").at(-1);
      };
      expect(await ids()).toBe("[1, 2]");
      expect(cellTexts(run.widget("people"))).toEqual([
        ["Ada", "36"],
        ["Grace", "85"],
      ]);
      await run.vm.interpret(
        'Windows.Window1.names.set([Windows.Window1.names.value[1], Windows.Window1.names.value[0], Person.new("Lin", 7)])',
      );
      expect(await ids()).toBe("[2, 1, 3]");
      // A field the formula reads: its cell follows, the row keeps its id.
      await run.vm.interpret('Windows.Window1.names.value[1].name.set("Ada L.")');
      expect(await ids()).toBe("[2, 1, 3]");
      expect(cellTexts(run.widget("people"))).toEqual([
        ["Grace", "85"],
        ["Ada L.", "36"],
        ["Lin", "7"],
      ]);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("Selected is linked two ways: the cell picks, a pick in code reaches the cell, a changed copy drops the pick", async () => {
    let doc = setSpec(tableForm(), "c_table", "columns", {
      source: "items",
      columns: [{ ...column, cell: "item" }],
      rows: [],
    });
    doc = setBind(doc, "c_table", "items", { formula: "names" });
    doc = setBind(doc, "c_table", "selected", { formula: "picked", twoWay: true });
    doc = {
      ...doc,
      tray: [
        {
          id: "t_names",
          kind: "Signal",
          name: "names",
          type: "List(of String)",
          value: '["Ada", "Grace", "Ada"]',
          props: {},
        },
        {
          id: "t_picked",
          kind: "Signal",
          name: "picked",
          type: "String or Null",
          value: "null",
          props: {},
        },
      ],
    };
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    const last = async (code: string) => {
      await run.vm.interpret(`System.print(${code})`);
      return run.vm.output().trim().split("\n").at(-1);
    };
    try {
      expect(run.vm.errors()).toEqual([]);
      // Two equal strings are two rows.
      expect(await last("Windows.Window1.people.visibleRowIds()")).toBe("[1, 2, 3]");
      // The cell picks the row holding its item.
      await run.vm.interpret('Windows.Window1.picked.set("Grace")');
      expect(await last("Windows.Window1.people.getSelectedKey()")).toBe("2");
      // The user's click on a row reaches the cell.
      const table = run.widget("people") as DataTable;
      await run.click(
        requireFixture(
          table.rowWidget("1"),
          'value-rows.test.ts:214: expected table.rowWidget("1")',
        ),
        true,
      );
      expect(await last("Windows.Window1.picked.value")).toBe("Ada");
      expect(await last("Windows.Window1.people.getSelectedKey()")).toBe("1");
      // A pick in code reaches the cell and selectedItem.
      await run.vm.interpret('Windows.Window1.people.selectedKey = "3"');
      expect(await last("Windows.Window1.picked.value")).toBe("Ada");
      expect(await last("Windows.Window1.people.selectedItem")).toBe("Ada");
      // The picked item replaced by a changed copy: the pick drops, never
      // moving to the neighbour.
      await run.vm.interpret('Windows.Window1.names.set(["Ada", "Grace", "Ada!"])');
      expect(await last("Windows.Window1.picked.value")).toBe("null");
      expect(await last("Windows.Window1.people.selectedItem")).toBe("null");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a Record Store supplies the rows and its selection cell", async () => {
    let doc = setSpec(tableForm(), "c_table", "columns", {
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
      await run.vm.interpret("System.print(Windows.Window1.people.visibleRowIds())");
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("[1]");
      await run.vm.interpret(
        "Windows.Window1.contacts.selection.set(Windows.Window1.contacts.items.value[0])",
      );
      await run.vm.interpret("System.print(Windows.Window1.people.getSelectedKey())");
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("1");
      expect(run.vm.errors()).toEqual([]);
      // In code, the same table follows a Store's items with a block of its own.
      await run.vm.interpret(
        'Windows.Window1.people.items(Windows.Window1.contacts.items) {|c| {"cells": [c.name.value + "!"]} }',
      );
      expect(run.vm.errors()).toEqual([]);
      expect(cellTexts(run.widget("people"))).toEqual([["Ada!"]]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("the declarations, under another name", () => {
  /** A control under another name that declares the same specs and rows. */
  const ledger: DesignerControl = { ...DataTableDesign, widget: "Ledger" };
  const lookup = (type: string) => (type === "Ledger" ? ledger : null);
  const spec = requireFixture(ledger.specs, "value-rows.test.ts:285: expected ledger.specs")[0];
  const value = {
    source: "items",
    columns: [
      { ...column, id: "who", cell: "item.name", sort: "" },
      { ...column, id: "when", cell: "item.at", sort: "item.stamp" },
    ],
    rows: [],
  };

  test("its Items and Selected rows come from @wren-rows, without a template's Rows", () => {
    const rows = controlMetadata(ledger).props.map((p) => p.label);
    expect(rows).toEqual<unknown>(expect.arrayContaining(["Items", "Selected"]));
    expect(rows).not.toContain("Rows");
    expect(controlMetadata(ledger).repeats).toBeUndefined();
    const { rowValues: _, ...plain } = ledger;
    expect(controlMetadata(plain).props.map((p) => p.label)).not.toContain("Items");
  });

  test("its formulas are listed, read and rewritten by key, and make each row value", () => {
    expect(specFormulas(spec, value).map((f) => [f.key, f.text])).toEqual([
      ["spec:columns:who:cell", "item.name"],
      ["spec:columns:when:cell", "item.at"],
      ["spec:columns:who:sort", ""],
      ["spec:columns:when:sort", "item.stamp"],
    ]);
    expect(specFormulaText("Ledger", { columns: value }, "spec:columns:when:sort", lookup)).toBe(
      "item.stamp",
    );
    const renamed = withSpecFormula(spec, value, "spec:columns:who:cell", "item.title");
    expect(specFormulaText("Ledger", { columns: renamed }, "spec:columns:who:cell", lookup)).toBe(
      "item.title",
    );
    // An empty sort formula falls back to its cell's (`or=cell`).
    expect(rowValueSource("Ledger", { columns: value }, "", lookup)).toBe(
      '{|item, index|\n  return {"cells": [WrenchBind_.value_(item.name), WrenchBind_.value_(item.at)], "sortKeys": [WrenchBind_.plain_(item.name), WrenchBind_.value_(item.stamp)]}\n}',
    );
  });

  test("a designer sketches its rows from its formulas, dimming the copies through the declared field", () => {
    expect(sketchRows(ledger, { columns: value }, true)).toEqual([
      { id: "sketch1", cells: ["= item.name", "= item.at"] },
      { id: "sketch2", cells: ["= item.name", "= item.at"], muted: true },
      { id: "sketch3", cells: ["= item.name", "= item.at"], muted: true },
    ]);
    // Its rows from Items (`@wren-rows-from`), nothing bound and nothing
    // written: blank sketch rows, as before anything is written.
    const blank = { ...value, columns: value.columns.map(({ cell: _c, sort: _s, ...c }) => c) };
    expect(sketchRows(ledger, { columns: blank }, false)).toEqual([
      { id: "sketch1", cells: ["…", "…"] },
      { id: "sketch2", cells: ["…", "…"], muted: true },
      { id: "sketch3", cells: ["…", "…"], muted: true },
    ]);
    // Its rows its own (a static Source): no sketch, even with Items bound
    // and formulas written; its own rows show.
    expect(sketchRows(ledger, { columns: { ...value, source: "static" } }, true)).toBeNull();
    // A control whose specs do not say where its rows come from: Items bound
    // or a formula written decides.
    const unsaid: DesignerControl = {
      ...ledger,
      specs: requireFixture(ledger.specs, "value-rows.test.ts:345: expected ledger.specs").map(
        ({ rowsFrom: _, ...s }) => s,
      ),
    };
    expect(sketchRows(unsaid, { columns: { ...blank, source: "static" } }, false)).toBeNull();
    expect(sketchRows(unsaid, { columns: { ...blank, source: "static" } }, true)).toHaveLength(3);
    const { dim: _, ...undimmed } = requireFixture(
      ledger.rowValues,
      "value-rows.test.ts:349: expected ledger.rowValues",
    );
    expect(sketchRows({ ...ledger, rowValues: undimmed }, { columns: value }, true)?.[1]).toEqual({
      id: "sketch2",
      cells: ["= item.name", "= item.at"],
    });
  });

  test("the run hands it its specs and follows its Items through the declared members", () => {
    const controls = [
      {
        id: "c_l",
        name: "ledger",
        type: "Ledger",
        specs: { columns: value },
        binds: {
          items: { formula: "entries" },
          selected: { formula: "picked", twoWay: true as const },
        },
      },
    ];
    const [designed] = formDesigned(controls, lookup);
    expect(requireFixture(designed, "value-rows.test.ts:370: expected designed").specs).toEqual([
      { member: "design", value },
    ]);
    expect(
      requireFixture(designed, "value-rows.test.ts:371: expected designed").rows,
    ).toMatchObject({
      items: "items",
      selected: "selectedItem",
      itemsFormula: "entries",
      selectedFormula: "picked",
    });
    // Without the declarations, nothing.
    expect(formDesigned(controls, () => null)).toEqual([]);
    // A static Source keeps its own rows: no Items fill, whatever is bound.
    const [still] = formDesigned(
      [{ ...controls[0], specs: { columns: { ...value, source: "static" } } }],
      lookup,
    );
    expect(requireFixture(still, "value-rows.test.ts:384: expected still").rows).toBeUndefined();
  });
});

describe("a designed cell template", () => {
  /** A table of people whose Name column is a designed cell: a label bound
   *  to the item and a button whose handler gets the row's item and place. */
  function templateForm() {
    let doc = setSpec(tableForm(), "c_table", "columns", {
      source: "items",
      columns: [
        { ...column, cell: "", template: true },
        { ...column, id: "age", header: "Age", cell: "item.age", sort: "" },
      ],
      rows: [],
    });
    doc = setBind(doc, "c_table", "items", { formula: "names" });
    doc = addControl(doc, "Text", {
      id: "c_label",
      name: "nameLabel",
      parent: "c_table",
      slot: "name",
      rect: { x: 0, y: 0, width: 100, height: 18 },
    }).doc;
    doc = addControl(doc, "Button", {
      id: "c_pick",
      name: "pickButton",
      parent: "c_table",
      slot: "name",
      rect: { x: 104, y: 0, width: 40, height: 18 },
    }).doc;
    doc = setBind(doc, "c_label", "text", { formula: "item.name.value" });
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_pick" ? { ...c, handlers: { Click: "pickClick" } } : c,
      ),
      code:
        'import "gui/toolkit" for Window\n\nclass Window1 is Window {\n  pickClick(e, item, index) {\n    System.print("picked %(item.name.value) at %(index)")\n  }\n}\n' +
        "class Person {\n  construct new(name, age) {\n    _name = Signal.new(name)\n    _age = age\n  }\n  name { _name }\n  age { _age }\n}\n",
      tray: [
        {
          id: "t_names",
          kind: "Signal",
          name: "names",
          type: "List(of Person)",
          value: '[Person.new("Ada", 36), Person.new("Grace", 85)]',
          props: {},
        },
      ],
    };
    return doc;
  }

  test("the template's controls are the cell's, not the form's; its column's spec rows say nothing", () => {
    const doc = templateForm();
    expect(slotNamesOf(doc.controls[0])).toEqual(["name"]);
    expect(doc.controls.find((c) => c.id === "c_label")?.slot).toBe("name");
    const source = buildClassSource({
      name: "Window1",
      kind: "form",
      controls: doc.controls,
      frame: { width: 400, height: 300 },
      backColor: null,
    });
    // One cell builder for the template column, none for the plain one.
    expect(source).toContain(`static ${rowBuilderName("c_table#name")}(form, item, index)`);
    expect(source).not.toContain(rowBuilderName("c_table#age"));
    // The form itself builds no template control.
    const build = source.slice(0, source.indexOf(rowBuilderName("c_table#name")));
    expect(build).not.toContain('"c_label"');
  });

  test("a column that stops being designed, or goes, takes its cell's controls with it in the same edit", () => {
    const doc = templateForm();
    const ids = (d: typeof doc) => d.controls.map((c) => c.id);
    const columns = (template: boolean, keep = true) => ({
      source: "items",
      columns: [
        ...(keep ? [{ ...column, cell: "item.name.value", template }] : []),
        { ...column, id: "age", header: "Age", cell: "item.age", sort: "" },
      ],
      rows: [],
    });
    // Another spec change (a header) keeps the cell's controls.
    const renamed = setSpec(doc, "c_table", "columns", {
      ...columns(true),
      columns: columns(true).columns.map((c) => (c.id === "age" ? { ...c, header: "Years" } : c)),
    });
    expect(ids(renamed)).toEqual(["c_table", "c_label", "c_pick"]);
    // Unchecking Designed cell removes them, and so does removing the column.
    expect(ids(setSpec(doc, "c_table", "columns", columns(false)))).toEqual(["c_table"]);
    expect(ids(setSpec(doc, "c_table", "columns", columns(true, false)))).toEqual(["c_table"]);
    // A child with no slot sits in the first template column, so it stays.
    const slotless = {
      ...doc,
      controls: doc.controls.map((c) => (c.id === "c_pick" ? { ...c, slot: undefined } : c)),
    };
    expect(
      ids(setSpec(slotless, "c_table", "columns", renamed.controls[0].specs?.columns ?? null)),
    ).toEqual(["c_table", "c_label", "c_pick"]);
  });

  test("cells are built per row, kept by item identity, follow their item and go with their row", async () => {
    const run = await startTestRun(replaceForm(blankProject(), "f_1", templateForm()));
    try {
      expect(run.vm.errors()).toEqual([]);
      const labels = () =>
        run.rows("people").map((r) => run.get(requireFixture(r.nameLabel, "label"), "text"));
      expect(labels()).toEqual(["Ada", "Grace"]);
      expect(cellTexts(run.widget("people")).map((r) => r[1])).toEqual(["36", "85"]);
      const before = run.rows("people").map((r) => r.nameLabel);
      // A reorder and a new item: the kept items keep their cells.
      await run.vm.interpret(
        'Windows.Window1.names.set([Windows.Window1.names.value[1], Windows.Window1.names.value[0], Person.new("Lin", 7)])',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(labels()).toEqual(["Grace", "Ada", "Lin"]);
      const after = run.rows("people").map((r) => r.nameLabel);
      expect(after.slice(0, 2)).toEqual([before[1], before[0]]);
      // A field the binding reads: the cell follows.
      await run.vm.interpret('Windows.Window1.names.value[1].name.set("Ada L.")');
      await run.settled();
      expect(labels()).toEqual(["Grace", "Ada L.", "Lin"]);
      // A handler gets the row's item and its place now.
      expect(
        await run.fire(requireFixture(run.rows("people")[1].pickButton, "pick"), "Click"),
      ).toBe(0);
      expect(run.vm.output()).toContain("picked Ada L. at 1\n");
      // An item that leaves takes its cell (and its binding) with it.
      await run.vm.interpret("Windows.Window1.names.set([Windows.Window1.names.value[2]])");
      await run.settled();
      expect(labels()).toEqual(["Lin"]);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});
