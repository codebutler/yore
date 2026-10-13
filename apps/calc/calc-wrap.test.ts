import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { Engine, dispatchKey } from "./engine.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

test("the installed Wren calculator agrees with the original arithmetic engine", async () => {
  const source = await readFile(new URL("./calc.wrap", import.meta.url), "utf8");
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
