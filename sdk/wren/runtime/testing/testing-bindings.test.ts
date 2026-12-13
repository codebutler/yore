import { fixturePromise } from "../../../std/testing/promise.ts";
// The generated system/testing bindings over a fake runner context: what a
// Wren test sees of TestRun, TestWindow and TestApp. The real runner
// (runner.ts) installs nothing page-wide: it binds context-bound copies of
// these bindings into the test VM alone (context-bindings.ts).

import { afterEach, expect, test } from "bun:test";
import { createTestVM, tick } from "../../test-vm.ts";
import { createFakes } from "./fakes.ts";
import { testContextBindings } from "./context-bindings.ts";
import { bindings as SYSTEM_TESTING } from "../../generated/system/testing/host.ts";
import { bindings as NET_TESTING } from "../../generated/net/testing/host.ts";
import {
  currentTest,
  setTestingHost,
  type FormDriver,
  type FrameData,
  type TestingContext,
} from "../../../system/testing/internal/host.ts";

afterEach(() => {
  setTestingHost(null);
});

/** A driver that only knows its name and opens named siblings. */
function driverNamed(name: string, forms = new Map<string, FormDriver>()): FormDriver {
  const driver = {
    name,
    isShown: () => true,
    open: (form: string) => {
      return fixturePromise(() => {
        let other = forms.get(form);
        if (!other) forms.set(form, (other = driverNamed(form, forms)));
        return other;
      });
    },
  } as unknown as FormDriver;
  forms.set(name, driver);
  return driver;
}

test("TestWindow.app crosses to Wren and opens another form", async () => {
  const start = driverNamed("Window1");
  const cx: TestingContext = {
    fakes: createFakes({ strictDialogs: false, strictHttp: false }),
    snapshot: () => Promise.reject(new Error("no snapshots here")),
    start: () => fixturePromise(() => start),
    open: (form) => start.open(form),
    terminal: () => Promise.reject(new Error("no terminal here")),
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
    expect(vm.output().trim().split("\n")).toEqual(["Window1", "true", "About", "true"]);
  } finally {
    await vm.dispose();
  }
});

test("testContextBindings: the VM's own test, NO_TEST when none, every static covered", async () => {
  const start = driverNamed("Window1");
  let current: TestingContext | null = null;
  const scoped = testContextBindings(() => current);
  // Every static and static property the generated bindings have is wrapped.
  const keys = (bs: readonly { impl: unknown }[]) =>
    bs.flatMap((b) => {
      const impl = b.impl as { statics?: object; staticProps?: object };
      return [...Object.keys(impl.statics ?? {}), ...Object.keys(impl.staticProps ?? {})];
    });
  expect(keys(scoped).sort()).toEqual(keys([...SYSTEM_TESTING, ...NET_TESTING]).sort());
  expect(keys(scoped)).toContain("start");
  expect(keys(scoped)).toContain("files");
  expect(keys(scoped)).toContain("chat");
  const vm = await createTestVM({ stdlib: true, hosts: { bindings: scoped } });
  try {
    expect(await vm.interpret(`import "system/testing" for Fake\nFake.files`)).not.toBe(0);
    expect(await vm.interpret(`import "net/testing" for FakeNet\nFakeNet.chat`)).not.toBe(0);
    const refused = vm.errors().map((e) => e.message);
    expect(refused.filter((m) => m.includes("only inside a running test"))).toHaveLength(2);
    current = {
      fakes: createFakes({ strictDialogs: false, strictHttp: false }),
      snapshot: () => Promise.reject(new Error("no snapshots here")),
      start: () => fixturePromise(() => start),
      open: (form) => start.open(form),
      terminal: () => Promise.reject(new Error("no terminal here")),
    };
    const rc = await vm.interpret(`import "system/testing" for TestRun, Fake
import "net/testing" for FakeNet
Fake.files.write("/Home/a.txt", "hi")
System.print(Fake.files.read("/Home/a.txt"))
System.print(TestRun.start().name)
FakeNet.chat.join("lounge", "Grace").send("hey")
System.print(FakeNet.chat.lines("lounge")[0].text)
`);
    await tick();
    expect(rc).toBe(0);
    expect(vm.output().trim().split("\n")).toEqual(["hi", "Window1", "hey"]);
    // Nothing page-wide: TypeScript outside the VM sees no test.
    expect(() => currentTest()).toThrow("only inside a running test");
  } finally {
    await vm.dispose();
  }
});

test("TestWindow.paint crosses as a TestFrame whose queries are values", async () => {
  const frame: FrameData = {
    commands: [
      {
        op: "drawText",
        text: "hi",
        x: 10,
        y: 20,
        font: null,
        paint: {
          color: "accent",
          alpha: 1,
          mode: "fill",
          strokeWidth: 1,
          cap: "butt",
          join: "miter",
          miter: 4,
          antialias: true,
          blend: "sourceOver",
          shader: null,
          pathEffect: null,
          maskFilter: null,
          imageFilter: null,
        },
      },
    ],
    width: 40,
    height: 30,
    pixel: (x, y) => fixturePromise(() => [x, y, 0, 255]),
  };
  const start = {
    ...driverNamed("Window1"),
    paint: () => fixturePromise(() => frame),
  } as unknown as FormDriver;
  const cx: TestingContext = {
    fakes: createFakes({ strictDialogs: false, strictHttp: false }),
    snapshot: () => Promise.reject(new Error("no snapshots here")),
    start: () => fixturePromise(() => start),
    open: () => fixturePromise(() => start),
    terminal: () => Promise.reject(new Error("no terminal here")),
  };
  setTestingHost(() => cx);
  const vm = await createTestVM({ stdlib: true });
  try {
    const rc = await vm.interpret(`import "system/testing" for TestRun, TestFrame
var f = TestRun.start().paint("canvas1")
System.print(f is TestFrame)
System.print(f.texts[0].text)
System.print(f.texts[0].size)
System.print(f.textAt(12, 15))
System.print(f.size.width)
System.print(f.pixel(3, 4))
System.print(f.commands[0]["op"])
`);
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    expect(vm.output().trim().split("\n")).toEqual([
      "true",
      "hi",
      "16",
      "hi",
      "40",
      "[3, 4, 0, 255]",
      "drawText",
    ]);
  } finally {
    await vm.dispose();
  }
});

test("TestWindow.pointer: the four-argument form presses left, the five-argument one names a button", async () => {
  const calls: unknown[][] = [];
  const start = {
    ...driverNamed("Window1"),
    pointer: (...args: unknown[]) => fixturePromise(() => void calls.push(args)),
  } as unknown as FormDriver;
  const cx: TestingContext = {
    fakes: createFakes({ strictDialogs: false, strictHttp: false }),
    snapshot: () => Promise.reject(new Error("no snapshots here")),
    start: () => fixturePromise(() => start),
    open: () => fixturePromise(() => start),
  };
  setTestingHost(() => cx);
  const vm = await createTestVM({ stdlib: true });
  try {
    const rc = await vm.interpret(`import "system/testing" for TestRun
var form = TestRun.start()
form.pointer("pad", "down", 1, 2)
form.pointer("pad", "down", 3, 4, "right")
form.pointer("pad", "up", 3, 4, "middle")
`);
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    expect(calls).toEqual([
      ["pad", "down", 1, 2, undefined],
      ["pad", "down", 3, 4, "right"],
      ["pad", "up", 3, 4, "middle"],
    ]);
  } finally {
    await vm.dispose();
  }
});
