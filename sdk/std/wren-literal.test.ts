// wrenString, read back by the real VM: whatever the text, the literal is that
// text and runs nothing.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createTestVM } from "../wren/test-vm.ts";
import { isWrenClassName, isWrenName, WREN_KEYWORDS, wrenString } from "./wren-literal.ts";

const TEXTS = [
  "plain",
  "50% off.pdf",
  "%",
  '%(System.print("ran"))',
  '\\%(System.print("ran"))',
  'quo"ted',
  "back\\slash\\",
  "line\nbreak\r\ttab\b\f",
  "\u0000\u0007\u001b\u007f",
  "ünïcödé 🌶",
  "\u2028\u2029",
  '") System.print("ran',
];

test("every text comes back as itself, and none of it runs", async () => {
  const vm = await createTestVM();
  try {
    for (const text of TEXTS) {
      vm.reset();
      const code = await vm.interpret(
        `{\n  var s = ${wrenString(text)}\n  System.print(s.codePoints.toList)\n}`,
      );
      expect(vm.errors()).toEqual([]);
      expect(code).toBe(0);
      const points = Array.from(text, (c) => c.codePointAt(0));
      expect(vm.output()).toBe(`[${points.join(", ")}]\n`);
    }
  } finally {
    await vm.dispose();
  }
});

test("a name is one exactly when the compiler takes it", async () => {
  const core = readFileSync(
    new URL("../../vendor/wren-docs/src/wren_core.wren", import.meta.url),
    "utf8",
  );
  const names = [
    ...WREN_KEYWORDS,
    ...[...core.matchAll(/^class (\w+)/gm)].map(([, name]) => String(name)),
    "Object",
    "Class",
    "Random",
    "of",
    "or",
    "record",
    "a",
    "A",
    "Zz9",
    "9a",
    "é",
    "a b",
    "",
    ...[64, 65].flatMap((n) => ["A".repeat(n), "a".repeat(n)]),
  ];
  const vm = await createTestVM();
  const compiles = async (source: string) => {
    vm.reset();
    return (await vm.interpret(source)) === 0;
  };
  try {
    for (const [i, name] of names.entries()) {
      const holds = `Holds${String(i)}_`;
      const member = await compiles(
        `class ${holds} {\n  static ${name}() { 1 }\n}\n${holds}.${name}()`,
      );
      expect({ name, member }).toEqual({ name, member: isWrenName(name) });
      if (/^[A-Z]/.test(name))
        expect({ name, declared: await compiles(`class ${name} {}`) }).toEqual({
          name,
          declared: isWrenClassName(name),
        });
    }
  } finally {
    await vm.dispose();
  }
});
