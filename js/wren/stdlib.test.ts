// First executed tests for the Wren stdlib (js/wren/stdlib/*.wren). These
// boot the REAL bootstrap — hostSource + json.wren + ensure.wren + the rest,
// plus the synthesized per-app classes — and override only the host methods
// a given test exercises. createVM merges `methods` over stdlibMethods(), so
// an override wins without the DOM-backed original ever being called.
//
// Each host method takes and returns a JSON string: that is the
// Host.callJSON(name, arg) envelope every stdlib class uses.

import { describe, test, expect } from "bun:test";
import { createTestVM as createVMForTest } from "./test-vm.ts";

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  const createTestVM = (opts: Parameters<typeof createVMForTest>[0] = {}) =>
    createVMForTest({ ...opts, thread });

  test("JSON round-trips values through pure Wren", async () => {
    const vm = await createTestVM({ stdlib: true });
    const rc = await vm.interpret(`
    var original = { "name": "pc", "n": 42, "ok": true, "list": [1, 2, 3], "nil": null }
    var round = JSON.parse(JSON.stringify(original))
    System.print(round["name"])
    System.print(round["n"])
    System.print(round["ok"])
    System.print(round["list"][2])
    System.print(round["nil"])
    System.print(JSON.stringify([1, "two", false]))
  `);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("pc\n42\ntrue\n3\nnull\n" + '[1,"two",false]\n');
    vm.dispose();
  });

  test("JSON.parse handles nesting, escapes and whitespace", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    var v = JSON.parse("  { \\"a\\": { \\"b\\": [10, -2.5] }, \\"s\\": \\"x\\\\ny\\" }  ")
    System.print(v["a"]["b"][1])
    System.print(v["s"].count)
  `);
    expect(vm.output()).toBe("-2.5\n3\n");
    vm.dispose();
  });

  test("Host.callJSON encodes the arg and decodes the result", async () => {
    const seen: string[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "test.echo": (json) => {
          seen.push(json);
          return JSON.stringify({ got: JSON.parse(json) });
        },
      },
    });
    await vm.interpret('System.print(Host.callJSON("test.echo", [1, "two"])["got"][1])');
    expect(seen).toEqual(['[1,"two"]']);
    expect(vm.output()).toBe("two\n");
    vm.dispose();
  });

  test("Time.now and Time.sleep go through their host methods", async () => {
    const slept: number[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "time.now": () => JSON.stringify(1_700_000_000_000),
        "time.sleep": (json) => {
          slept.push(JSON.parse(json));
          return JSON.stringify(null);
        },
      },
    });
    const rc = await vm.interpret("System.print(Time.now)\nTime.sleep(25)\n");
    expect(rc).toBe(0);
    expect(vm.output()).toBe("1700000000000\n");
    expect(slept).toEqual([25]);
    vm.dispose();
  });

  test("Ensure aborts the fiber before a bad arg reaches the host", async () => {
    const slept: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "time.sleep": (json) => {
          slept.push(json);
          return JSON.stringify(null);
        },
      },
    });
    expect(await vm.interpret('Time.sleep("soon")')).toBe(2);
    expect(slept).toEqual([]);
    const errs = vm.errors();
    // Ensure raises an ArgumentError OBJECT via Fiber.abort, and Wren only
    // renders a string error value — any other value reports as the literal
    // "[error object]". So the useful text ("Expected 'Num' argument for
    // 'ms'") never reaches the embedder: every stdlib validation failure
    // prints as "[error object]" (droplets with line -1, Scribe at the
    // user's calling line). Pinned here as the current contract, not as the
    // desired one.
    expect(errs[0]).toEqual({
      type: 1,
      module: "",
      line: -1,
      message: "[error object]",
    });
    // Stdlib frames keep W0's bootstrap line numbers under their own module
    // label; the user's call site stays main:1 (js/wren/source-lines.ts).
    expect(errs.slice(1)).toEqual([
      { type: 2, module: "stdlib", line: 470, message: "raise()" },
      { type: 2, module: "stdlib", line: 481, message: "argumentError(_)" },
      { type: 2, module: "stdlib", line: 506, message: "type(_,_,_)" },
      { type: 2, module: "stdlib", line: 485, message: "num(_,_)" },
      { type: 2, module: "stdlib", line: 655, message: "sleep(_)" },
      { type: 2, module: "main", line: 1, message: "(script)" },
    ]);
    vm.dispose();
  });

  test("Clipboard reads and writes through the host", async () => {
    let board = "copied";
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "clipboard.read": () => JSON.stringify(board),
        "clipboard.write": (json) => {
          board = JSON.parse(json);
          return JSON.stringify(null);
        },
      },
    });
    await vm.interpret('System.print(Clipboard.read())\nClipboard.write("pasted")\n');
    expect(vm.output()).toBe("copied\n");
    expect(board).toBe("pasted");
    // Ensure guards the write side too.
    vm.reset();
    expect(await vm.interpret("Clipboard.write(7)")).toBe(2);
    expect(board).toBe("pasted");
    vm.dispose();
  });

  test("Runtime reports the embedder metadata scripts branch on", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    System.print(Runtime.NAME)
    System.print(Runtime.hasCapability("json"))
    System.print(Runtime.hasCapability("sockets"))
    System.print(JSON.parse(JSON.stringify(Runtime.details))["wrenVersion"])
  `);
    expect(vm.output()).toBe("pc\ntrue\nfalse\n0.4.0\n");
    vm.dispose();
  });
});
