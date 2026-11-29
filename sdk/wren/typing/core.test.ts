import { required as requireFixture } from "../../std/testing/required.ts";
// core.wren is the core's types, never its members: every head in it must
// name a member the VM has, with the same signature and superclass, and
// every annotation in it must parse. So the file cannot invent a member,
// drift from an overload, or leave a type silently unread.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declaredTypes } from "../language/declared.ts";
import { outline } from "../outline.ts";
import { coreClasses } from "../reference.ts";

const ROOT = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const SOURCE = read("sdk/wren/typing/core.wren");
const VM = coreClasses({
  c: read("vendor/wren-docs/src/wren_core.c"),
  wren: read("vendor/wren-docs/src/wren_core.wren"),
  optional: [
    read("vendor/wren-docs/src/wren_opt_random.wren"),
    read("vendor/wren-docs/src/wren_opt_meta.wren"),
  ],
});

describe("core.wren", () => {
  const declared = declaredTypes(SOURCE);

  test("declares only classes and members the VM has", () => {
    const unknown: string[] = [];
    for (const [name, cls] of declared) {
      const vm = VM.get(name);
      if (!vm) {
        unknown.push(name);
        continue;
      }
      expect(`${name} is ${cls.superclass ?? "Object"}`).toBe(
        `${name} is ${vm.superclass ?? "Object"}`,
      );
      const have = new Set(vm.members.map((m) => m.signature));
      for (const sig of cls.members.keys()) if (!have.has(sig)) unknown.push(`${name}.${sig}`);
    }
    expect(unknown).toEqual([]);
  });

  test("every annotation parses", () => {
    const unread: string[] = [];
    for (const cls of outline(SOURCE).classes) {
      const types = requireFixture(
        declared.get(cls.name),
        "core.test.ts:48: expected declared.get(cls.name)",
      );
      for (const m of cls.members) {
        const sig = [...types.members.keys()][cls.members.indexOf(m)];
        const t = requireFixture(
          types.members.get(sig),
          "core.test.ts:51: expected types.members.get(sig)",
        );
        if (m.returns && !t.returns)
          unread.push(`${cls.name}.${String(sig)} returns ${m.returns.text}`);
        m.parameters.forEach((p, i) => {
          if (p.type && !t.params[i])
            unread.push(`${cls.name}.${String(sig)} ${p.name} as ${p.type.text}`);
        });
      }
      if (cls.superclassType && !types.superclassType)
        unread.push(`${cls.name} is ${cls.superclassType.text}`);
    }
    expect(unread).toEqual([]);
  });

  test("every member has a result, and no signature is written twice", () => {
    for (const cls of outline(SOURCE).classes) {
      const sigs = [...(declared.get(cls.name)?.members.keys() ?? [])];
      expect(sigs.length).toBe(cls.members.length);
      for (const m of cls.members)
        expect(`${cls.name}.${m.name} ${m.returns ? "typed" : "untyped"}`).toBe(
          `${cls.name}.${m.name} typed`,
        );
    }
  });
});
