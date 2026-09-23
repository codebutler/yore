import { describe, expect, test } from "bun:test";
import { coerceRuntimeValue, errorReports, listCall } from "./run-bridge.ts";

const prop = (kind: "string" | "number" | "boolean" | "color") => ({
  key: "p",
  kind,
  readOnly: false,
  description: "",
});

describe("coerceRuntimeValue", () => {
  test("numbers, booleans, strings and colours", () => {
    expect(coerceRuntimeValue("A", prop("number"), 3)).toBe(3);
    expect(coerceRuntimeValue("A", prop("number"), "4.5")).toBe(4.5);
    expect(() => coerceRuntimeValue("A", prop("number"), "x")).toThrow("A.p must be a number.");
    expect(() => coerceRuntimeValue("A", prop("number"), true)).toThrow();
    expect(coerceRuntimeValue("A", prop("boolean"), false)).toBe(false);
    expect(() => coerceRuntimeValue("A", prop("boolean"), 1)).toThrow("true or false");
    expect(coerceRuntimeValue("A", prop("string"), 42)).toBe("42");
    expect(coerceRuntimeValue("A", prop("string"), null)).toBe("");
    expect(coerceRuntimeValue("A", prop("color"), "#AABBCC")).toBe("#aabbcc");
    expect(coerceRuntimeValue("A", prop("color"), null)).toBeNull();
    expect(() => coerceRuntimeValue("A", prop("color"), "red")).toThrow("colour");
  });
});

describe("listCall", () => {
  const state = { list: "pear\napple", listIndex: 1, sorted: true };
  test("count, add, clear", () => {
    expect(listCall("L", state, "listCount", []).result).toBe(2);
    expect(listCall("L", state, "addItem", ["fig"]).state.list).toBe("pear\napple\nfig");
    expect(listCall("L", state, "clear", []).state).toEqual({
      list: "",
      listIndex: -1,
      sorted: true,
    });
    expect(() => listCall("L", state, "addItem", ["a\nb"])).toThrow();
    expect(() => listCall("L", state, "nope", [])).toThrow("L has no method nope.");
  });
  test("removeItem counts in display (sorted) order and keeps ListIndex on its item", () => {
    // Display order is apple, pear; ListIndex 1 = pear.
    const out = listCall("L", state, "removeItem", [0]);
    expect(out.state.list).toBe("pear");
    expect(out.state.listIndex).toBe(0);
    expect(listCall("L", state, "removeItem", [1]).state.listIndex).toBe(-1);
    expect(() => listCall("L", state, "removeItem", [5])).toThrow("no item 5");
  });
});

describe("errorReports", () => {
  test("a dispatch blames the handler frame, never its own (script) line", () => {
    const records = [
      { type: 1, module: "", line: -1, message: "boom" },
      { type: 2, module: "stdlib", line: 40, message: "set(_,_,_)" },
      { type: 2, module: "main", line: 7, message: "Button1_Click()" },
      { type: 2, module: "main", line: 1, message: "(script)" },
    ];
    expect(errorReports(records, true)).toEqual([{ kind: "runtime", message: "boom", line: 7 }]);
    // Only library frames + the dispatch line: no user line to blame.
    expect(errorReports([records[0]!, records[1]!, records[3]!], true)).toEqual([
      { kind: "runtime", message: "boom", line: null },
    ]);
    // The form's own top-level code is the user's (script).
    expect(errorReports([records[0]!, records[3]!], false)[0]!.line).toBe(1);
  });
  test("compile errors keep their lines", () => {
    expect(
      errorReports([{ type: 0, module: "main", line: 3, message: "Error at '}'" }], false),
    ).toEqual([{ kind: "compile", message: "Error at '}'", line: 3 }]);
  });
});
