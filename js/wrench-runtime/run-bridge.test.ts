import { describe, expect, test } from "bun:test";
import {
  accessKeyOf,
  canActivateControl,
  coerceRuntimeValue,
  buttonName,
  buttonNames,
  errorReports,
  genericKeyDefault,
  holdKey,
  keyData,
  listOp,
  listStateOf,
  mouseData,
  windowKey,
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

describe("listOp (M1.10)", () => {
  const state = { items: ["apple", "pear"], selectedIndex: 1, sorted: true };
  const plain = { items: ["a", "c"], selectedIndex: 1, sorted: false };
  test("count, get, all, indexOf; a bad index or item is refused", () => {
    expect(listOp("L", state, "items.count", []).result).toBe(2);
    expect(listOp("L", state, "items.get", [0]).result).toBe("apple");
    expect(listOp("L", state, "items.all", []).result).toEqual(["apple", "pear"]);
    expect(listOp("L", state, "items.indexOf", ["pear"]).result).toBe(1);
    expect(listOp("L", state, "items.indexOf", ["fig"]).result).toBe(-1);
    expect(() => listOp("L", state, "items.get", [5])).toThrow(
      "L.items[]: 5 is not an index of the list (0 to 1).",
    );
    expect(() => listOp("L", state, "items.get", [0.5])).toThrow("not an index");
    expect(() => listOp("L", state, "items.add", ["a\nb"])).toThrow("an item is one line");
    expect(() => listOp("L", state, "items.add", [3])).toThrow("an item is text");
    expect(() => listOp("L", state, "nope", [])).toThrow("L has no nope.");
  });
  test("a sorted list keeps its order and the selection stays on its item", () => {
    const added = listOp("L", state, "items.add", ["banana"]).state;
    expect(added.items).toEqual(["apple", "banana", "pear"]);
    expect(added.selectedIndex).toBe(2);
    const removed = listOp("L", state, "items.removeAt", [0]);
    expect(removed.result).toBe("apple");
    expect(removed.state).toEqual({ items: ["pear"], selectedIndex: 0, sorted: true });
    expect(listOp("L", state, "items.removeAt", [1]).state.selectedIndex).toBeNull();
  });
  test("insert, set, replace, clear in an unsorted list", () => {
    const inserted = listOp("L", plain, "items.insert", [1, "b"]).state;
    expect(inserted.items).toEqual(["a", "b", "c"]);
    // The selection follows its item down.
    expect(inserted.selectedIndex).toBe(2);
    expect(listOp("L", plain, "items.insert", [2, "d"]).state.items).toEqual(["a", "c", "d"]);
    expect(() => listOp("L", plain, "items.insert", [3, "x"])).toThrow("(0 to 2)");
    expect(listOp("L", plain, "items.set", [0, "z"]).state.items).toEqual(["z", "c"]);
    const replaced = listOp("L", plain, "items.replace", [["x", "y", "z"]]).state;
    expect(replaced).toEqual({ items: ["x", "y", "z"], selectedIndex: null, sorted: false });
    expect(listOp("L", plain, "items.clear", []).state).toEqual({
      items: [],
      selectedIndex: null,
      sorted: false,
    });
  });
  test("selectedIndex and selected are null for none", () => {
    expect(listOp("L", plain, "selected", []).result).toBe("c");
    const none = listOp("L", plain, "selectedIndex=", [null]).state;
    expect([none.selectedIndex, listOp("L", none, "selected", []).result]).toEqual([null, null]);
    expect(listOp("L", plain, "selected=", ["a"]).state.selectedIndex).toBe(0);
    expect(() => listOp("L", plain, "selected=", ["q"])).toThrow('"q" is not in the list');
    expect(() => listOp("L", plain, "selectedIndex=", [2])).toThrow("not an index");
  });
  test("a control's live values read as a list state", () => {
    const values: Record<string, unknown> = { items: "b\na", sorted: true, selectedIndex: 7 };
    expect(listStateOf({ get: (key) => values[key] ?? null })).toEqual({
      items: ["a", "b"],
      selectedIndex: null,
      sorted: true,
    });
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

describe("events (M1.7)", () => {
  const key = (over: Partial<Parameters<typeof keyData>[0]> = {}) => ({
    kind: "down" as const,
    key: "a",
    code: "KeyA",
    repeat: false,
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
    composing: false,
    ...over,
  });
  test("a key stroke is KeyDown / KeyUp with the DOM key and the modifiers", () => {
    expect(keyData(key({ shift: true, alt: true }))).toEqual({
      type: "KeyDown",
      key: "a",
      repeat: false,
      ctrl: false,
      shift: true,
      alt: true,
      meta: false,
    });
    expect(keyData(key({ kind: "up", key: "Enter" }), 4)).toMatchObject({
      type: "KeyUp",
      key: "Enter",
      serial: 4,
    });
  });
  test("mouse buttons are named; a move names none and lists the held ones", () => {
    const pointer = {
      phase: "down" as const,
      button: 2,
      buttons: 2,
      x: 3,
      y: 4,
      shift: false,
      ctrl: true,
      alt: false,
      meta: false,
    };
    expect(mouseData(pointer, 9)).toEqual({
      type: "MouseDown",
      button: "right",
      buttons: ["right"],
      x: 3,
      y: 4,
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
      serial: 9,
    });
    expect(mouseData({ ...pointer, phase: "move", buttons: 5 })).toMatchObject({
      type: "MouseMove",
      button: null,
      buttons: ["left", "middle"],
    });
    expect([buttonName(0), buttonName(1), buttonName(2), buttonName(3)]).toEqual([
      "left",
      "middle",
      "right",
      null,
    ]);
    expect(buttonNames(7)).toEqual(["left", "right", "middle"]);
  });
  test("a held key: one with a default someone can re-apply, and a KeyDown to hear it", () => {
    // A TextBox typing a character, heard by the TextBox's own KeyDown.
    expect(holdKey(key(), "replay", true, false)).toBe(true);
    // Plain typing that only the form listens to is not held (typing pays nothing).
    expect(holdKey(key(), "replay", false, true)).toBe(false);
    // Ctrl+S: Wrench's own window-level key (a menu shortcut) — held for either.
    expect(holdKey(key({ key: "s", ctrl: true }), "none", false, true)).toBe(true);
    expect(holdKey(key({ key: "s", ctrl: true }), "none", false, false)).toBe(false);
    // Enter / Escape (Default / Cancel), F-keys, Alt+letter.
    expect(holdKey(key({ key: "Enter" }), "none", false, true)).toBe(true);
    expect(holdKey(key({ key: "F5" }), null, false, true)).toBe(true);
    expect(holdKey(key({ key: "s", code: "KeyS", alt: true }), null, false, true)).toBe(true);
    // Never: caret keys, a control's native-only key, composition, KeyUp.
    expect(holdKey(key({ key: "ArrowLeft" }), "none", true, true)).toBe(false);
    expect(holdKey(key({ key: "c", ctrl: true }), "native", true, true)).toBe(false);
    expect(holdKey(key({ composing: true }), "replay", true, true)).toBe(false);
    expect(holdKey(key({ kind: "up" }), "replay", true, true)).toBe(false);
    expect(windowKey(key())).toBe(false);
    expect(genericKeyDefault(key())).toBe("native");
    expect(genericKeyDefault(key({ key: "Enter" }))).toBe("none");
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
