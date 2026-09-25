// std/signal (sdk/std/signal.wren) on the real VM: the reactive core a
// script's bind<Prop>(signal) and each(signal) run on, and its parity with
// sdk/std/signal.ts — every TypeScript export has its Wren spelling.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { parseWrenClasses } from "./reference.ts";
import { createTestVM, type TestVM } from "./test-vm.ts";

let vm: TestVM | null = null;
afterEach(() => {
  vm?.dispose();
  vm = null;
});

async function run(source: string): Promise<string> {
  vm = await createTestVM({ stdlib: true });
  await vm.interpret(`import "std/signal" for Signal, Computed\n${source}`);
  const errors = vm.errors().map((e) => `${e.line}: ${e.message}`);
  expect(errors).toEqual([]);
  return vm.output();
}

test("a signal, a computed that reads it at once, an effect that follows it", async () => {
  expect(
    await run(`
var count = Signal.new(1)
var double = Signal.computed { count.value * 2 }
var seen = []
var stop = Signal.effect { seen.add(double.value) }
count.value = 5
System.print(double.value)
count.set(5)
stop.call()
count.value = 7
System.print(seen)
System.print(count.get)
`),
  ).toBe("10\n[2, 10]\n7\n");
});

test("untrack, onCleanup, root", async () => {
  expect(
    await run(`
var a = Signal.new(1)
var b = Signal.new(10)
var runs = 0
Signal.effect {
  runs = runs + 1
  a.value
  Signal.untrack { b.value }
  Signal.onCleanup { System.print("cleanup") }
}
b.value = 11
a.value = 2
Signal.root {|dispose|
  Signal.effect { Signal.onCleanup { System.print("root gone") } }
  dispose.call()
}
System.print(runs)
`),
  ).toBe("cleanup\nroot gone\n2\n");
});

test("mapArray keeps what it made of an item kept by identity", async () => {
  expect(
    await run(`
var x = {"n": 1}
var y = {"n": 2}
var list = Signal.new([x])
var made = 0
var rows = Signal.mapArray(Fn.new { list.value }) {|item|
  made = made + 1
  Signal.onCleanup { System.print("gone %(item["n"])") }
  return "row %(item["n"])"
}
System.print(rows.call())
list.value = [y, x]
System.print(rows.call())
list.value = [y]
System.print(rows.call())
System.print(made)
`),
  ).toBe("[row 1]\n[row 2, row 1]\ngone 1\n[row 2]\n2\n");
});

test("parity: every export of sdk/std/signal.ts has its Wren spelling", () => {
  const root = join(import.meta.dir, "../..");
  const file = join(root, "sdk/std/signal.ts");
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const exported: string[] = [];
  for (const st of sf.statements) {
    const exp = ts.getCombinedModifierFlags(st as ts.Declaration) & ts.ModifierFlags.Export;
    if (!exp) continue;
    if (ts.isFunctionDeclaration(st) && st.name) exported.push(st.name.text);
    if (ts.isInterfaceDeclaration(st))
      for (const m of st.members) if (m.name) exported.push(`${st.name.text}.${m.name.getText()}`);
  }
  // TypeScript → Wren. A new TS export fails here until its Wren spelling
  // exists and is listed.
  const WREN: Record<string, string> = {
    signal: "static new(_)",
    computed: "static computed(_)",
    effect: "static effect(_)",
    root: "static root(_)",
    onCleanup: "static onCleanup(_)",
    untrack: "static untrack(_)",
    mapArray: "static mapArray(_,_)",
    "ReadSignal.get": "get",
    "Signal.set": "set(_)",
  };
  expect(exported.filter((e) => !(e in WREN))).toEqual([]);
  const classes = parseWrenClasses(readFileSync(join(root, "sdk/std/signal.wren"), "utf8"));
  const signal = classes.find((c) => c.name === "Signal")!;
  const computed = classes.find((c) => c.name === "Computed")!;
  const have = new Set(signal.members.map((m) => m.signature));
  expect(Object.values(WREN).filter((sig) => !have.has(sig))).toEqual([]);
  // A computed reads like a signal.
  expect(computed.members.map((m) => m.signature)).toContain("get");
});
