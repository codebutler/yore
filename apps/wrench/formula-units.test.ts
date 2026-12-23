import { requiredProperty } from "../../sdk/std/testing/required.ts";
// Properties formulas as language units (F16 § 11): each formula is a
// scratch unit the service resolves in its form's scope, indexed for
// references and rename; the formula rules — a static cycle, ↔ on a
// non-cell, a type that does not fit the row — are Problems on the unit.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import {
  addControl,
  blankForm,
  setBind,
  setSpec,
  setCode,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  replaceForm,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import type { TrayItemSpec } from "../../sdk/wren/runtime/tray-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";
import { bindingCycles, formulaUnitId, formulaUnits, parseFormulaUnit } from "./formula-units.ts";

const ROOT = join(import.meta.dir, "../..");
const library: WrenLibrary = await loadWrenLibrary(
  (path) => Bun.file(join(ROOT, path)).text(),
  APP_TABLE as AppsRegistry,
);

const count: TrayItemSpec = {
  id: "t_count",
  kind: "Signal",
  name: "count",
  type: "Num",
  value: "0",
  props: {},
};
const left: TrayItemSpec = {
  id: "t_left",
  kind: "Computed",
  name: "left",
  type: "Num",
  formula: "count.value * 2",
  props: {},
};

function project(mutate: (doc: WindowDoc) => WindowDoc): ProjectDoc {
  let doc = blankForm();
  doc = addControl(doc, "Text", { rect: { x: 10, y: 10 }, id: "c_status", name: "status" }).doc;
  doc = addControl(doc, "Checkbox", { rect: { x: 10, y: 40 }, id: "c_box", name: "doneBox" }).doc;
  doc = setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {\n}\n');
  doc = { ...doc, tray: [count, left] };
  return replaceForm(blankProject(), "f_1", mutate(doc));
}

function serviceFor(p: ProjectDoc) {
  const provider = wrenchLanguageProvider(
    () => p,
    () => null,
    { service: () => service },
  );
  const service = createWrenLanguageService({ library: () => library, provider });
  return service;
}

describe("formula units", () => {
  test("a spec's formulas (a table's column cells) see a typed item and appear in Problems", () => {
    const p = project((doc) => {
      doc = addControl(doc, "DataTable", {
        rect: { x: 20, y: 80 },
        id: "c_table",
        name: "people",
      }).doc;
      doc = setSpec(doc, "c_table", "columns", {
        source: "items",
        columns: [
          {
            id: "name",
            header: "Name",
            cell: "item.unknown",
            width: 140,
            align: "left",
            sortable: true,
          },
        ],
        rows: [],
      });
      doc = setBind(doc, "c_table", "items", { formula: "names" });
      return {
        ...doc,
        tray: [
          ...(doc.tray ?? []),
          {
            id: "t_names",
            kind: "Signal",
            name: "names",
            type: "List(of String)",
            value: '["Ada"]',
            props: {},
          },
        ],
      };
    });
    const service = serviceFor(p);
    const unit = "formula:f_1/c_table/spec:columns:name:cell";
    expect(formulaUnits(p).some((f) => f.id === unit)).toBe(true);
    expect(
      service
        .problems()
        .get(unit)
        ?.some((d) => d.code === "unknown-member"),
    ).toBe(true);
  });
  test("every bound row and tray formula is a unit with a round-trippable id", () => {
    const p = project((doc) =>
      setBind(doc, "c_status", "text", { formula: '"%(left.value) left"' }),
    );
    const ids = formulaUnits(p).map((u) => u.id);
    expect(ids).toEqual([
      "formula:f_1/c_status/text",
      "formula:f_1/t_count/value",
      "formula:f_1/t_left/formula",
    ]);
    expect(parseFormulaUnit(ids[0])).toEqual({ formId: "f_1", objectId: "c_status", key: "text" });
    expect(formulaUnitId({ formId: "f_1", objectId: "c_status", key: "text" })).toBe(ids[0]);
    expect(formulaUnits(p)[0]).toMatchObject({
      label: "Window1 ▸ status.Text",
      scratch: true,
      formula: true,
    });
  });

  test("a formula resolves in its form's scope: hover on a tray item, its type, and references through the form", () => {
    const p = project((doc) =>
      setBind(doc, "c_status", "text", { formula: '"%(left.value) left"' }),
    );
    const service = serviceFor(p);
    const unit = "formula:f_1/c_status/text";
    expect(service.hover(unit, "left", { line: 1, col: 4 })?.text).toContain("left");
    expect(service.expressionType(unit)).toEqual({ kind: "class", name: "String" });
    // Only what is certain is typed: an operator expression says nothing.
    expect(service.expressionType("formula:f_1/t_left/formula")).toBeNull();
    expect(service.expressionType("formula:f_1/t_count/value")).toEqual({
      kind: "class",
      name: "Num",
    });
    // Find Code Uses on the chip lists the formula.
    const refs = service.referencesOf({
      key: "provider:control:f_1:t_left",
      name: "left",
      kind: "object",
      owner: "Window1",
      definition: { kind: "provider", ref: "control:f_1:t_left" },
      fixed: null,
    });
    expect(refs.references.some((r) => r.unit === unit)).toBe(true);
    expect(service.problems().get(unit)).toEqual([]);
  });

  test("a text row takes what its setter takes: styled runs, not a list of numbers", () => {
    const names: TrayItemSpec = { ...count, id: "t_runs", name: "runs", value: "[]" };
    const problems = (type: string) => {
      const p = project((doc) => ({
        ...setBind(doc, "c_status", "text", { formula: "runs.value" }),
        tray: [{ ...names, type }],
      }));
      return serviceFor(p)
        .diagnostics("formula:f_1/c_status/text")
        .map((d) => d.code);
    };
    expect(problems("List(of String or Run)")).toEqual([]);
    expect(problems("List(of Num)")).toEqual(["formula-type"]);
  });

  test("the rules: a type that does not fit the row, ↔ on a non-cell, and a cycle", () => {
    const p = project((doc) => {
      doc = setBind(doc, "c_status", "text", { formula: "count.value" });
      doc = setBind(doc, "c_box", "checked", { formula: "left", twoWay: true });
      return doc;
    });
    const service = serviceFor(p);
    const text = service.diagnostics("formula:f_1/c_status/text");
    expect(text.map((d) => d.code)).toEqual(["formula-type"]);
    expect(text[0].message).toBe("Num where the row takes String.");
    const checked = service.diagnostics("formula:f_1/c_box/checked");
    expect(checked.map((d) => d.code)).toContain("not-linkable");
    // A cycle: left reads total, total reads left.
    const looped = project((doc) => ({
      ...doc,
      tray: [
        { ...left, formula: "total.value + 1" },
        { id: "t_total", kind: "Computed", name: "total", formula: "left.value * 2", props: {} },
      ],
    }));
    const cycles = bindingCycles("f_1", looped.forms[0].doc);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].path).toMatch(/left → total → left|total → left → total/);
    const loopedService = serviceFor(looped);
    expect(loopedService.diagnostics("formula:f_1/t_left/formula").map((d) => d.code)).toContain(
      "binding-cycle",
    );
    // A control's bound row reading a chip that reads the control's row.
    const through = project((doc) => {
      doc = setBind(doc, "c_status", "text", { formula: "left.value.toString" });
      return { ...doc, tray: [{ ...left, formula: "status.text.count" }] };
    });
    expect(bindingCycles("f_1", through.forms[0].doc)[0]?.path).toMatch(
      /status → left → status|left → status → left/,
    );
  });
});

describe("a Repeater's template (F16 § 6.3, § 6.4)", () => {
  const todoForm = async () =>
    (await import("../../sdk/wren/runtime/project-model.ts")).parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "todo-form.wrench"),
      ).text(),
    );

  test("a template formula sees item (typed from Items) and index; the row's own units are clean", async () => {
    const p = await todoForm();
    const svc = serviceFor(p);
    const unit = formulaUnitId({ formId: "f_1", objectId: "c_done", key: "text" });
    expect(svc.diagnostics(unit)).toEqual([]);
    expect(svc.hover(unit, "item", { line: 1, col: 1 })?.text).toContain("Todo");
    expect(svc.expressionType(unit)).toEqual({
      kind: "class",
      name: "Signal",
      args: [{ kind: "class", name: "String" }],
    });
    expect(svc.hover(unit, "index", { line: 1, col: 1 })?.text).toContain("Num");
    // Outside a Repeater, `item` is nobody's.
    const status = formulaUnitId({ formId: "f_1", objectId: "c_status", key: "text" });
    expect(svc.hover(status, "item", { line: 1, col: 1 })).toBeNull();
  });

  test("a row control's handler may declare the item and index after the event, and no more", async () => {
    const p = await todoForm();
    const form = p.forms[0];
    const svc = serviceFor(p);
    expect(svc.diagnostics("f_1").map((d) => d.code)).toEqual([]);
    const remove = requiredProperty(
      (await import("./language-provider.ts")).wrenchLanguageProvider(() => p),
      "handlers",
      "a row control's handler may declare the item and index after the event, and no more requires stable method handlers",
    )
      .handlers("f_1")
      .find((h) => h.object === "removeButton" && h.event === "Click");
    expect(remove?.extra).toEqual(["item as Todo", "index as Num"]);
    const greedy = replaceForm(
      p,
      "f_1",
      setCode(
        form.doc,
        form.doc.code.replace(
          "removeClick(e as PressSample(of Button), item as Todo) {",
          "removeClick(e as PressSample(of Button), item as Todo, index as Num, more) {",
        ),
      ),
    );
    const codes = serviceFor(greedy)
      .diagnostics("f_1")
      .map((d) => [d.code, d.message]);
    expect(codes).toEqual([
      [
        "handler-mismatch",
        "removeClick handles removeButton's Click, which passes 3 values (item as Todo, index as Num after the event): a handler takes at most 3 parameters.",
      ],
    ]);
    const wrongItem = replaceForm(
      p,
      "f_1",
      setCode(form.doc, form.doc.code.replace("item as Todo", "item as String")),
    );
    expect(
      serviceFor(wrongItem)
        .diagnostics("f_1")
        .map((d) => [d.code, d.message]),
    ).toEqual([["handler-mismatch", "removeButton's Click passes a Todo, which is not a String."]]);
  });
});
