import { required as requireFixture } from "../std/testing/required.ts";
// The round-trip gate (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 6.3, T9b): every declaration file under docs/wren/declarations/, parsed
// back with the language's own reader, says exactly the types the
// descriptors do — each record's fields, each class's type parameters and
// superclass, each member's parameters, result and own type parameters.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { outline } from "./outline.ts";
import { GENERATED_MODULES } from "./generated/index.ts";
import { descriptorClassDoc } from "./reference.ts";
import { declarationFiles } from "./declarations-document.ts";
import { declaredMembers, fluentResult } from "./language/declaration-source.ts";
import { annotationType, classTypes, memberTypes, type Named } from "./language/declared.ts";
import { bindingLangClass, classRecords } from "./language/library.ts";
import type { LangClass, Type } from "./language/types.ts";
import { nonNull } from "./typing/model.ts";
import { bindingSignatures } from "./bindings/signatures.ts";
import { TestWindow } from "./generated/system/testing/TestWindow.ts";

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const ROOT = join(import.meta.dir, "../..");
const files = declarationFiles();

/** A type with every named record's fields dropped: a record is compared
 *  by its name here and by its own declaration below. */
function byName(t: Type | undefined): Type | undefined {
  if (!t) return t;
  switch (t.kind) {
    case "record":
      // A record twinned with a value class is written as the class.
      if (t.name && classes.has(t.name)) return { kind: "class", name: t.name };
      return t.name ? { kind: "record", name: t.name, fields: {} } : t;
    case "union":
      return {
        kind: "union",
        of: t.of.map((x) =>
          requireFixture(byName(x), "declarations.test.ts:37: expected byName(x)"),
        ),
      };
    case "class":
      return t.args
        ? {
            ...t,
            args: t.args.map((x) =>
              requireFixture(byName(x), "declarations.test.ts:39: expected byName(x)"),
            ),
          }
        : t;
    case "fn":
      return {
        ...t,
        params: t.params.map((x) =>
          requireFixture(byName(x), "declarations.test.ts:43: expected byName(x)"),
        ),
        ...(t.returns
          ? {
              returns: requireFixture(
                byName(t.returns),
                "declarations.test.ts:44: expected byName(t.returns)",
              ),
            }
          : {}),
      };
    default:
      return t;
  }
}

// Every class and record the descriptors describe.
const classes = new Map<string, LangClass>();
const records = new Map<string, Type>();
for (const m of GENERATED_MODULES)
  for (const desc of m.descriptors) {
    if (desc.kind === "topic") continue;
    const cls = bindingLangClass(desc, descriptorClassDoc(desc));
    classes.set(cls.name, cls);
    classRecords(cls, records);
  }

// A name in a declaration means a record when one of the files declares it.
const declaredRecords = new Set<string>();
for (const text of files.values())
  for (const r of outline(text).records) declaredRecords.add(r.name);
const named: Named = (name) =>
  declaredRecords.has(name) ? { kind: "record", name, fields: {} } : null;

describe("declaration files", () => {
  test("are current on disk", () => {
    for (const [path, text] of files) expect(readFileSync(join(ROOT, path), "utf8")).toBe(text);
  });

  test("declare every record the bindings name, once", () => {
    const seen: string[] = [];
    for (const text of files.values()) seen.push(...outline(text).records.map((r) => r.name));
    expect(seen.length).toBe(new Set(seen).size);
    expect(seen.sort()).toEqual([...records.keys()].filter((n) => !classes.has(n)).sort());
  });

  for (const [path, text] of files)
    test(`${path} reads back as its descriptors`, () => {
      const read = outline(text);
      for (const rec of read.records) {
        const want = records.get(rec.name);
        if (want?.kind !== "record") throw new Error(`${rec.name}: no such record`);
        const own = new Set(rec.typeParams.map((p) => p.name));
        expect(rec.fields.map((f) => f.name)).toEqual(Object.keys(want.fields));
        for (const f of rec.fields)
          expect([
            rec.name,
            f.name,
            byName(
              annotationType(
                requireFixture(f.type, "declarations.test.ts:90: expected f.type").text,
                own,
                named,
              ),
            ),
          ]).toEqual([rec.name, f.name, byName(want.fields[f.name].type)]);
      }
      for (const oc of read.classes) {
        const cls = classes.get(oc.name);
        if (!cls) throw new Error(`${oc.name}: no such class`);
        const { typeParams, superclassType } = classTypes(oc, named);
        expect(typeParams).toEqual([...(cls.typeParams ?? [])]);
        const base =
          cls.superclassType ??
          (cls.superclass && cls.superclass !== "Object"
            ? ({ kind: "class", name: cls.superclass } as const)
            : undefined);
        expect(byName(superclassType)).toEqual(byName(base));
        const members = declaredMembers(cls);
        expect(oc.members.map((m) => m.name)).toEqual(members.map((m) => m.name));
        oc.members.forEach((om, i) => {
          const m = members[i];
          const got = memberTypes(oc, om, named);
          const where = `${oc.name}.${m.name}/${String(m.params?.length ?? 0)}`;
          // A trailing optional parameter is written without its `or Null`
          // (the shorter overload is its absence), so either reads back.
          const want = (m.params ?? []).map((p, k) => {
            const t = byName(p.type);
            const bare = t && nonNull(t);
            return bare && equal(got.params[k] && byName(got.params[k]), bare) ? bare : t;
          });
          expect([where, got.params.map(byName)]).toEqual([where, want]);
          const result =
            m.kind === "setter" || m.kind === "constructor" || m.name === "[]="
              ? undefined
              : m.fluent && m.kind === "method"
                ? fluentResult(cls)
                : m.returns;
          expect([where, byName(got.returns)]).toEqual([where, byName(result)]);
          expect([where, got.typeParams ?? []]).toEqual([where, [...(m.typeParams ?? [])]]);
        });
      }
    });
});

test("TestWindow declares the generated subscript and no named lookup alias", () => {
  const members = bindingSignatures(TestWindow);
  expect(members.find((m) => m.signature === "[_]")).toMatchObject({
    display: "[name]",
    typed: "[name as String] as Widget",
    kind: "operator",
    wire: "system/testing.TestWindow.[]",
  });
  expect(members.some((m) => /^(lookup|control)\(/.test(m.signature))).toBe(false);
  const declaration = requireFixture(
    declarationFiles().get("docs/wren/declarations/system/testing.wren"),
    'declarations.test.ts:143: expected declarationFiles().get("docs/wren/declarations/system/testing.wren")',
  );
  expect(declaration).toContain("[name as String] as Widget");
  const digest = readFileSync(join(ROOT, "docs/wren/SIGNATURES.md"), "utf8");
  expect(digest).toContain("`system/testing.TestWindow.[]`");
  expect(digest).toContain("`[name as String] as Widget`");
});
