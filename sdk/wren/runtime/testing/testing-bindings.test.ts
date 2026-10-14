// The generated system/testing bindings over a fake runner context: what a
// Wren test sees of TestRun, TestForm and TestApp. The real runner
// (runner.ts) installs nothing page-wide: it binds context-bound copies of
// these bindings into the test VM alone (context-bindings.ts).

import { afterEach, expect, test } from "bun:test";
import { createTestVM, tick } from "../../test-vm.ts";
import { createFakes } from "./fakes.ts";
import { testContextBindings } from "./context-bindings.ts";
import { bindings as GENERATED } from "../../generated/system/testing/host.ts";
import {
  currentTest,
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

test("testContextBindings: the VM's own test, NO_TEST when none, every static covered", async () => {
  const start = driverNamed("Form1");
  let current: TestingContext | null = null;
  const scoped = testContextBindings(() => current);
  // Every static and static property the generated bindings have is wrapped.
  const keys = (bs: readonly { impl: unknown }[]) =>
    bs.flatMap((b) => {
      const impl = b.impl as { statics?: object; staticProps?: object };
      return [...Object.keys(impl.statics ?? {}), ...Object.keys(impl.staticProps ?? {})];
    });
  expect(keys(scoped).sort()).toEqual(keys(GENERATED).sort());
  expect(keys(scoped)).toContain("start");
  expect(keys(scoped)).toContain("files");
  const vm = await createTestVM({ stdlib: true, hosts: { bindings: scoped } });
  try {
    expect(await vm.interpret(`import "system/testing" for Fake\nFake.files`)).not.toBe(0);
    expect(
      vm
        .errors()
        .map((e) => e.message)
        .join("\n"),
    ).toContain("only inside a running test");
    current = {
      fakes: createFakes({ strictDialogs: false, strictHttp: false }),
      start: async () => start,
      open: (form) => start.open(form),
    };
    const rc = await vm.interpret(`import "system/testing" for TestRun, Fake
Fake.files.write("/Home/a.txt", "hi")
System.print(Fake.files.read("/Home/a.txt"))
System.print(TestRun.start().name)
`);
    await tick();
    expect(rc).toBe(0);
    expect(vm.output().trim().split("\n")).toEqual(["hi", "Form1"]);
    // Nothing page-wide: TypeScript outside the VM sees no test.
    expect(() => currentTest()).toThrow("only inside a running test");
  } finally {
    vm.dispose();
  }
});
