import { itemAt } from "../../sdk/std/array.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { loadWrenLibrary } from "../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { wrenchLanguageProvider } from "../wrench/language-provider.ts";
import { Engine, dispatchKey } from "./engine.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { setBind } from "../../sdk/wren/runtime/form-model.ts";
import {
  parseProject,
  replaceForm,
  serializeProject,
} from "../../sdk/wren/runtime/project-model.ts";
import { startProgramHost } from "../../sdk/wren/runtime/testing/program-host.ts";
import { createFakes } from "../../sdk/wren/runtime/testing/fakes.ts";

test("the installed Wren calculator agrees with the original arithmetic engine", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  expect(itemAt(project.project.app.entries, 0)?.startup).toBe("f_calc");
  expect(project.forms[0]?.doc.form.name).toBe("CalcForm");
  const calcState = project.modules.find((module) => module.name === "CalcState");
  expect(calcState).toBeDefined();
  const vm = await createTestVM({ stdlib: true });
  try {
    expect(
      await vm.interpret(
        requiredFixtureValue(
          calcState,
          "the installed Wren calculator agrees with the original arithmetic engine requires calcState",
        ).code,
      ),
    ).toBe(0);
    for (const expression of [
      "1/3",
      "1/100000000",
      "999999999999+1",
      "123456789012/7",
      "5/0",
      "1.2+3.4",
      "7*8-2",
    ]) {
      const original = new Engine();
      for (const key of expression) expect(dispatchKey(original, key)).toBe(true);
      dispatchKey(original, "=");
      vm.reset();
      expect(
        await vm.interpret(`System.print(CalcState.evaluate(${JSON.stringify(expression)}))`),
      ).toBe(0);
      expect(vm.output().trim()).toBe(original.display.get());
    }

    vm.reset();
    expect(
      await vm.interpret(
        'CalcState.clear()\nCalcState.press("7")\nCalcState.press("±")\nSystem.print(CalcState.display)\nCalcState.press("\\%")\nSystem.print(CalcState.display)',
      ),
    ).toBe(0);
    expect(vm.output()).toBe("-7\n-0.07\n");
    expect(vm.errors()).toEqual([]);
  } finally {
    await vm.dispose();
  }
});

test("Calc's form code only wires behaviour", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  const doc = project.forms[0].doc;
  for (const look of [
    ".hover(",
    ".active(",
    ".selectedStyle(",
    ".padX(",
    ".padY(",
    ".rounded(",
    ".size(",
    ".noOutline(",
    "Screen.mobile",
  ])
    expect(doc.code).not.toContain(look);
  const control = (name: string) =>
    requiredFixtureValue(
      doc.controls.find((c) => c.name === name),
      "Calc's form code only wires behaviour requires doc.controls.find((c) => c.name === name)",
    );
  for (const name of ["keyAdd", "keySubtract", "keyMultiply", "keyDivide"])
    expect(control(name).states?.selected).toEqual({
      background: "accent@0.28",
      foreground: "foreground",
      border: "accent@0.4",
    });
  expect(control("keyZero").props.colSpan).toBe(2);
  expect(control("keypad").mobile?.gridRowSizes).toBe("1 1 1 1 1");
  expect(serializeProject(parseProject(source))).toBe(source);
});

test("Calc's looks: bold operators, 18px keys (28px on mobile), the display's padding", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const doc = parseProject(source).forms[0].doc;
  const keys = doc.controls.filter((c) => c.name.startsWith("key") && c.name !== "keypad");
  expect(keys).toHaveLength(19);
  const bold = keys
    .filter((c) => String(c.props.font).endsWith(" bold"))
    .map((c) => c.name)
    .sort();
  // Only the four operators and equals carry bold in their Font.
  expect(bold).toEqual(["keyAdd", "keyDivide", "keyEquals", "keyMultiply", "keySubtract"]);
  for (const key of keys) {
    const weight = bold.includes(key.name) ? " bold" : "";
    expect(key.props.font).toBe(`default 18px${weight}`);
    expect(key.mobile?.font).toBe(`default 28px${weight}`);
  }
  const display = requiredFixtureValue(
    doc.controls.find((c) => c.name === "resultText"),
    "Calc's looks: bold operators, 18px keys (28px on mobile), the display's padding requires doc.controls.find((c) => c.name === \"resultText\")",
  );
  expect([display.props.padX, display.props.padY]).toEqual([10, 8]);
  expect([display.mobile?.padX, display.mobile?.padY]).toEqual([20, 18]);
});

// A calculator's keys are clicked, then typed at: a click must not move the
// focus onto the key, or the next typed digit shows a focus ring on it. Tab
// still reaches each key (they keep their tab indexes).
test("Calc's keys do not take the focus on press, and stay Tab stops", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const doc = parseProject(source).forms[0].doc;
  const keys = doc.controls.filter((c) => c.type === "Button");
  expect(keys).toHaveLength(19);
  for (const key of keys) {
    expect(key.props.focusOnPress).toBe(false);
    expect(typeof key.tabIndex).toBe("number");
  }
  expect(serializeProject(parseProject(source))).toBe(source);
});

test("Calc's form has no Load handler: its display and operator keys are bound rows", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const doc = parseProject(source).forms[0].doc;
  expect(doc.form.handlers?.Load).toBeUndefined();
  expect(doc.code).not.toContain("formLoad");
  expect(doc.code).not.toContain("CalcState.init");
  expect(doc.code).not.toContain("bindText");
  expect(doc.code).not.toContain("bindSelected");
  const control = (name: string) =>
    requiredFixtureValue(
      doc.controls.find((c) => c.name === name),
      "Calc's form has no Load handler: its display and operator keys are bound rows requires doc.controls.find((c) => c.name === name)",
    );
  expect(control("resultText").binds).toEqual({ text: { formula: "CalcState.display" } });
  expect(control("resultText").props.text).toBe("resultText");
  const tags = { keyAdd: "+", keySubtract: "-", keyMultiply: "*", keyDivide: "/" };
  for (const [name, tag] of Object.entries(tags)) {
    expect(control(name).props.tag).toBe(tag);
    expect(control(name).binds).toEqual({
      selected: { formula: `CalcState.pending == ${JSON.stringify(tag)}` },
    });
  }
  expect(serializeProject(parseProject(source))).toBe(source);
});

test("Calc's bound rows follow CalcState while the form runs", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const host = await startProgramHost(parseProject(source), { fakes: createFakes() });
  try {
    expect(host.get("resultText", "text")).toBe("0");
    for (const key of ["keyAdd", "keySubtract", "keyMultiply", "keyDivide"])
      expect(host.get(key, "selected")).toBe(false);
    await host.click("keySeven");
    expect(host.get("resultText", "text")).toBe("7");
    await host.click("keyAdd");
    expect(host.get("keyAdd", "selected")).toBe(true);
    expect(host.get("keySubtract", "selected")).toBe(false);
    await host.click("keyTwo");
    await host.click("keyMultiply");
    expect(host.get("keyAdd", "selected")).toBe(false);
    expect(host.get("keyMultiply", "selected")).toBe(true);
    expect(host.get("resultText", "text")).toBe("9");
    await host.click("keyEquals");
    expect(host.get("resultText", "text")).toBe("81");
    for (const key of ["keyAdd", "keySubtract", "keyMultiply", "keyDivide"])
      expect(host.get(key, "selected")).toBe(false);
    // The scripting verbs reach the same state, with no form event.
    await host.tell("clear");
    expect(host.get("resultText", "text")).toBe("0");
    await host.tell("press", { key: "4" });
    expect(host.get("resultText", "text")).toBe("4");
    expect(await host.tell("display")).toBe("4");
  } finally {
    await host.dispose();
  }
});

test("Calc's formulas check clean in the language service, and a wrong one is reported", async () => {
  const root = join(import.meta.dir, "../..");
  const library = await loadWrenLibrary(
    (path) => Bun.file(join(root, path)).text(),
    APP_TABLE as AppsRegistry,
  );
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const service = (project: ReturnType<typeof parseProject>) =>
    createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => project),
    });
  const project = parseProject(source);
  const good = service(project);
  expect([...good.problems()].flatMap(([, list]) => list)).toEqual([]);
  // CalcState.display is a String (its annotation), which the Text row takes.
  expect(good.expressionType("formula:f_calc/c_resulttext/text")).toEqual({
    kind: "class",
    name: "String",
  });
  const formDoc = project.forms[0].doc;
  const wrong = replaceForm(
    project,
    "f_calc",
    setBind(formDoc, "c_keyadd", "selected", { formula: "CalcState.nope" }),
  );
  const found = [...service(wrong).problems()].flatMap(([, list]) => list);
  expect(found.map((d) => d.code)).toEqual(["unknown-member"]);
});
