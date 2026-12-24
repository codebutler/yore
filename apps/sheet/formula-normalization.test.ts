import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { parse, recalc, shiftFormulaRefs } from "./formula.ts";
import { emptyBody } from "./sheet-model.ts";

function outcome(run: () => unknown): { value?: unknown; error?: string } {
  try {
    return { value: run() };
  } catch (error) {
    assert(error instanceof Error);
    return { error: error.message };
  }
}

test("Sheet retains foreign numeric and null formula source normalization", () => {
  for (const value of [42, 3.5, null, undefined, false]) {
    expect(outcome(() => Reflect.apply(parse, undefined, [value]))).toEqual(
      outcome(() => parse(String(value))),
    );
    const shift = { axis: "row", kind: "insert", at: 1, count: 1 } as const;
    const shifted: unknown = Reflect.apply(shiftFormulaRefs, undefined, [value, shift]);
    expect(shifted).toBe(shiftFormulaRefs(String(value), shift));
  }
});

test("Sheet keeps object coercion count and the existing leading-equals object rejection", () => {
  let calls = 0;
  const source = {
    toString() {
      calls++;
      return "12";
    },
  };
  const parsed: unknown = Reflect.apply(parse, undefined, [source]);
  expect(parsed).toEqual(parse("12"));
  expect(calls).toBe(2);
  expect(() => {
    Reflect.apply(parse, undefined, [{ toString: () => "=1" }]);
  }).toThrow(TypeError);
});

test("a formula that reads its own cell is circular, whatever was there", () => {
  const cells = {
    A1: { f: "=A1+1", v: 7 },
    A2: { f: "=SUM(A1:A3)", v: 7 },
    B1: { f: "=B2", v: 0 },
    B2: { v: 5 },
  };
  recalc({ ...emptyBody(), cells });
  expect([cells.A1.v, cells.A2.v, cells.B1.v] as unknown[]).toEqual(["#CIRCULAR", "#CIRCULAR", 5]);
});
