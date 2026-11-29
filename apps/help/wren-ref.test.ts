import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Help's generated Wren reference: the member lists come from source, every
// member has an authored description, no description is stale, and every
// core signature the reference documents exists in the VM pc ships.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "../../sdk/wren/stdlib-files.ts";
import { GENERATED_MODULES } from "../../sdk/wren/generated/index.ts";
import { bindingClass } from "../../sdk/wren/bindings/model.ts";
import {
  CORE_CLASSES,
  DESKTOP_CLASSES,
  DESKTOP_INTERNAL,
  descriptorClassDoc,
  OPTIONAL_CLASSES,
  canonicalSignature,
  classDocPath,
  classPageMarkdown,
  coreClasses,
  docCoverage,
  isPrivateName,
  parseClassDoc,
  parseWrenClasses,
  type WrenClass,
} from "../../sdk/wren/reference.ts";

const ROOT = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const CORE = coreClasses({
  c: read("vendor/wren-docs/src/wren_core.c"),
  wren: read("vendor/wren-docs/src/wren_core.wren"),
  optional: [
    read("vendor/wren-docs/src/wren_opt_random.wren"),
    read("vendor/wren-docs/src/wren_opt_meta.wren"),
  ],
});

const GENERATED = GENERATED_MODULES.flatMap((m) =>
  m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [d])),
);

function desktopClasses(): Map<string, WrenClass> {
  const out = new Map<string, WrenClass>();
  for (const file of [...STDLIB_FILES, ...Object.values(STDLIB_MODULE_FILES)])
    for (const cls of parseWrenClasses(read(file))) out.set(cls.name, cls);
  for (const desc of GENERATED) out.set(desc.name, bindingClass(desc));
  return out;
}

describe("signatures", () => {
  test("canonical spelling is Wren's arity form", () => {
    expect(canonicalSignature("abs")).toBe("abs");
    expect(canonicalSignature("atan(x)")).toBe("atan(_)");
    expect(canonicalSignature("clamp(min, max)")).toBe("clamp(_,_)");
    expect(canonicalSignature("Num.fromString(value)")).toBe("static fromString(_)");
    expect(canonicalSignature("Num.pi")).toBe("static pi");
    expect(canonicalSignature("[index]=(value)")).toBe("[_]=(_)");
    expect(canonicalSignature("+(other)")).toBe("+(_)");
    expect(canonicalSignature("...(to)")).toBe("...(_)");
    expect(canonicalSignature("call(arguments...)")).toBe("call(...)");
    expect(canonicalSignature("trim()")).toBe("trim()");
  });

  test("Wren source parsing sees getters, setters, operators and privates", () => {
    const [cls] = parseWrenClasses(
      [
        "class Box is Sequence {",
        '  construct new(v) { _v = "}" }',
        "  static make() { Box.new(1) }",
        "  value { _v }",
        "  value=(v) { _v = v }",
        "  [i] { _v }",
        "  <=(other) { true }",
        "  -{ 0 }",
        '  toString { "%(_v["k"])" }',
        "  helper_() { null }",
        "  foreign native(a, b)",
        "}",
      ].join("\n"),
    );
    expect(cls.name).toBe("Box");
    expect(cls.superclass).toBe("Sequence");
    expect(cls.members.map((m) => m.signature)).toEqual([
      "static new(_)",
      "static make()",
      "value",
      "value=(_)",
      "[_]",
      "<=(_)",
      "-",
      "toString",
      "native(_,_)",
    ]);
  });
});

describe("vendored Wren docs match the VM pc builds", () => {
  test("fetch.sh, SOURCE.md and vendor/wren/build.sh pin one fork commit", () => {
    const ref = (text: string, re: RegExp) => re.exec(text)?.[1];
    const built = ref(read("vendor/wren/build.sh"), /WREN_REF:-([0-9a-f]{40})/);
    expect(built).toBeTruthy();
    expect(ref(read("vendor/wren-docs/fetch.sh"), /WREN_REF:-([0-9a-f]{40})/)).toBe(built);
    expect(ref(read("vendor/wren-docs/SOURCE.md"), /Commit: ([0-9a-f]{40})/)).toBe(built);
    expect(ref(read("vendor/wren/SOURCE.md"), /Commit:\s+([0-9a-f]{40})/)).toBe(built);
  });
});

describe("Core Library reference", () => {
  test("every documented class has members parsed from source", () => {
    for (const name of [...CORE_CLASSES, ...OPTIONAL_CLASSES]) {
      const cls = requiredFixtureValue(
        CORE.get(name),
        "every documented class has members parsed from source requires CORE.get(name)",
      );
      // Bool and Null are tiny, but nothing is empty.
      expect(`${name}: ${String(cls.members.length)}`).not.toBe(`${name}: 0`);
    }
    expect(
      requiredFixtureValue(
        CORE.get("Num"),
        'every documented class has members parsed from source requires CORE.get("Num")',
      ).members.some((m) => m.signature === "static fromString(_)"),
    ).toBe(true);
    expect(
      requiredFixtureValue(
        CORE.get("String"),
        'every documented class has members parsed from source requires CORE.get("String")',
      ).members.some((m) => m.signature === "split(_)"),
    ).toBe(true);
    expect(
      requiredFixtureValue(
        CORE.get("Fn"),
        'every documented class has members parsed from source requires CORE.get("Fn")',
      ).members.some((m) => m.signature === "call(...)"),
    ).toBe(true);
  });

  for (const name of [...CORE_CLASSES, ...OPTIONAL_CLASSES]) {
    test(`${name}: every member described, no stale descriptions`, () => {
      const path = classDocPath("core", name);
      expect(existsSync(join(ROOT, path))).toBe(true);
      const coverage = docCoverage(
        requiredFixtureValue(CORE.get(name), "apps/help/wren-ref.test.ts requires CORE.get(name)"),
        parseClassDoc(read(path)),
      );
      expect(coverage).toEqual({ missing: [], orphaned: [] });
    });
  }

  test("every documented core signature exists in the shipped VM", async () => {
    // Wren has no method reflection, so call each one and look for the VM's
    // own "does not implement" — arguments are nulls, and any OTHER error
    // (a type check) proves the method is there.
    const receivers: Record<string, string> = {
      Object: "Object",
      Class: "Num",
      Bool: "true",
      Null: "null",
      Num: "1",
      String: '"s"',
      Sequence: "[1]",
      List: "[1]",
      Map: "{1: 2}",
      MapEntry: "MapEntry.new(1, 2)",
      Range: "1..2",
      Fn: "Fn.new {}",
      Fiber: "Fiber.new {}",
      Random: "Random.new(1)",
    };
    const imports: Record<string, string> = {
      Random: 'import "random" for Random\n',
      Meta: 'import "meta" for Meta\n',
    };
    const missing: string[] = [];
    // A control member that does not exist, so a probe that can never say
    // MISSING (a vacuous pass) fails here instead.
    const control = new Map<string, WrenClass>([
      [
        "Num",
        {
          name: "Num",
          superclass: "Object",
          isForeign: false,
          members: [
            { signature: "bogus(_)", display: "bogus(x)", kind: "method", isStatic: false },
          ],
        },
      ],
    ]);
    for (const [name, cls] of [...CORE, ...control]) {
      const vm = await createTestVM({ stdlib: true });
      try {
        for (const m of cls.members) {
          const sig = m.signature.replace(/^static /, "").replace("(...)", "()");
          const recv = m.isStatic ? name : receivers[name];
          const name0 = sig.replace(/[([=].*$/, "");
          const arity = /\(([^)]*)\)/.exec(sig)?.[1]?.split(",").filter(Boolean).length ?? 0;
          const args = Array(arity).fill("null").join(", ");
          let expr: string;
          if (sig === "[_]") expr = "r[null]";
          else if (sig === "[_]=(_)") expr = "r[null] = null";
          else if (m.kind === "operator" && arity === 1) expr = `r ${name0} null`;
          else if (m.kind === "operator") expr = `${name0}r`;
          else if (m.kind === "setter") expr = `r.${name0} = null`;
          else if (m.kind === "getter") expr = `r.${name0}`;
          else expr = `r.${name0}(${args})`;
          vm.reset();
          await vm.interpret(
            `${imports[name] ?? ""}var r = ${String(recv)}\n` +
              `var e = Fiber.new { ${expr} }.try()\n` +
              `if (e is String && e.contains("does not implement '${sig}'")) System.print("MISSING")\n`,
          );
          if (vm.output().includes("MISSING")) missing.push(`${name}.${m.signature}`);
        }
      } finally {
        await vm.dispose();
      }
    }
    expect(missing).toEqual(["Num.bogus(_)"]);
  });

  test("a class page renders members with their authored headings", () => {
    const md = classPageMarkdown(
      requiredFixtureValue(
        CORE.get("Num"),
        'a class page renders members with their authored headings requires CORE.get("Num")',
      ),
      parseClassDoc(read(classDocPath("core", "Num"))),
      {
        linkFor: (n) => `wren:core:${n}`,
      },
    );
    expect(md).toContain("# Num");
    expect(md).toContain("[Object](help://wren:core:Object)");
    expect(md).toContain("### `Num.fromString(");
    expect(md).not.toContain("_Not documented yet._");
  });
});

describe("Desktop Library reference", () => {
  const classes = desktopClasses();

  test("every public stdlib class is documented or listed as internal", () => {
    const documented = new Set(DESKTOP_CLASSES.map((c) => c.name));
    const unaccounted = [...classes.keys()].filter(
      (n) => !isPrivateName(n) && n !== "Host" && !documented.has(n) && !DESKTOP_INTERNAL.has(n),
    );
    expect(unaccounted).toEqual([]);
    for (const { name, file } of DESKTOP_CLASSES) {
      const declared =
        file === null
          ? GENERATED.some((d) => d.name === name)
          : parseWrenClasses(read(file)).some((c) => c.name === name);
      expect(declared).toBe(true);
    }
  });

  for (const { name, file } of DESKTOP_CLASSES) {
    test(`${name}: every member described, no stale descriptions`, () => {
      // A generated class's page is its JSDoc; a hand-written one's is
      // docs/wren/desktop/<name>.md.
      const desc = GENERATED.find((d) => d.name === name);
      if (file === null) {
        expect(existsSync(join(ROOT, classDocPath("desktop", name)))).toBe(false);
        const doc = descriptorClassDoc(
          requiredFixtureValue(desc, "apps/help/wren-ref.test.ts requires desc"),
        );
        expect(
          docCoverage(
            requiredFixtureValue(
              classes.get(name),
              "apps/help/wren-ref.test.ts requires classes.get(name)",
            ),
            doc,
          ),
        ).toEqual({ missing: [], orphaned: [] });
        const blank = [...doc.members].filter(([, m]) => !m.body.trim()).map(([k]) => k);
        expect(blank).toEqual([]);
        return;
      }
      const path = classDocPath("desktop", name);
      expect(existsSync(join(ROOT, path))).toBe(true);
      const coverage = docCoverage(
        requiredFixtureValue(
          classes.get(name),
          "apps/help/wren-ref.test.ts requires classes.get(name)",
        ),
        parseClassDoc(read(path)),
      );
      expect(coverage).toEqual({ missing: [], orphaned: [] });
    });
  }
});
