import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { Engine, dispatchKey } from "./engine.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { parseProject, serializeProject } from "../../sdk/wren/runtime/project-model.ts";

test("the installed Wren calculator agrees with the original arithmetic engine", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  expect(project.project.app?.entries[0]?.startup).toBe("f_calc");
  expect(project.forms[0]?.doc.form.name).toBe("CalcForm");
  const calcState = project.modules.find((module) => module.name === "CalcState");
  expect(calcState).toBeDefined();
  const vm = await createTestVM({ stdlib: true });
  try {
    expect(await vm.interpret(calcState!.code)).toBe(0);
    expect(await vm.interpret("CalcState.init()")).toBe(0);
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
    vm.dispose();
  }
});

test("Calc's form code only wires behaviour", async () => {
  const source = await readFile(new URL("./calc.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  const doc = project.forms[0]!.doc;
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
  const control = (name: string) => doc.controls.find((c) => c.name === name)!;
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
  const doc = parseProject(source).forms[0]!.doc;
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
  const display = doc.controls.find((c) => c.name === "resultText")!;
  expect([display.props.padX, display.props.padY]).toEqual([10, 8]);
  expect([display.mobile?.padX, display.mobile?.padY]).toEqual([20, 18]);
});
