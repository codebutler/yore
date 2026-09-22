// Executed tests for the Wren VM itself — the first ones in the repo that
// actually run wasm rather than stubbing the bridge. Everything asserted
// here was measured against vendor/wren/wren.wasm, not assumed.
//
// The error-event shapes below are a contract: Scribe's Run pane and
// droplets' console both format `onError` output, and the compile-error
// gutter marks planned for the editor parse it.

import { test, expect } from "bun:test";
import { createTestVM, deferred, tick } from "./test-vm.ts";

test("prints and evaluates expressions", async () => {
  const vm = await createTestVM();
  expect(await vm.interpret('System.print("hi")')).toBe(0);
  expect(await vm.interpret("System.print(6 * 7)")).toBe(0);
  // System.print writes the value and the newline as two separate calls.
  expect(vm.output()).toBe("hi\n42\n");
  expect(vm.errors()).toEqual([]);
  vm.dispose();
});

test("vars persist across interprets in one VM", async () => {
  const vm = await createTestVM();
  await vm.interpret("var counter = 41");
  await vm.interpret("counter = counter + 1\nSystem.print(counter)");
  expect(vm.output()).toBe("42\n");
  vm.dispose();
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
  a.dispose();
  b.dispose();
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
  vm.dispose();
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
  vm.dispose();
});

test("runtime error from the VM itself reports the same shape", async () => {
  const vm = await createTestVM();
  expect(await vm.interpret("var a = [1]\nSystem.print(a[5])\n")).toBe(2);
  expect(vm.errors()).toEqual([
    { type: 1, module: "", line: -1, message: "Subscript out of bounds." },
    { type: 2, module: "main", line: 2, message: "(script)" },
  ]);
  vm.dispose();
});

test("a VM survives an error and keeps its state", async () => {
  const vm = await createTestVM();
  await vm.interpret("var kept = 7");
  expect(await vm.interpret('Fiber.abort("nope")')).toBe(2);
  vm.reset();
  expect(await vm.interpret("System.print(kept)")).toBe(0);
  expect(vm.output()).toBe("7\n");
  vm.dispose();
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
  vm.dispose();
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
  vm.dispose();
});

test("an async host method suspends the fiber and resumes it (ASYNCIFY)", async () => {
  const gate = deferred<string>();
  const vm = await createTestVM({ methods: { slow: () => gate.promise } });
  const run = vm.interpret(
    'System.print("a")\nSystem.print(Host.call("slow", ""))\nSystem.print("b")\n',
  );
  let settled = false;
  void run.then(() => {
    settled = true;
  });
  await tick();
  // The fiber is parked inside Host.call: the first print already landed,
  // the ones after it have not, and the interpret is still pending.
  expect(vm.output()).toBe("a\n");
  expect(settled).toBe(false);

  gate.resolve("mid");
  expect(await run).toBe(0);
  expect(vm.output()).toBe("a\nmid\nb\n");
  vm.dispose();
});

// NOT tested here, deliberately: a host method that REJECTS wedges the VM.
// The rejection escapes from inside Emscripten's handleSleep, so the
// interpret promise never settles and the error lands on the global
// unhandled-rejection handler instead of the caller. Pinning that in a test
// would mean asserting on an unhandled rejection; it is recorded in the W0
// report as a gap for the worker-hosted VM (W1) to close.

test("interprets across two VMs are serialised, not interleaved", async () => {
  const gate = deferred<string>();
  const a = await createTestVM({ methods: { slow: () => gate.promise } });
  const b = await createTestVM();

  const runA = a.interpret('System.print("a1")\nHost.call("slow", "")\nSystem.print("a2")\n');
  const runB = b.interpret('System.print("b1")\nSystem.print("b2")\n');
  await tick();
  // B's interpret is queued behind A's parked fiber — ASYNCIFY keeps one
  // suspended stack per module instance, so `tail` runs them one at a time.
  expect(a.output()).toBe("a1\n");
  expect(b.output()).toBe("");

  gate.resolve("");
  expect(await runA).toBe(0);
  expect(await runB).toBe(0);
  expect(a.output()).toBe("a1\na2\n");
  expect(b.output()).toBe("b1\nb2\n");
  a.dispose();
  b.dispose();
});

test("dispose frees the VM id for reuse and detaches its host", async () => {
  const first = await createTestVM();
  const id = first.id;
  await first.interpret('var gone = "yes"');
  first.dispose();

  const second = await createTestVM();
  expect(second.id).toBe(id); // the C table reuses the freed slot
  // …but it is a brand-new VM: the old module state is gone.
  expect(await second.interpret("System.print(gone)")).toBe(1);
  expect(second.output()).toBe("");
  second.dispose();
});
