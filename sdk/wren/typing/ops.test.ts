import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { ClassDecl, TypeEnv } from "./members.ts";
import { cls, literal, nullable, param, record, union, type Type } from "./model.ts";
import { parseType } from "./parse.ts";
import { asSeenFrom, iterated, label, receiver, receiverClasses, subscriptElement } from "./ops.ts";

const P = (text: string, typeParams?: string[]): Type =>
  requireFixture(
    parseType(text, typeParams ? { typeParams: new Set(typeParams) } : {}),
    "ops.test.ts:8: expected parseType(text, typeParams ? { typeParams: new Set(typeParams) } : {})",
  );

const DECLS: ClassDecl[] = [
  { name: "Sequence", params: [{ name: "T" }] },
  { name: "List", params: [{ name: "T" }], superclass: P("Sequence(of T)", ["T"]) },
  { name: "Map", params: [{ name: "K" }, { name: "V" }] },
  { name: "Range" },
  { name: "Widget" },
  { name: "Button", superclass: cls("Widget") },
  { name: "PressSample", params: [{ name: "T", bound: cls("Widget") }] },
  { name: "SortedList", params: [{ name: "T" }], superclass: P("List(of T)", ["T"]) },
];
const env: TypeEnv = { classDecl: (n) => DECLS.find((d) => d.name === n) ?? null };

describe("receiver", () => {
  test("Null is dropped before a member is looked up (§ 3.6)", () => {
    expect(receiver(P("Contact or Null"))).toEqual(cls("Contact"));
    expect(receiver(nullable(P("List(of Button)")))).toEqual(P("List(of Button)"));
    expect(receiver(cls("Null"))).toBeNull();
  });

  test("a refinement is its class; Printable, Any and a parameter answer nothing", () => {
    expect(receiver(cls("Int"))).toEqual(cls("Num"));
    expect(receiver(cls("FilePath"))).toEqual(cls("String"));
    // Path is a class (gui/drawing's), not a refinement.
    expect(receiver(cls("Path"))).toEqual(cls("Path"));
    expect(receiver(cls("Printable"))).toBeNull();
    expect(receiver(P("Any"))).toBeNull();
    expect(receiver(param("T"))).toBeNull();
  });

  test("literals, records and blocks answer as their classes", () => {
    expect(receiver(union(literal("a"), literal("b")))).toEqual(cls("String"));
    expect(receiver(record({}))).toEqual(cls("Map"));
    expect(receiver(P("Fn(Num)"))).toEqual(cls("Fn"));
  });

  test("a union answers with every alternative's class", () => {
    expect(receiverClasses(P("Button or Text or Null"))).toEqual([
      { name: "Button", static: false },
      { name: "Text", static: false },
    ]);
    expect(receiverClasses(P("Button or Any"))).toBeNull();
  });
});

describe("subscripts and loops", () => {
  test("an element through the ancestors", () => {
    expect(subscriptElement(P("List(of Button)"), env)).toEqual(cls("Button"));
    expect(subscriptElement(P("SortedList(of Button)"), env)).toEqual(cls("Button"));
    expect(subscriptElement(P("Map(of String, Button)"), env)).toEqual(cls("Button"));
    expect(subscriptElement(cls("List"), env)).toBeUndefined();
    expect(subscriptElement(P("List(of Button) or Null"), env)).toEqual(cls("Button"));
  });

  test("iterating a Map gives MapEntries", () => {
    expect(iterated(P("Map(of String, Button)"), env)).toEqual(cls("MapEntry"));
    expect(iterated(P("List(of Button)"), env)).toEqual(cls("Button"));
  });
});

describe("a member seen from a receiver", () => {
  test("a sample's source is its argument; a bare sample's is the bound", () => {
    expect(asSeenFrom(param("T"), P("PressSample(of Button)"), "PressSample", env)).toEqual(
      cls("Button"),
    );
    expect(asSeenFrom(param("T"), cls("PressSample"), "PressSample", env)).toEqual(cls("Widget"));
  });

  test("through an ancestor: a SortedList's inherited List member", () => {
    expect(asSeenFrom(P("T or Null", ["T"]), P("SortedList(of Button)"), "List", env)).toEqual(
      nullable(cls("Button")),
    );
  });
});

test("labels are the notation (T7), less what says nothing", () => {
  expect(label(P("List(of Contact)"))).toBe("List(of Contact)");
  expect(label(P("Map(of String, Contact)"))).toBe("Map(of String, Contact)");
  expect(label(P("Button or Text"))).toBe("Button or Text");
  expect(label(P("MapEntry(of Any, Any)"))).toBe("MapEntry");
  expect(label(cls("Num"))).toBe("Num");
});
