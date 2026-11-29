import type { MethodDesc, PropDesc } from "../bindings/define.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { t, type WrenType } from "../bindings/types.ts";
import { GENERATED_MODULES } from "../generated/index.ts";
import { assignable } from "./assign.ts";
import { classDeclOf, fromWrenType } from "./binding.ts";
import { PressSample } from "../generated/gui/toolkit/PressSample.ts";
import { ancestors, instantiate, substitute, type ClassDecl, type TypeEnv } from "./members.ts";
import {
  ANY,
  NULL,
  cls,
  fn,
  literal,
  mayBeNull,
  nonNull,
  nullable,
  param,
  record,
  sameType,
  union,
  type Type,
} from "./model.ts";
import { parseType } from "./parse.ts";
import { printType } from "./print.ts";

const P = (text: string, typeParams?: string[]): Type => {
  const type = parseType(text, typeParams ? { typeParams: new Set(typeParams) } : {});
  if (!type) throw new Error(`did not parse: ${text}`);
  return type;
};

// A small world: the core classes, a widget tree, and the design doc's
// generic examples (§ 3.4).
const DECLS: ClassDecl[] = [
  { name: "Object" },
  { name: "Null" },
  { name: "Bool" },
  { name: "Num" },
  { name: "String" },
  { name: "Fn" },
  { name: "Sequence", params: [{ name: "T" }] },
  { name: "List", params: [{ name: "T" }], superclass: P("Sequence(of T)", ["T"]) },
  { name: "Map", params: [{ name: "K" }, { name: "V" }] },
  { name: "Widget" },
  { name: "Button", superclass: cls("Widget") },
  { name: "Text", superclass: cls("Widget") },
  { name: "PressSample", params: [{ name: "T", bound: cls("Widget") }] },
  { name: "SortedList", params: [{ name: "T" }], superclass: P("List(of T)", ["T"]) },
  { name: "Names", superclass: P("List(of String)") },
  { name: "Store", params: [{ name: "K" }] },
  {
    name: "Registry",
    params: [{ name: "K" }, { name: "V", bound: cls("Widget") }],
    superclass: P("Store(of K)", ["K"]),
  },
  { name: "Loop", superclass: cls("Loop") },
];
const env: TypeEnv = { classDecl: (name) => DECLS.find((d) => d.name === name) ?? null };
const ok = (from: string, to: string) => assignable(P(from), P(to), env);

describe("model", () => {
  test("union flattens, dedupes, collapses and absorbs Any", () => {
    expect(union(cls("A"))).toEqual(cls("A"));
    expect(union(cls("A"), union(cls("B"), cls("A")))).toEqual({
      kind: "union",
      of: [cls("A"), cls("B")],
    });
    expect(union(cls("A"), ANY)).toEqual(ANY);
    expect(() => union()).toThrow();
  });

  test("nullability", () => {
    const t = nullable(cls("Contact"));
    expect(mayBeNull(t)).toBe(true);
    expect(nonNull(t)).toEqual(cls("Contact"));
    expect(nonNull(NULL)).toBeNull();
    expect(mayBeNull(cls("Contact"))).toBe(false);
    expect(mayBeNull(ANY)).toBe(true);
  });

  test("sameType is structural, named records by name", () => {
    expect(sameType(P("List(of String)"), P("List(of String)"))).toBe(true);
    expect(sameType(P("List(of String)"), P("List(of Num)"))).toBe(false);
    expect(sameType(P("A or B"), P("B or A"))).toBe(true);
    expect(sameType(record({}, "Contact"), record({ a: { type: ANY } }, "Contact"))).toBe(true);
    expect(sameType(P("Fn(A) as B"), P("Fn(A)"))).toBe(false);
  });
});

describe("parse and print", () => {
  const ROUND_TRIP = [
    "String",
    "List(of Item)",
    "Map(of String, List(of Num))",
    "Contact or Null",
    '"left" or "center" or "right"',
    "1 or 2 or -3",
    "Fn",
    "Fn()",
    "Fn(Item, Num)",
    "Fn(Item) as Bool",
    "(Fn(Item) as Bool) or Null",
    "Fn(Fn(A) as B) as Stack(of B)",
    "PressSample(of Button)",
    "Any",
  ];
  for (const text of ROUND_TRIP) {
    test(`round-trips ${text}`, () => {
      const type = P(text);
      expect(printType(type)).toBe(text);
      expect(sameType(P(printType(type)), type)).toBe(true);
    });
  }

  test("reads the shapes", () => {
    expect(P("List(of Item)")).toEqual(cls("List", [cls("Item")]));
    expect(P('"a" or 2')).toEqual(union(literal("a"), literal(2)));
    expect(P("Fn(A) as B")).toEqual(fn([cls("A")], cls("B")));
    expect(P("Any")).toEqual(ANY);
    expect(P("(A or B) or C")).toEqual(union(cls("A"), cls("B"), cls("C")));
  });

  test("a type parameter in scope is a param, elsewhere a class", () => {
    expect(P("List(of T)", ["T"])).toEqual(cls("List", [param("T")]));
    expect(P("List(of T)")).toEqual(cls("List", [cls("T")]));
  });

  test("a program's record name resolves through `named`", () => {
    const contact = record({ name: { type: cls("String") } }, "Contact");
    const type = parseType("List(of Contact)", {
      named: (n) => (n === "Contact" ? contact : null),
    });
    expect(type).toEqual(cls("List", [contact]));
    expect(printType(requireFixture(type, "typing.test.ts:134: expected type"))).toBe(
      "List(of Contact)",
    );
  });

  test("an unnamed record prints its keys", () => {
    const r = record({ title: { type: cls("String") }, ok: { type: cls("Bool"), optional: true } });
    expect(printType(r)).toBe("{ title as String, ok? as Bool }");
  });

  const MALFORMED = [
    "",
    "List(",
    "List(of",
    "List(of )",
    "List(Item)",
    "A or",
    "or A",
    "Fn(A) as",
    "Fn(A,)",
    "Any(of T)",
    "A B",
    '"x%(y)"',
    "as",
  ];
  for (const text of MALFORMED) {
    test(`refuses ${JSON.stringify(text)}`, () => {
      expect(parseType(text)).toBeNull();
    });
  }
});

describe("generics", () => {
  test("substitute replaces params everywhere", () => {
    const b = new Map<string, Type>([["T", cls("Edit")]]);
    expect(substitute(P("Fn(T) as List(of T) or Null", ["T"]), b)).toEqual(
      P("Fn(Edit) as List(of Edit) or Null"),
    );
    expect(substitute(record({ items: { type: P("List(of T)", ["T"]) } }), b)).toEqual(
      record({ items: { type: P("List(of Edit)") } }),
    );
  });

  test("an omitted argument is its bound, else Any", () => {
    expect(instantiate(cls("PressSample"), env)).toEqual(P("PressSample(of Widget)"));
    expect(instantiate(cls("List"), env)).toEqual(cls("List", [ANY]));
    expect(instantiate(cls("Registry", [cls("String")]), env)).toEqual(
      P("Registry(of String, Widget)"),
    );
    expect(instantiate(cls("Unknown"), env)).toEqual(cls("Unknown"));
    // A given argument is the caller's, even when it names a parameter the
    // class's own shares a name with (T8: `each(of T)` takes a
    // `Signal(of List(of T))`, and Signal's parameter is also T).
    expect(instantiate(P("List(of List(of T))", ["T"]), env)).toEqual(
      P("List(of List(of T))", ["T"]),
    );
  });

  test("ancestors pass arguments on", () => {
    expect(ancestors(P("SortedList(of Edit)"), env).map(printType)).toEqual([
      "SortedList(of Edit)",
      "List(of Edit)",
      "Sequence(of Edit)",
    ]);
    expect(ancestors(cls("Names"), env).map(printType)).toEqual([
      "Names",
      "List(of String)",
      "Sequence(of String)",
    ]);
    expect(ancestors(P("Registry(of Num, Button)"), env).map(printType)).toEqual([
      "Registry(of Num, Button)",
      "Store(of Num)",
    ]);
  });

  test("a cyclic superclass stops", () => {
    expect(ancestors(cls("Loop"), env).map(printType)).toEqual(["Loop"]);
  });
});

describe("assignable", () => {
  const YES: [string, string][] = [
    ["Button", "Widget"],
    ["Button", "Object"],
    ["Null", "Object"],
    ["Button", "Button or Null"],
    ["Null", "Button or Null"],
    ["Button or Text", "Widget"],
    ["Any", "Button"],
    ["Button", "Any"],
    ["Num", "Printable"],
    ["Button", "Mystery"], // a class the env does not know is lenient
    ["Mystery", "Button"],
    ['"left"', '"left" or "right"'],
    ['"left"', "String"],
    ["3", "Num"],
    ["3", "Int"],
    ["Num", "Int"],
    ["Int", "Num"],
    ["FilePath", "String"],
    ["String", "FilePath"],
    ["Bytes", "String"],
    ["List(of Button)", "List(of Widget)"], // lenient covariance (§ 3.4)
    ["List", "List(of Widget)"],
    ["List(of Button)", "List"],
    ["SortedList(of Button)", "Sequence(of Widget)"],
    ["Names", "List(of String)"],
    ["PressSample(of Button)", "PressSample"],
    ["Fn(Widget)", "Fn(Button)"], // a block that takes more accepts less
    ["Fn()", "Fn(Button)"], // a block may ignore its arguments
    ["Fn(Button) as Button", "Fn(Button) as Widget"],
    ["Fn(Button)", "Fn"],
    ["Fn", "Fn(Button)"],
  ];
  for (const [from, to] of YES) {
    test(`${from} → ${to}`, () => {
      expect(ok(from, to)).toBe(true);
    });
  }

  const NO: [string, string][] = [
    ["Widget", "Button"],
    ["Text", "Button"],
    ["Null", "Button"],
    ["Button or Null", "Button"],
    ["String", "Num"],
    ['"up"', '"left" or "right"'],
    ["String", '"left" or "right"'],
    ['"x"', "Num"],
    ["1.5", "Int"],
    ["1.5", "Int or Null"],
    ["1 or 1.5", "Int"],
    ["List(of String)", "List(of Num)"],
    ["Names", "List(of Num)"],
    ["Fn(Button)", "Fn(Widget)"],
    ["Fn(A, B)", "Fn(A)"],
    ["Fn(Button) as String", "Fn(Button) as Num"],
    ["Fn(Button)", "Button"],
    ["Button", "Fn(Button)"],
  ];
  for (const [from, to] of NO) {
    test(`${from} ↛ ${to}`, () => {
      expect(ok(from, to)).toBe(false);
    });
  }

  test("class objects are not instances", () => {
    const buttonClass: Type = { kind: "class", name: "Button", static: true };
    const widgetClass: Type = { kind: "class", name: "Widget", static: true };
    expect(assignable(buttonClass, cls("Button"), env)).toBe(false);
    expect(assignable(buttonClass, widgetClass, env)).toBe(true);
    expect(assignable(widgetClass, buttonClass, env)).toBe(false);
  });

  test("records are structural on their keys, and a Map fits one", () => {
    const contact = record({
      name: { type: cls("String") },
      phone: { type: nullable(cls("String")), optional: true },
    });
    const full = record({
      name: { type: cls("String") },
      phone: { type: cls("String") },
      email: { type: cls("String") },
    });
    expect(assignable(full, contact, env)).toBe(true);
    expect(assignable(record({ name: { type: cls("String") } }), contact, env)).toBe(true);
    expect(assignable(record({ phone: { type: cls("String") } }), contact, env)).toBe(false);
    expect(assignable(record({ name: { type: cls("Num") } }), contact, env)).toBe(false);
    expect(assignable(cls("Map"), contact, env)).toBe(true);
    expect(assignable(contact, cls("Map"), env)).toBe(true);
    expect(assignable(contact, cls("Object"), env)).toBe(true);
    expect(assignable(contact, cls("String"), env)).toBe(false);
  });

  test("a type parameter is lenient", () => {
    expect(assignable(param("T"), cls("Button"), env)).toBe(true);
    expect(assignable(cls("Button"), param("T"), env)).toBe(true);
  });
});

describe("fromWrenType (§ 4.1)", () => {
  const CASES: [WrenType, string][] = [
    [t.string, "String"],
    [t.num, "Num"],
    [t.bool, "Bool"],
    [t.int, "Int"],
    [t.path, "FilePath"],
    [t.text, "Printable"],
    [t.bytes, "Bytes"],
    [t.any, "Any"],
    [t.void, "Null"],
    [t.enum(["left", "center", "right"]), '"left" or "center" or "right"'],
    [t.list(t.string), "List(of String)"],
    [t.map(t.num), "Map(of String, Num)"],
    [t.record(), "Map"],
    [t.optional(t.string), "String or Null"],
    [t.oneOf(t.string, t.list(t.string)), "String or List(of String)"],
    [t.fn({ e: t.string, n: t.int }), "Fn(String, Int)"],
    [t.optional(t.enum(["a", "b"])), '"a" or "b" or Null'],
  ];
  for (const [w, printed] of CASES) {
    test(printed, () => {
      expect(printType(fromWrenType(w))).toBe(printed);
    });
  }

  test("a record keeps its fields and their optionality", () => {
    const type = fromWrenType(t.record({ title: t.optional(t.string), count: t.int }));
    expect(type).toEqual(
      record({
        title: { type: nullable(cls("String")), optional: true },
        count: { type: cls("Int") },
      }),
    );
  });

  test("a descriptor it cannot place throws", () => {
    expect(() => fromWrenType({ type: "handle" })).toThrow(/no class/);
    expect(() => fromWrenType({ type: "enum", options: [] })).toThrow(/no options/);
    expect(() => fromWrenType({ type: "oneOf", anyOf: [] })).toThrow(/no alternatives/);
  });

  test("literals and a type parameter ride on the wire type", () => {
    expect(printType(fromWrenType(t.literals(t.int, [1, 2, 3])))).toBe("1 or 2 or 3");
    expect(
      printType(fromWrenType(t.optional(t.oneOf(t.literals(t.string, ["auto"]), t.num)))),
    ).toBe('"auto" or Num or Null');
    expect(fromWrenType(t.typeParam("T", t.optional(t.string)))).toEqual(nullable(param("T")));
  });

  test("a sample is generic in its source (design § 3.4)", () => {
    const decl = classDeclOf(PressSample);
    expect(decl.params).toEqual([{ name: "T", bound: cls("Widget") }]);
    expect(fromWrenType(PressSample.fields.source)).toEqual(nullable(param("T")));
  });

  test("every generated descriptor maps, and what it prints parses back", () => {
    let seen = 0;
    // Every record crossing is named (T9b): it prints by its name, which
    // reads back as that record (its fields are its declaration's).
    const byName = (t: Type): Type => {
      switch (t.kind) {
        case "record":
          return t.name ? { kind: "record", name: t.name, fields: {} } : t;
        case "union":
          return { kind: "union", of: t.of.map(byName) };
        case "class":
          return t.args ? { ...t, args: t.args.map(byName) } : t;
        case "fn":
          return {
            ...t,
            params: t.params.map(byName),
            ...(t.returns ? { returns: byName(t.returns) } : {}),
          };
        default:
          return t;
      }
    };
    const check = (w: WrenType, typeParams?: string[]) => {
      const type = fromWrenType(w);
      seen++;
      const text = printType(type);
      expect(text).not.toContain("{");
      const records = new Set(JSON.stringify(type).match(/"kind":"record","name":"\w+"/g));
      const read = parseType(text, {
        ...(typeParams ? { typeParams: new Set(typeParams) } : {}),
        named: (name) =>
          records.has(`"kind":"record","name":"${name}"`)
            ? { kind: "record", name, fields: {} }
            : null,
      });
      expect([text, read && sameType(read, byName(type))]).toEqual([text, true]);
    };
    for (const mod of GENERATED_MODULES) {
      for (const desc of mod.descriptors) {
        const groups: Readonly<Record<string, MethodDesc | PropDesc>>[] = [
          "methods" in desc ? desc.methods : {},
          "props" in desc ? desc.props : {},
          "statics" in desc ? desc.statics : {},
        ];
        for (const group of groups) {
          for (const member of Object.values(group)) {
            // A generic method's own parameters are in scope (`each(of T)`).
            if (member.kind === "method") {
              const own = member.typeParams?.map((p) => p.name);
              check(member.returns, own);
              for (const p of Object.values(member.params)) check(p, own);
            } else check(member.type);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(500);
  });
});

test("widenLiterals: an enum's values are Strings, inside a List too", async () => {
  const { widenLiterals, label } = await import("./ops.ts");
  const { cls, literal } = await import("./model.ts");
  const bold = { kind: "union", of: [literal("bold"), literal("italic")] } as const;
  expect(label(widenLiterals(cls("List", [bold])))).toBe("List(of String)");
  expect(label(widenLiterals(literal(3)))).toBe("Num");
  expect(label(widenLiterals(cls("Button")))).toBe("Button");
});
