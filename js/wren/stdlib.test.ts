// First executed tests for the Wren stdlib (js/wren/stdlib/). These
// boot the REAL bootstrap — hostSource + json.wren + ensure.wren + the rest,
// plus the synthesized per-app classes — and override only the host methods
// a given test exercises. createVM merges `methods` over stdlibMethods(), so
// an override wins without the DOM-backed original ever being called.
//
// Each host method takes and returns a JSON string: that is the
// Host.callJSON(name, arg) envelope every stdlib class uses.

import { describe, test, expect } from "bun:test";
import { createTestVM as createVMForTest } from "./test-vm.ts";
import { implement } from "./bindings/define.ts";
import { bindHost } from "./bindings/dispatch.ts";
import { Clipboard } from "./stdlib/clipboard.ts";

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

  test("JSON.parse accepts and rejects exactly what JavaScript's JSON.parse does", async () => {
    // RFC 8259 edge cases. JavaScript's JSON.parse is the oracle: Wren must
    // accept the same texts, and what it builds must write back out as an
    // equal value.
    const cases = [
      '{"a": [1, 2.5, -3e2, 0, -0.5E+1, 1e-2], "b": {"c": null}, "t": true, "f": false}',
      "[]",
      "{}",
      " \t\r\n42\n",
      '"x"',
      '"\\u00e9\\u00C9 \\/ \\" \\\\ \\b\\f\\n\\r\\t"',
      '"\\ud83d\\ude00 caf\u00e9 \u65e5\u672c"',
      '[[[]], [{}], [{"": ""}]]',
      "[1, 2 3]",
      "1 2",
      "[1,]",
      '{"a":1,}',
      '{"a" 1}',
      "{a: 1}",
      "01",
      "-01",
      "1.",
      ".5",
      "-",
      "1e",
      "1e+",
      "+1",
      "0x10",
      '"a\tb"',
      '"\\x"',
      '"\\u12"',
      '"\\u12G4"',
      '"unterminated',
      "",
      "[",
      '{"a": }',
      "nul",
      "True",
      "[1] x",
      "// no comments",
      "[,1]",
      '{"a":1 "b":2}',
    ];
    const vm = await createTestVM({ stdlib: true });
    const rc = await vm.interpret(`
    var cases = JSON.parse(${JSON.stringify(JSON.stringify(cases))})
    for (text in cases) {
      var f = Fiber.new { JSON.stringify(JSON.parse(text)) }
      var out = f.try()
      System.print(f.error == null ? "ok " + out : "err")
    }
  `);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    const lines = vm.output().trimEnd().split("\n");
    expect(lines.length).toBe(cases.length);
    cases.forEach((text, i) => {
      let want: unknown;
      try {
        want = JSON.parse(text);
      } catch {
        expect([text, lines[i]]).toEqual([text, "err"]);
        return;
      }
      expect(lines[i].startsWith("ok ")).toBe(true);
      expect([text, JSON.parse(lines[i].slice(3))]).toEqual([text, want]);
    });
    vm.dispose();
  });

  test("JSON: lone surrogates decode to U+FFFD; nan and infinity write as null", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    System.print(JSON.parse("\\"\\\\ud83d!\\"") == "\\uFFFD!")
    System.print(JSON.stringify([1 / 0, -1 / 0, 0 / 0]))
  `);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("true\n[null,null,null]\n");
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
    // Fiber.abort only renders a string. Ensure aborts `message`, not the
    // ArgumentError object, or the embedder would see "[error object]".
    expect(errs[0]).toEqual({
      type: 1,
      module: "",
      line: -1,
      message: "Expected 'Num' argument for 'ms'",
    });
    // Stdlib frames keep W0's bootstrap line numbers under their own module
    // label; the user's call site stays main:1 (js/wren/source-lines.ts).
    expect(errs.slice(1)).toEqual([
      { type: 2, module: "stdlib", line: 572, message: "raise()" },
      { type: 2, module: "stdlib", line: 583, message: "argumentError(_)" },
      { type: 2, module: "stdlib", line: 610, message: "type(_,_,_)" },
      { type: 2, module: "stdlib", line: 587, message: "num(_,_)" },
      { type: 2, module: "stdlib", line: 684, message: "sleep(_)" },
      { type: 2, module: "main", line: 1, message: "(script)" },
    ]);
    vm.dispose();
  });

  test("Clipboard reads and writes through the host", async () => {
    let board = "copied";
    const vm = await createTestVM({
      stdlib: true,
      ...bindHost([
        implement(Clipboard, {
          read: () => board,
          write: ({ text }) => {
            board = text;
          },
        }),
      ]),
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
