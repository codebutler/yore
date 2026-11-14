import { required as requireFixture } from "../std/testing/required.ts";
// A Form's Load is an awaited event (EventDesc.awaited): show() and
// showDialog() wait for a Wren Load block to finish — one that waits in a
// host call itself included — before the window appears, without the
// parked show() call waiting for itself; a Load block that fails leaves the
// form unshown and fails the show. Unload is awaited the same way: close()
// waits for a Wren Unload block, and always closes.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { createVM } from "./index.ts";
import { Form } from "../gui/form.ts";
import type { HostBindings } from "./bindings/dispatch.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "../system/environment/internal/ui-environment.ts";

const desk = recordingEnvironment();
const release = installDesktopEnvironment(desk.environment);
afterAll(release);
afterEach(() => void (desk.windows.presented.length = 0));

const THREADS = ["main", "worker"] as const;

describe("Form waits for its Load", () => {
  for (const thread of THREADS)
    test(`show() runs an async Load to its end before the form appears (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
import "std/time" for Time
var form = Form.new().title("Loaded")
form.onLoad {|e|
  System.print("load begins")
  Time.sleep(20)
  System.print("load ends")
}
form.show()
System.print("shown")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("load begins\nload ends\nshown\n");
        expect(desk.windows.presented.map((p) => p.window.getTitle())).toEqual(["Loaded"]);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a Load that fails leaves the form unshown and fails show() (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onLoad {|e| Fiber.abort("no file") }
var showing = Fiber.new { form.show() }
showing.try()
System.print(showing.error)
`);
        expect(rc).toBe(0);
        expect(vm.output()).toContain("Load failed");
        // The block's own failure is reported as its error.
        expect(vm.errors().some((e) => e.type === 1 && e.message === "no file")).toBe(true);
        expect(desk.windows.presented).toHaveLength(0);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`showDialog() waits for Load too, and answers what close gives (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
import "std/time" for Time
import "std/timers" for Timers
var form = Form.new()
form.onLoad {|e|
  Time.sleep(10)
  System.print("load %(e.arg), dialog %(form.isDialog())")
  Timers.after(10) { form.close(e.arg * 2) }
}
System.print("answer %(form.showDialog(21))")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("load 21, dialog true\nanswer 42\n");
        expect(desk.windows.presented).toHaveLength(1);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    for (const call of ["show", "load"] as const)
      test(`${call}() from inside its own Load answers at once (${thread})`, async () => {
        const vm = await createTestVM({ thread, stdlib: true });
        try {
          const rc = await Promise.race([
            vm.interpret(`import "gui/form" for Form
var form = Form.new().title("Reentrant")
form.onLoad {|e| form.${call}() }
form.show()
System.print("shown")
`),
            new Promise<string>((resolve) =>
              setTimeout(() => {
                resolve("hung");
              }, 3000),
            ),
          ]);
          expect(rc).toBe(0);
          expect(vm.output()).toBe("shown\n");
          expect(desk.windows.presented).toHaveLength(1);
        } finally {
          await vm.dispose();
        }
      });

  test("a Load block the watchdog ends fails the show: the form closes, nothing waits for ever", async () => {
    let out = "";
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      write: (text) => void (out += text),
      watchdog: {
        budgetMs: 50,
        onNotResponding: (control) => {
          control.end();
        },
      },
    });
    try {
      const rc = await vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onLoad {|e|
  while (true) {}
}
form.show()
`);
      expect(rc).not.toBe(0);
      // The run that never ended failed the load: the form is done.
      for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      await vm.interpret("System.print([form.isClosed(), form.isLoaded()])");
      expect(out).toContain("[true, false]");
      expect(desk.windows.presented).toHaveLength(0);
    } finally {
      await vm.dispose();
    }
  }, 20000);

  for (const thread of THREADS)
    test(`an embedder call parked with its body answers early for the Load it awaits (${thread})`, async () => {
      // Wrench's show step runs Form.load/show on the host: its Load blocks
      // fire before the step first awaits, and must answer the parked step,
      // not queue behind the interpret that waits for it.
      let made: Form | null = null;
      // oxlint-disable-next-line typescript/unbound-method -- Capture the original method for restoration and explicit receiver invocation below.
      const onLoad = Form.prototype.onLoad;
      Form.prototype.onLoad = function (this: Form, handler) {
        // onLoad answers the form it was given to.
        made = onLoad.call(this, handler);
        return made;
      };
      let bindings: HostBindings | null = null;
      const vm = await createTestVM({
        thread,
        stdlib: true,
        hosts: { bindings: [], onBindings: (b) => void (bindings = b) },
        methods: {
          "probe.load": () =>
            requireFixture(bindings, "form-load-vm.test.ts:160: expected bindings").park(() =>
              requireFixture(made, "form-load-vm.test.ts:160: expected made")
                .load()
                .then(() => "null"),
            ),
        },
      });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onLoad {|e| System.print("load") }
Host.callJSON("probe.load", null)
System.print("after")
`),
          new Promise<string>((resolve) =>
            setTimeout(() => {
              resolve("hung");
            }, 3000),
          ),
        ]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("load\nafter\n");
      } finally {
        Form.prototype.onLoad = onLoad;
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a block that runs nested in a sleeping Load is inside it: its show() does not deadlock (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/form" for Form
import "std/time" for Time
import "std/timers" for Timers
var form = Form.new().title("Nested")
form.onLoad {|e|
  Timers.after(5) {
    form.show()
    System.print("timer showed")
  }
  Time.sleep(60)
  System.print("load ends")
}
form.show()
System.print("shown")
`),
          new Promise<string>((resolve) =>
            setTimeout(() => {
              resolve("hung");
            }, 3000),
          ),
        ]);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("timer showed\nload ends\nshown\n");
      } finally {
        await vm.dispose();
      }
    });

  // Every Load on the VM's stack counts, not only the innermost: a block
  // below the top cannot move until the top returns, so a show() of any
  // form whose Load is on the stack answers at once.
  for (const thread of THREADS)
    test(`two forms whose Loads show each other do not deadlock (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/form" for Form
var a = Form.new().title("A")
var b = Form.new().title("B")
a.onLoad {|e|
  b.show()
  System.print("a load")
}
b.onLoad {|e|
  a.show()
  System.print("b load")
}
a.show()
System.print("shown")
`),
          new Promise<string>((resolve) =>
            setTimeout(() => {
              resolve("hung");
            }, 3000),
          ),
        ]);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("b load\na load\nshown\n");
        expect(desk.windows.presented.map((p) => p.window.getTitle())).toEqual(["A", "B"]);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a Load nested in another form's sleeping Load may show the sleeping one (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/form" for Form
import "std/time" for Time
import "std/timers" for Timers
var a = Form.new().title("A")
var b = Form.new().title("B")
a.onLoad {|e|
  Timers.after(5) {
    b.show()
    System.print("timer showed b")
  }
  Time.sleep(60)
  System.print("a load ends")
}
b.onLoad {|e|
  a.show()
  System.print("b load")
}
a.show()
System.print("shown")
`),
          new Promise<string>((resolve) =>
            setTimeout(() => {
              resolve("hung");
            }, 3000),
          ),
        ]);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("b load\ntimer showed b\na load ends\nshown\n");
        expect(desk.windows.presented.map((p) => p.window.getTitle())).toEqual(["A", "B"]);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`close() runs an async Unload to its end before the form goes (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
import "std/time" for Time
var form = Form.new().title("Closing")
form.onUnload {|e|
  System.print("unload begins")
  Time.sleep(20)
  System.print("unload ends, closed %(form.isClosed())")
}
form.show()
form.close()
System.print("closed %(form.isClosed())")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        // Closed from close() on, while its Unload still runs.
        expect(vm.output()).toBe("unload begins\nunload ends, closed true\nclosed true\n");
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`close() from inside its own Unload answers at once (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onUnload {|e|
  form.close()
  System.print("inner close returned")
}
form.show()
form.close()
System.print("closed %(form.isClosed())")
`),
          new Promise<string>((resolve) =>
            setTimeout(() => {
              resolve("hung");
            }, 3000),
          ),
        ]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("inner close returned\nclosed true\n");
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`an Unload that fails still closes the form, and close() fails (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onUnload {|e| Fiber.abort("cannot save") }
form.onUnload {|e| System.print("second unload") }
form.show()
var closing = Fiber.new { form.close() }
closing.try()
System.print([closing.error, form.isClosed()])
`);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("second unload\n[Unload failed, true]\n");
        expect(vm.errors().some((e) => e.type === 1 && e.message === "cannot save")).toBe(true);
      } finally {
        await vm.dispose();
      }
    });
});
