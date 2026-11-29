// Executed tests for the Wren VM itself — the first ones in the repo that
// actually run wasm rather than stubbing the bridge. Everything asserted
// here was measured against vendor/wren/wren.wasm, not assumed.
//
// The error-event shapes below are a contract: Scribe's Run pane and
// droplets' console both format `onError` output, and the compile-error
// gutter marks planned for the editor parse it.

import { createVM } from "./index.ts";
import { describe, test, expect } from "bun:test";
import { createTestVM as createVMForTest, deferred, tick } from "./test-vm.ts";

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  const createTestVM = (opts: Parameters<typeof createVMForTest>[0] = {}) =>
    createVMForTest({ ...opts, thread });

  test("prints and evaluates expressions", async () => {
    const vm = await createTestVM();
    expect(await vm.interpret('System.print("hi")')).toBe(0);
    expect(await vm.interpret("System.print(6 * 7)")).toBe(0);
    // System.print writes the value and the newline as two separate calls.
    expect(vm.output()).toBe("hi\n42\n");
    expect(vm.errors()).toEqual([]);
    await vm.dispose();
  });

  test("evaluateValue answers an expression's text and class, or why it failed", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret("var counter = 41");
    expect(await vm.evaluateValue("counter + 1")).toEqual({ ok: true, value: "42", type: "Num" });
    expect(await vm.evaluateValue("[1, 2]")).toEqual({ ok: true, value: "[1, 2]", type: "List" });
    expect(await vm.evaluateValue("null")).toEqual({ ok: true, value: "null", type: "Null" });
    const failed = await vm.evaluateValue("counter.nope");
    expect(failed).toMatchObject({ ok: false, kind: "runtime" });
    expect(failed.ok ? "" : failed.message).toContain("nope");
    expect(await vm.evaluateValue("counter +")).toMatchObject({ ok: false, kind: "compile" });
    // Overlapping calls each get their own answer.
    const [a, b, c] = await Promise.all([
      vm.evaluateValue("1"),
      vm.evaluateValue("counter.nope"),
      vm.evaluateValue("counter +"),
    ]);
    expect(a).toEqual({ ok: true, value: "1", type: "Num" });
    expect(b).toMatchObject({ ok: false, kind: "runtime" });
    expect(c).toMatchObject({ ok: false, kind: "compile" });
    // Its errors are its answer: nothing reaches onError.
    expect(vm.errors()).toEqual([]);
    // The program's state is unchanged, and it runs on.
    expect(await vm.interpret("System.print(counter)")).toBe(0);
    expect(vm.output()).toBe("41\n");
    await vm.dispose();
  });

  test("vars persist across interprets in one VM", async () => {
    const vm = await createTestVM();
    await vm.interpret("var counter = 41");
    await vm.interpret("counter = counter + 1\nSystem.print(counter)");
    expect(vm.output()).toBe("42\n");
    await vm.dispose();
  });

  test("two VMs do not share state", async () => {
    const a = await createTestVM();
    const b = await createTestVM();
    expect(a.id).not.toBe(b.id);
    await a.interpret('var shared = "a"');
    // `shared` is undefined in b, so this is a compile error there.
    expect(await b.interpret("System.print(shared)")).toBe(1);
    expect(b.output()).toBe("");
    await a.interpret("System.print(shared)");
    expect(a.output()).toBe("a\n");
    await a.dispose();
    await b.dispose();
  });

  test("compile error: rc 1, type 0 events with a 1-based line", async () => {
    const vm = await createTestVM();
    expect(await vm.interpret("var x = \n")).toBe(1);
    expect(vm.errors()).toEqual([
      { type: 0, module: "main", line: 2, message: "Error at end of file: Expected expression." },
    ]);
    vm.reset();
    // A compile error names the offending token, and one interpret can
    // report several.
    expect(await vm.interpret("var y = 1 +\nvar z = *\n")).toBe(1);
    const errs = vm.errors();
    expect(errs.length).toBeGreaterThan(1);
    for (const e of errs) {
      expect(e.type).toBe(0);
      expect(e.module).toBe("main");
      expect(e.line).toBeGreaterThan(0);
      expect(e.message).toStartWith("Error at ");
    }
    await vm.dispose();
  });

  test("runtime error: rc 2, one type-1 message then type-2 stack frames", async () => {
    const vm = await createTestVM();
    const rc = await vm.interpret(
      'class K {\n  static go() {\n    Fiber.abort("boom")\n  }\n}\nK.go()\n',
    );
    expect(rc).toBe(2);
    // The type-1 event carries the message but NO usable location: module is
    // "" and line is -1. The location comes from the first stack frame.
    // Frames are innermost-first and name the enclosing function, with the
    // top-level of an interpret called "(script)".
    expect(vm.errors()).toEqual([
      { type: 1, module: "", line: -1, message: "boom" },
      { type: 2, module: "main", line: 3, message: "go()" },
      { type: 2, module: "main", line: 6, message: "(script)" },
    ]);
    await vm.dispose();
  });

  test("runtime error from the VM itself reports the same shape", async () => {
    const vm = await createTestVM();
    expect(await vm.interpret("var a = [1]\nSystem.print(a[5])\n")).toBe(2);
    expect(vm.errors()).toEqual([
      { type: 1, module: "", line: -1, message: "Subscript out of bounds." },
      { type: 2, module: "main", line: 2, message: "(script)" },
    ]);
    await vm.dispose();
  });

  test("library source is shared, and its frames are library frames", async () => {
    const vm = await createTestVM({
      library: 'class Lib {\n  static boom() {\n    Fiber.abort("lib")\n  }\n}\nvar Shared = 41',
    });
    expect(await vm.interpret("System.print(Shared + 1)")).toBe(0);
    expect(vm.output()).toBe("42\n");
    expect(await vm.interpret("\nLib.boom()")).toBe(2);
    const [message, inner, outer] = vm.errors();
    expect(message).toEqual({ type: 1, module: "", line: -1, message: "lib" });
    // The library frame keeps its own line under "stdlib"; the caller's frame
    // is at the caller's own line.
    expect(inner).toEqual({ type: 2, module: "stdlib", line: inner.line, message: "boom()" });
    expect(outer).toEqual({ type: 2, module: "main", line: 2, message: "(script)" });
    await vm.dispose();
  });

  test("a VM survives an error and keeps its state", async () => {
    const vm = await createTestVM();
    await vm.interpret("var kept = 7");
    expect(await vm.interpret('Fiber.abort("nope")')).toBe(2);
    vm.reset();
    expect(await vm.interpret("System.print(kept)")).toBe(0);
    expect(vm.output()).toBe("7\n");
    await vm.dispose();
  });

  test("synchronous host method round-trips strings", async () => {
    const seen: string[] = [];
    const vm = await createTestVM({
      methods: {
        shout: (arg) => {
          seen.push(arg);
          return arg.toUpperCase();
        },
        // A method that returns nothing hands Wren the empty string.
        quiet: () => undefined,
        // An unregistered name is not an error — the bridge answers "".
      },
    });
    await vm.interpret('System.print(Host.call("shout", "hello"))');
    await vm.interpret('System.print(Host.call("quiet", "x").count)');
    await vm.interpret('System.print(Host.call("nosuch", "x").count)');
    expect(seen).toEqual(["hello"]);
    expect(vm.output()).toBe("HELLO\n0\n0\n");
    await vm.dispose();
  });

  test("binary host method exchanges raw bytes", async () => {
    const vm = await createTestVM({
      binMethods: {
        flip: (bytes) => Uint8Array.from(bytes, (b) => b ^ 0xff),
      },
    });
    await vm.interpret(
      'var out = Host.callBin("flip", String.fromByte(0) + String.fromByte(1))\n' +
        "System.print(out.bytes[0])\nSystem.print(out.bytes[1])\n",
    );
    expect(vm.output()).toBe("255\n254\n");
    await vm.dispose();
  });

  test("an async host method suspends the fiber and resumes it (ASYNCIFY)", async () => {
    const gate = deferred<string>();
    const entered = deferred<undefined>();
    const vm = await createTestVM({
      methods: {
        slow: () => {
          entered.resolve(undefined);
          return gate.promise;
        },
      },
    });
    const run = vm.interpret(
      'System.print("a")\nSystem.print(Host.call("slow", ""))\nSystem.print("b")\n',
    );
    let settled = false;
    void run.then(() => {
      settled = true;
    });
    await entered.promise;
    // The fiber is parked inside Host.call: the first print already landed,
    // the ones after it have not, and the interpret is still pending.
    expect(vm.output()).toBe("a\n");
    expect(settled).toBe(false);

    gate.resolve("mid");
    expect(await run).toBe(0);
    expect(vm.output()).toBe("a\nmid\nb\n");
    await vm.dispose();
  });

  test("a parked VM serialises main VMs but never other worker VMs", async () => {
    const gate = deferred<string>();
    const entered = deferred<undefined>();
    const a = await createTestVM({
      methods: {
        slow: () => {
          entered.resolve(undefined);
          return gate.promise;
        },
      },
    });
    const b = await createTestVM();

    const runA = a.interpret('System.print("a1")\nHost.call("slow", "")\nSystem.print("a2")\n');
    // Start B only after A is definitely parked, not merely scheduled.
    await entered.promise;
    const runB = b.interpret('System.print("b1")\nSystem.print("b2")\n');
    if (thread === "worker") expect(await runB).toBe(0);
    else await tick();
    // Main VMs share a module and its suspended stack. Worker VMs do not.
    expect(a.output()).toBe("a1\n");
    expect(b.output()).toBe(thread === "main" ? "" : "b1\nb2\n");

    gate.resolve("");
    expect(await runA).toBe(0);
    expect(await runB).toBe(0);
    expect(a.output()).toBe("a1\na2\n");
    expect(b.output()).toBe("b1\nb2\n");
    await a.dispose();
    await b.dispose();
  });

  test("dispose frees the VM id for reuse and detaches its host", async () => {
    const first = await createTestVM();
    const id = first.id;
    await first.interpret('var gone = "yes"');
    await first.dispose();

    const second = await createTestVM();
    if (thread === "main")
      expect(second.id).toBe(id); // C table reuses its freed slot
    else expect(second.id).not.toBe(id); // workers have globally distinct handles
    // …but it is a brand-new VM: the old module state is gone.
    expect(await second.interpret("System.print(gone)")).toBe(1);
    expect(second.output()).toBe("");
    await second.dispose();
  });
  test.each([false, true])(
    "host failure becomes a Wren error (binary=%s), then VM recovers",
    async (binary) => {
      const fail = async () => {
        await tick();
        throw new Error("host exploded");
      };
      const vm = await createTestVM({ methods: { fail }, binMethods: { fail } });
      try {
        expect(
          await vm.interpret(
            `var kept = 42\nHost.${binary ? "callBin" : "call"}("fail", "")\nSystem.print("unreachable")`,
          ),
        ).toBe(2);
        expect(vm.output()).toBe("");
        expect(vm.errors()[0]).toEqual({ type: 1, module: "", line: -1, message: "host exploded" });
        expect(vm.errors().at(-1)).toEqual({
          type: 2,
          module: "main",
          line: 2,
          message: "(script)",
        });
        vm.reset();
        expect(await vm.interpret("System.print(kept)")).toBe(0);
        expect(vm.output()).toBe("42\n");
      } finally {
        await vm.dispose();
      }
    },
  );

  test("synchronous host throws also abort in Wren", async () => {
    const vm = await createTestVM({
      methods: {
        fail: () => {
          throw new Error("sync failure");
        },
      },
    });
    try {
      expect(await vm.interpret('Host.call("fail", "")')).toBe(2);
      expect(vm.errors()[0]?.message).toBe("sync failure");
    } finally {
      await vm.dispose();
    }
  });

  test("writes, host side effects, errors and completion retain their order", async () => {
    const events: string[] = [];
    const vm = await createVM({
      thread,
      write: (text) => events.push(`write:${text}`),
      onError: (type) => events.push(`error:${String(type)}`),
      methods: {
        touch: () => {
          events.push("host");
          return "after";
        },
      },
    });
    try {
      expect(
        await vm.interpret(
          'System.print("before")\nSystem.print(Host.call("touch", ""))\nFiber.abort("done")',
        ),
      ).toBe(2);
      events.push("complete");
      expect(events).toEqual([
        "write:before",
        "write:\n",
        "host",
        "write:after",
        "write:\n",
        "error:1",
        "error:2",
        "complete",
      ]);
    } finally {
      await vm.dispose();
    }
  });

  test("interprets within a VM stay queued behind its host promise", async () => {
    const entered = deferred<undefined>();
    const gate = deferred<string>();
    const vm = await createTestVM({
      methods: {
        slow: () => {
          entered.resolve(undefined);
          return gate.promise;
        },
      },
    });
    try {
      const first = vm.interpret('Host.call("slow", "")\nvar shared = 42');
      const second = vm.interpret("System.print(shared)");
      await entered.promise;
      expect(vm.output()).toBe("");
      gate.resolve("");
      expect(await first).toBe(0);
      expect(await second).toBe(0);
      expect(vm.output()).toBe("42\n");
    } finally {
      gate.resolve("");
      await vm.dispose();
    }
  });

  test("dispose rejects active and queued work and ignores a late host reply", async () => {
    const entered = deferred<undefined>();
    const gate = deferred<string>();
    let touched = false;
    const vm = await createTestVM({
      methods: {
        slow: () => {
          entered.resolve(undefined);
          return gate.promise;
        },
        touch: () => {
          touched = true;
        },
      },
    });
    const active = vm
      .interpret('Host.call("slow", "")\nHost.call("touch", "")')
      .catch((e: unknown) => {
        if (!(e instanceof Error)) throw new Error("Expected VM disposal Error", { cause: e });
        return e.message;
      });
    const queued = vm.interpret('System.print("queued")').catch((e: unknown) => {
      if (!(e instanceof Error)) throw new Error("Expected VM disposal Error", { cause: e });
      return e.message;
    });
    await entered.promise;
    await vm.dispose();
    await vm.dispose();
    expect(await active).toBe("wren: VM disposed");
    expect(await queued).toBe("wren: VM disposed");
    expect(
      await vm.interpret("").catch((e: unknown) => {
        if (!(e instanceof Error)) throw new Error("Expected VM disposal Error", { cause: e });
        return e.message;
      }),
    ).toBe("wren: VM disposed");
    gate.resolve("late");
    const next = await createTestVM();
    expect(await next.interpret('System.print("fresh")')).toBe(0);
    expect(touched).toBe(false);
    expect(vm.output()).toBe("");
    await next.dispose();
  });

  test("binary results preserve slice bounds, ArrayBuffers and arbitrary bytes", async () => {
    const whole = new Uint8Array([10, 0, 255, 20]);
    const owned = new Uint8Array([0, 254]);
    let received: Uint8Array | undefined;
    const vm = await createTestVM({
      binMethods: {
        slice: () => whole.subarray(1, 3),
        buffer: () => owned.buffer,
        echo: (bytes) => {
          received = bytes;
          return bytes;
        },
      },
    });
    try {
      expect(
        await vm.interpret(`
        var a = Host.callBin("slice", "")
        var b = Host.callBin("buffer", "")
        var c = Host.callBin("echo", a)
        System.print(c.bytes.count)
        System.print(c.bytes[0])
        System.print(c.bytes[1])
        System.print(b.bytes[1])
      `),
      ).toBe(0);
      expect(vm.output()).toBe("2\n0\n255\n254\n");
      expect(whole.byteLength).toBe(4); // unrelated bytes are never detached
      expect(owned.byteLength).toBe(thread === "worker" ? 0 : 2);
      expect(received?.byteLength).toBe(thread === "worker" ? 0 : 2);
    } finally {
      await vm.dispose();
    }
  });
});
