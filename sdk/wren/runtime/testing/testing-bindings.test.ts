// The generated system/testing bindings over a fake runner context: what a
// Wren test sees of TestRun, TestForm and TestApp before the real runner
// (runner.ts) installs itself.

import { afterEach, expect, test } from "bun:test";
import { createTestVM, tick } from "../../test-vm.ts";
import { createFakes } from "./fakes.ts";
import {
  setTestingHost,
  type FormDriver,
  type TestingContext,
} from "../../../system/testing/internal/host.ts";

afterEach(() => setTestingHost(null));

/** A driver that only knows its name and opens named siblings. */
function driverNamed(name: string, forms = new Map<string, FormDriver>()): FormDriver {
  const driver = {
    name,
    isShown: () => true,
    open: async (form: string) => {
      let other = forms.get(form);
      if (!other) forms.set(form, (other = driverNamed(form, forms)));
      return other;
    },
  } as unknown as FormDriver;
  forms.set(name, driver);
  return driver;
}

test("TestForm.app crosses to Wren and opens another form", async () => {
  const start = driverNamed("Form1");
  const cx: TestingContext = {
    fakes: createFakes({ strictDialogs: false, strictHttp: false }),
    start: async () => start,
    open: (form) => start.open(form),
  };
  setTestingHost(() => cx);
  const vm = await createTestVM({ stdlib: true });
  try {
    const rc = await vm.interpret(`import "system/testing" for TestRun, TestApp
var form = TestRun.start()
System.print(form.name)
System.print(form.app is TestApp)
System.print(form.app.open("About").name)
System.print(TestRun.start() == form)
`);
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    expect(vm.output().trim().split("\n")).toEqual(["Form1", "true", "About", "true"]);
  } finally {
    vm.dispose();
  }
});
