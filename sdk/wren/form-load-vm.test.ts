import { required as requireFixture } from "../std/testing/required.ts";
// A Form's Load is an awaited event (EventDesc.awaited): show() and
// showDialog() wait for a Wren Load block to finish — one that waits in a
// host call itself included — before the window appears, without the
// parked show() call waiting for itself; a Load block that fails leaves the
// form unshown and fails the show. Unload is awaited the same way: close()
// waits for a Wren Unload block, and always closes.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createTestVM, until } from "./test-vm.ts";
import { createVM } from "./index.ts";
import { Window } from "../gui/toolkit.ts";
import { createSandboxEnvironment } from "../gui/internal/sandbox-environment.ts";
import type { HostBindings } from "./bindings/dispatch.ts";
import { defineService, implement, method, t, type WrenCallback } from "./bindings/index.ts";
import { emitWren, reachable } from "./bindings/emit-wren.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "../system/environment/internal/ui-environment.ts";

const desk = recordingEnvironment();
const release = installDesktopEnvironment(desk.environment);
afterAll(release);
afterEach(() => void (desk.windows.presented.length = 0));

const THREADS = ["main", "worker"] as const;

/** A block the program hands over through its generated binding (`LoadProbe.nested`), fired by the host the
 *  moment the program's first `Time.sleep` starts waiting: run while the
 *  Load that sleeps is parked, as a timer that came due then would be,
 *  but on the VM's own signal instead of a timer racing the sleep. */
const LoadProbe = defineService("LoadProbe", {
  description: "Keeps a callback to fire inside a sleeping Load.",
  methods: {
    nested: method({ fn: t.fn({}) }, t.void, "Keep the registered callback."),
  },
});

function sleepingLoadBlock() {
  let block: WrenCallback<Record<string, never>> | null = null;
  let fired = false;
  const options = {
    library: emitWren(reachable([LoadProbe])),
    hosts: {
      bindings: [implement(LoadProbe, { nested: ({ fn }) => void (block = fn) })],
      onWait: (wire: string) => {
        if (fired || wire !== "std/time.Time.sleep" || block === null) return;
        fired = true;
        block({});
      },
    },
  };
  return { options, fired: () => fired };
}

describe("Form waits for its Load", () => {
  for (const thread of THREADS)
    test(`show() runs an async Load to its end before the form appears (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/toolkit" for Window
import "std/time" for Time
var form = Window.new().title("Loaded")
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
        const rc = await vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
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
        const rc = await vm.interpret(`import "gui/toolkit" for Window
import "std/time" for Time
import "std/timers" for Timers
var form = Window.new()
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
            vm.interpret(`import "gui/toolkit" for Window
var form = Window.new().title("Reentrant")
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
      const rc = await vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
form.onLoad {|e|
  while (true) {}
}
form.show()
`);
      expect(rc).not.toBe(0);
      // The run that never ended failed the load: the form is done.
      await until(async () => {
        await vm.interpret("System.print(form.isClosed())");
        return out.endsWith("true\n");
      }, "the ended Load closes the form");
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
      let made: Window | null = null;
      // oxlint-disable-next-line typescript/unbound-method -- Capture the original method for restoration and explicit receiver invocation below.
      const onLoad = Window.prototype.onLoad;
      Window.prototype.onLoad = function (this: Window, handler) {
        // onLoad answers the window it was given to.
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
          vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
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
        Window.prototype.onLoad = onLoad;
        await vm.dispose();
      }
    });

  // The nested block is fired the moment the Load starts sleeping (the
  // bindings' onWait), not by a timer: a 5 ms timer raced the worker VM
  // reaching its sleep, and when it fired first the block ran after the
  // Load instead of inside it.
  for (const thread of THREADS)
    test(`a block that runs nested in a sleeping Load is inside it: its show() does not deadlock (${thread})`, async () => {
      const nested = sleepingLoadBlock();
      const vm = await createTestVM({ thread, stdlib: true, ...nested.options });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/toolkit" for Window
import "std/time" for Time
var form = Window.new().title("Nested")
form.onLoad {|e|
  LoadProbe.nested {
    form.show()
    System.print("nested showed")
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
        expect(nested.fired()).toBe(true);
        expect(vm.output()).toBe("nested showed\nload ends\nshown\n");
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
          vm.interpret(`import "gui/toolkit" for Window
var a = Window.new().title("A")
var b = Window.new().title("B")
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
      const nested = sleepingLoadBlock();
      const vm = await createTestVM({ thread, stdlib: true, ...nested.options });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/toolkit" for Window
import "std/time" for Time
var a = Window.new().title("A")
var b = Window.new().title("B")
a.onLoad {|e|
  LoadProbe.nested {
    b.show()
    System.print("nested showed b")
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
        expect(nested.fired()).toBe(true);
        expect(vm.output()).toBe("b load\nnested showed b\na load ends\nshown\n");
        expect(desk.windows.presented.map((p) => p.window.getTitle())).toEqual(["A", "B"]);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`close() runs an async Unload to its end before the form goes (${thread})`, async () => {
      const sandbox = createSandboxEnvironment();
      const entered = Promise.withResolvers<undefined>();
      const gate = Promise.withResolvers<undefined>();
      const trace: string[] = [];
      let bindings!: HostBindings;
      const vm = await createTestVM({
        thread,
        stdlib: true,
        hosts: {
          bindings: [],
          caller: () => ({ environment: sandbox.environment }),
          onBindings: (made) => void (bindings = made),
          onWait: (wire) => void trace.push(`wait ${wire}`),
          onBlockSettled: ({ kind, id, failed }) =>
            void trace.push(`${kind} ${String(id)} failed=${String(failed)}`),
        },
        methods: {
          "probe.unloading": () =>
            bindings.park(() => {
              trace.push("unload parked");
              entered.resolve(undefined);
              return gate.promise.then(() => "null");
            }),
        },
      });
      try {
        const closing = vm.interpret(`import "gui/toolkit" for Window
var form = Window.new().title("Closing")
form.onUnload {|e|
  System.print("unload begins")
  Host.callJSON("probe.unloading", null)
  System.print("unload ends, closed %(form.isClosed())")
}
form.show()
form.close()
System.print("closed %(form.isClosed())")
`);
        // Synchronize with the parked Unload itself. A timer cannot tell us
        // whether the VM reached it on a loaded worker. Keep the wait/block
        // trace in assertion failures so an ordering regression is actionable.
        await Promise.race([
          entered.promise,
          closing.then(() => {
            throw new Error(
              `close answered before Unload parked: ${trace.join("; ")}; ${JSON.stringify(vm.errors())}`,
            );
          }),
        ]);
        const form = requireFixture(sandbox.windows[0], "expected sandbox.windows[0]").window;
        expect([form.isClosed(), form.isLoaded(), form.isVisible()], trace.join("\n")).toEqual([
          true,
          true,
          true,
        ]);
        expect(form.lifecycle).toBe("mounted");
        expect(vm.output()).toBe("unload begins\n");
        gate.resolve(undefined);
        const rc = await closing;
        expect(vm.errors(), trace.join("\n")).toEqual([]);
        expect(rc, trace.join("\n")).toBe(0);
        expect(vm.output(), trace.join("\n")).toBe(
          "unload begins\nunload ends, closed true\nclosed true\n",
        );
        expect([form.isClosed(), form.isLoaded(), form.isVisible()]).toEqual([true, false, false]);
        expect(form.lifecycle).toBe("disposed");
      } finally {
        gate.resolve(undefined);
        await vm.dispose();
        sandbox.environment.dispose();
      }
    });

  for (const thread of THREADS)
    test(`close() from inside its own Unload answers at once (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await Promise.race([
          vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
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
        const rc = await vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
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
