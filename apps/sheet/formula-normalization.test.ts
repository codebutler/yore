import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { parse, recalc, shiftFormulaRefs } from "./formula.ts";
import { emptyBody, type SheetCell } from "./sheet-model.ts";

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

test("a range of any size takes no longer than what is in the sheet, and ends at #REF", () => {
  const most = "9".repeat(400);
  const results = {
    // Inside the largest sheet: only what is there counts.
    "=SUM(A1:ZZZ99999)": 7,
    "=COUNT(ZZZ99999:A1)": 2,
    "=AVERAGE(A1:A99999)": 3.5,
    "=MIN(A1:A99999)": 3,
    "=CONCAT(A1:A5)": "34",
    "=A1:A5": 3,
    // Outside of it, as a reference too.
    "=SUM(A1:A100000)": "#REF",
    [`=SUM(A1:A${most})`]: "#REF",
    [`=SUM(A1:${"Z".repeat(400)}1)`]: "#REF",
    "=AAAA1": "#REF",
    [`=A${most}+1`]: "#REF",
  };
  for (const [f, value] of Object.entries(results)) {
    // The formula is not in the range: its own column is beyond ZZZ.
    const cells: Record<string, SheetCell> = { A1: { v: 3 }, A3: { v: 4 }, AAAA1: { f, v: 0 } };
    recalc({ ...emptyBody(), cells });
    expect([f, cells.AAAA1?.v]).toEqual([f, value]);
  }
});

test("a formula in a huge range waits for it, and what is outside is left as it is written", () => {
  const cells: Record<string, SheetCell> = {
    A1: { f: "=SUM(B1:B99999)" },
    B1: { f: "=B2+1" },
    B2: { v: 1 },
  };
  recalc({ ...emptyBody(), cells });
  expect(cells.A1?.v).toBe(3);
  const far = `=SUM(${"Z".repeat(400)}1:A${"9".repeat(400)})`;
  for (const axis of ["row", "col"] as const)
    expect(shiftFormulaRefs(far, { axis, kind: "insert", at: 1, count: 1 })).toBe(far);
});
