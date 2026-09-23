import { describe, expect, test } from "bun:test";
import {
  accessKeyOf,
  canActivateControl,
  coerceRuntimeValue,
  errorReports,
  keyArgs,
  keyPressChar,
  listCall,
  modifierBits,
  mouseButton,
  msgBoxIcon,
  msgBoxPlan,
  msgBoxResult,
} from "./run-bridge.ts";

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

describe("F5 list methods", () => {
  test("addItem at an index, item(index)", () => {
    const state = { list: "a\nc", listIndex: 1, sorted: false };
    const added = listCall("L", state, "addItem", ["b", 1]);
    expect(added.state.list).toBe("a\nb\nc");
    // The selection follows its item down.
    expect(added.state.listIndex).toBe(2);
    expect(listCall("L", added.state, "item", [1]).result).toBe("b");
    expect(() => listCall("L", state, "addItem", ["x", 9])).toThrow("no place 9");
    expect(() => listCall("L", state, "item", [5])).toThrow("no item 5");
    // Sorted lists index in display order.
    expect(listCall("L", { list: "b\na", listIndex: -1, sorted: true }, "item", [0]).result).toBe(
      "a",
    );
  });
});

describe("event arguments", () => {
  const key = (over: Partial<Parameters<typeof keyArgs>[0]> = {}) => ({
    key: "a",
    keyCode: 65,
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
    composing: false,
    ...over,
  });
  test("KeyDown's keyCode and shift bits; KeyPress's character", () => {
    expect(keyArgs(key({ shift: true, alt: true }))).toEqual([65, 5]);
    expect(modifierBits({ shift: false, ctrl: true, alt: false })).toBe(2);
    expect(keyPressChar(key())).toBe("a");
    expect(keyPressChar(key({ key: "Enter", keyCode: 13 }))).toBe("\n");
    expect(keyPressChar(key({ key: "ArrowLeft" }))).toBeNull();
    expect(keyPressChar(key({ ctrl: true }))).toBeNull();
    expect(keyPressChar(key({ composing: true }))).toBeNull();
  });
  test("mouse buttons use VB6's bits", () => {
    expect(mouseButton("down", 0, 1)).toBe(1);
    expect(mouseButton("up", 2, 0)).toBe(2);
    expect(mouseButton("down", 1, 4)).toBe(4);
    expect(mouseButton("move", 0, 3)).toBe(3);
  });
  test("keyboard activation needs the control and its containers", () => {
    const on = { visible: true, enabled: true, reachable: true };
    expect(canActivateControl(on)).toBe(true);
    expect(canActivateControl({ ...on, visible: false })).toBe(false);
    expect(canActivateControl({ ...on, enabled: false })).toBe(false);
    expect(canActivateControl({ ...on, reachable: false })).toBe(false);
    expect(canActivateControl({ ...on, enabled: null })).toBe(true);
  });
  test("access keys read the physical key", () => {
    const s = { kind: "down" as const, code: "KeyS", alt: true, ctrl: false, meta: false };
    expect(accessKeyOf(s)).toBe("s");
    expect(accessKeyOf({ ...s, code: "Digit3" })).toBe("3");
    expect(accessKeyOf({ ...s, alt: false })).toBeNull();
    expect(accessKeyOf({ ...s, ctrl: true })).toBeNull();
    expect(accessKeyOf({ ...s, kind: "up" })).toBeNull();
    expect(accessKeyOf({ ...s, code: "Enter" })).toBeNull();
  });
});

describe("MsgBox plans", () => {
  test("button sets map onto OK / Cancel / extra buttons and back", () => {
    const yesNo = msgBoxPlan("yesNo");
    expect([yesNo.okLabel, yesNo.cancelLabel]).toEqual(["Yes", "No"]);
    expect(msgBoxResult(yesNo, true)).toBe("yes");
    expect(msgBoxResult(yesNo, false)).toBe("no");
    const ync = msgBoxPlan("yesNoCancel");
    expect(msgBoxResult(ync, "no")).toBe("no");
    expect(msgBoxResult(ync, false)).toBe("cancel");
    expect(msgBoxResult(msgBoxPlan(null), false)).toBe("ok");
    expect(msgBoxResult(msgBoxPlan("abortRetryIgnore"), false)).toBe("abort");
    expect(() => msgBoxPlan("maybe")).toThrow("not a button set");
  });
  test("icons are SVG glyph names", () => {
    expect(msgBoxIcon("")).toBeNull();
    expect(msgBoxIcon("question")).toBe("wrench-question");
    expect(() => msgBoxIcon("smile")).toThrow("not an icon");
  });
});
