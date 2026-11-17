// A tray kind's formula row is whatever row its class declares with role
// formula — never a row keyed "formula". A fixture kind whose formula row is
// keyed `expr` is bound, cleared, renamed through and diagnosed by that key.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { createLinkedSteps } from "../../sdk/lib/history/linked.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { wrenTrayDeclarations } from "../../sdk/wren/gen/tray-kinds.ts";
import { BUILTIN_CONTROLS } from "../../sdk/wren/runtime/controls/registry.ts";
import { blankProject } from "../../sdk/wren/runtime/project-read.ts";
import { replaceForm, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import {
  TRAY_KINDS_ALL,
  trayRowValue,
  type TrayItemSpec,
  type TrayKindSpec,
} from "../../sdk/wren/runtime/tray-model.ts";
import { cordsFor } from "./cords.ts";
import { formFormulaUnits, formulaUnitId } from "./formula-units.ts";
import { formulaProblems, wrenchLanguageProvider } from "./language-provider.ts";
import { createProjectStore } from "./project-store.ts";
import { createWrenchRefactor } from "./refactor.ts";
import { trayFormulaRow } from "./tray-type.ts";
import { required as requireFixture } from "../../sdk/std/testing/required.ts";

/** A formula kind whose formula row is keyed `expr`, in a module of its own. */
const EXPR_SOURCE = `#tray(label = "Expr", icon = "chart-line", description = "A fixture formula.", make = "tray_")
#trayRow(key = "expr", label = "Expression", role = "formula", description = "Its formula.")
#connect
class Expr {
  construct new(fn) { _fn = fn }
  static tray_(rows) { Expr.new(rows["expr"]) }
  value { _fn.call() }
}
`;
const decl = wrenTrayDeclarations([
  { module: "fixture/expr", file: "fixture/expr.wren", source: EXPR_SOURCE },
]);
const EXPR = decl.kinds[0];

// The catalog is generated from the library modules; the fixture joins it
// for these tests only (nothing in Wrench or the runtime is told its name).
const catalog = TRAY_KINDS_ALL as TrayKindSpec[];
beforeAll(() => {
  catalog.push(EXPR);
});
afterAll(() => {
  catalog.splice(catalog.indexOf(EXPR), 1);
});

const count: TrayItemSpec = {
  id: "t_count",
  kind: "Signal",
  name: "count",
  type: "Num",
  value: "1",
  props: {},
};
const doubled: TrayItemSpec = {
  id: "t_doubled",
  kind: "Expr",
  name: "doubled",
  props: { expr: "count.value * 2" },
};

function project(tray: readonly TrayItemSpec[]): ProjectDoc {
  const p = blankProject();
  return replaceForm(p, "f_1", { ...p.forms[0].doc, tray: [...tray] });
}

describe("a tray kind's formula row, by its role", () => {
  test("the fixture is a kind whose formula row is keyed expr", () => {
    expect(decl.problems).toEqual([]);
    expect(trayFormulaRow(doubled)?.key).toBe("expr");
    expect(trayFormulaRow(count)).toBeNull();
  });

  test("its formula is a unit and a cord under that key", () => {
    const doc = project([count, doubled]).forms[0].doc;
    expect(formFormulaUnits("f_1", doc).find((u) => u.id.includes("t_doubled"))?.id).toBe(
      formulaUnitId({ formId: "f_1", objectId: "t_doubled", key: "expr" }),
    );
    expect(cordsFor("f_1", doc).map((c) => [c.target.id, c.key])).toContainEqual([
      "t_doubled",
      "expr",
    ]);
  });

  test("a cord dropped on it binds that key, and unbinding the cord clears it", () => {
    const store = requireFixture(
      createProjectStore(project([count, doubled])).storeOf("f_1"),
      'tray-formula-key.test.ts:93: expected createProjectStore(project([count, doubled])).storeOf("f_1")',
    );
    // What the designer's drop writes: the candidate's key, its formula row's.
    const key = requireFixture(
      trayFormulaRow(doubled),
      "tray-formula-key.test.ts:95: expected trayFormulaRow(doubled)",
    ).key;
    expect(store.setFormulaText("t_doubled", key, "count.value * 3", "Bind")).toBeNull();
    const item = () =>
      requireFixture(
        requireFixture(
          store.doc.get().tray,
          "tray-formula-key.test.ts:97: expected store.doc.get().tray",
        ).find((t) => t.id === "t_doubled"),
        'tray-formula-key.test.ts:97: expected store.doc.get().tray!.find((t) => t.id === "t_doubled")',
      );
    expect(trayRowValue(item(), "expr")).toBe("count.value * 3");
    // Unbinding clears the cord's own key.
    const cord = requireFixture(
      cordsFor("f_1", store.doc.get()).find((c) => c.target.id === "t_doubled"),
      'tray-formula-key.test.ts:100: expected cordsFor("f_1", store.doc.get()).find((c) => c.target.id === "t_doubled")',
    );
    expect(store.setFormulaText(cord.target.id, cord.key, "", "Clear")).toBeNull();
    expect(trayRowValue(item(), "expr")).toBe("");
    expect(store.setFormulaText("t_doubled", "formula", "1", "Bind")).toBe(
      "formula is not a formula row.",
    );
  });

  test("a diagnostic over it spans the text under that key", () => {
    const a: TrayItemSpec = { id: "t_a", kind: "Expr", name: "a", props: { expr: "b.value" } };
    const b: TrayItemSpec = { id: "t_b", kind: "Expr", name: "b", props: { expr: "a.value" } };
    const p = project([a, b]);
    const unit = formulaUnitId({ formId: "f_1", objectId: "t_a", key: "expr" });
    const found = formulaProblems(p, unit, BUILTIN_CONTROLS, null);
    expect(found.map((d) => [d.code, d.end])).toEqual([["binding-cycle", "b.value".length]]);
  });

  test("renaming what it names rewrites the text under that key", async () => {
    const ROOT = join(import.meta.dir, "../..");
    const library: WrenLibrary = await loadWrenLibrary(
      (path) => Bun.file(join(ROOT, path)).text(),
      APP_TABLE as AppsRegistry,
    );
    const store = createProjectStore(project([count, doubled]));
    const service = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => store.project.get()),
    });
    store.setRenameEngine(
      createWrenchRefactor({
        project: store,
        service: () => service,
        linked: createLinkedSteps(),
      }),
    );
    const form = requireFixture(
      store.storeOf("f_1"),
      'tray-formula-key.test.ts:135: expected store.storeOf("f_1")',
    );
    expect(form.renameObject("t_count", "total")).toBeNull();
    const item = requireFixture(
      requireFixture(
        form.doc.get().tray,
        "tray-formula-key.test.ts:137: expected form.doc.get().tray",
      ).find((t) => t.id === "t_doubled"),
      'tray-formula-key.test.ts:137: expected form.doc.get().tray!.find((t) => t.id === "t_doubled")',
    );
    expect(trayRowValue(item, "expr")).toBe("total.value * 2");
  });
});
