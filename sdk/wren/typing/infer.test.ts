import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Bindings, close, unify } from "./infer.ts";
import type { ClassDecl, TypeEnv } from "./members.ts";
import { ANY, cls, literal, nullable, type Type } from "./model.ts";
import { parseType } from "./parse.ts";

const P = (text: string, typeParams?: string[]): Type =>
  requireFixture(
    parseType(text, typeParams ? { typeParams: new Set(typeParams) } : {}),
    "infer.test.ts:8: expected parseType(text, typeParams ? { typeParams: new Set(typeParams) } : {})",
  );

const DECLS: ClassDecl[] = [
  { name: "Sequence", params: [{ name: "T" }] },
  { name: "List", params: [{ name: "T" }], superclass: P("Sequence(of T)", ["T"]) },
  { name: "Map", params: [{ name: "K" }, { name: "V" }] },
  { name: "Signal", params: [{ name: "T" }] },
  { name: "Widget" },
  { name: "Button", superclass: cls("Widget") },
  { name: "Names", superclass: P("List(of String)") },
];
const env: TypeEnv = { classDecl: (n) => DECLS.find((d) => d.name === n) ?? null };

function infer(params: string[], pairs: [string, Type][]): Record<string, Type> {
  const into = new Bindings(new Set(params));
  for (const [declared, actual] of pairs) unify(P(declared, params), actual, into, env);
  return Object.fromEntries(into.map);
}

describe("unify", () => {
  test("a parameter takes what it is given; a literal gives its class", () => {
    expect(infer(["T"], [["T", literal(0)]])).toEqual({ T: cls("Num") });
    expect(infer(["T"], [["T", P("Contact or Null")]])).toEqual({ T: P("Contact or Null") });
  });

  test("through class arguments, and through the ancestors", () => {
    expect(infer(["T"], [["List(of T)", P("List(of Button)")]])).toEqual({ T: cls("Button") });
    expect(infer(["T"], [["Sequence(of T)", P("List(of Button)")]])).toEqual({ T: cls("Button") });
    expect(infer(["T"], [["Sequence(of T)", cls("Names")]])).toEqual({ T: cls("String") });
    expect(infer(["K", "V"], [["Map(of K, V)", P("Map(of String, Num)")]])).toEqual({
      K: cls("String"),
      V: cls("Num"),
    });
  });

  test("a block's parameters and result", () => {
    expect(infer(["U"], [["Fn(Num) as U", P("Fn(Num) as String")]])).toEqual({ U: cls("String") });
  });

  test("the one alternative that fits", () => {
    expect(infer(["T"], [["T or Null", P("Contact or Null")]])).toEqual({ T: cls("Contact") });
    expect(infer(["T"], [["Signal(of T) or Fn", P("Signal(of Num)")]])).toEqual({ T: cls("Num") });
    // Two alternatives could take a Signal: nothing is certain.
    expect(infer(["T"], [["Signal(of T) or Signal(of List(of T))", P("Signal(of Num)")]])).toEqual(
      {},
    );
  });

  test("only what is certain binds", () => {
    // Any says nothing; two different answers say nothing either.
    expect(infer(["T"], [["T", ANY]])).toEqual({});
    expect(
      infer(
        ["T"],
        [
          ["T", cls("Num")],
          ["T", cls("String")],
          ["T", cls("Num")],
        ],
      ),
    ).toEqual({});
    // A parameter that is not the call's is left to its owner.
    expect(infer([], [["T", cls("Num")]])).toEqual({});
    // A bare List says nothing about its items.
    expect(infer(["T"], [["List(of T)", cls("List")]])).toEqual({});
  });
});

describe("close", () => {
  test("what is left open becomes its bound, or Any", () => {
    const params = [{ name: "U" }, { name: "W", bound: cls("Widget") }];
    expect(close(P("Sequence(of U)", ["U"]), params)).toEqual(P("Sequence"));
    expect(close(P("W or Null", ["W"]), params)).toEqual(nullable(cls("Widget")));
    expect(close(P("Sequence(of U)", ["U"]), params, new Map([["U", cls("Num")]]))).toEqual(
      P("Sequence(of Num)"),
    );
  });
});
