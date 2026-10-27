import { describe, expect, test } from "bun:test";
import {
  accessKeyOf,
  canActivateControl,
  buttonName,
  buttonNames,
  errorReports,
  genericKeyDefault,
  uncompiledLibrary,
  holdKey,
  holdForCommandKey,
  mouseData,
  windowKey,
  type KeySample,
} from "./run-bridge.ts";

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
  test("a library's frames and compile errors name the library", () => {
    const LIB = "/Home/Lib/contacts.wrench";
    const records = [
      { type: 1, module: "", line: -1, message: "boom" },
      { type: 2, module: "stdlib", line: 40, message: "set(_,_,_)" },
      { type: 2, module: LIB, line: 12, message: "add(_,_)" },
      { type: 2, module: "main", line: 7, message: "addButton_Click()" },
    ];
    // The innermost written frame is the library's.
    expect(errorReports(records, true)).toEqual([
      { kind: "runtime", message: "boom", line: 12, module: LIB },
    ]);
    expect(
      errorReports([{ type: 0, module: LIB, line: 3, message: "Error at '}'" }], false),
    ).toEqual([{ kind: "compile", message: "Error at '}'", line: 3, module: LIB }]);
    // The import's own failure is only the consequence.
    expect(
      errorReports(
        [
          { type: 0, module: LIB, line: 27, message: "Error at 'x'" },
          { type: 1, module: "", line: -1, message: `Could not compile module '${LIB}'.` },
          { type: 2, module: "main", line: 2, message: "(script)" },
        ],
        false,
      ),
    ).toEqual([{ kind: "compile", message: "Error at 'x'", line: 27, module: LIB }]);
    expect(uncompiledLibrary(`Could not compile module '${LIB}'.`)).toBe(LIB);
    expect(uncompiledLibrary("Could not compile module 'std/json'.")).toBeNull();
    // Another module's compile error (the stdlib) is not the user's.
    expect(errorReports([{ type: 0, module: "std/json", line: 3, message: "x" }], false)).toEqual(
      [],
    );
  });
});

describe("events (M1.7)", () => {
  const key = (over: Partial<KeySample> = {}): KeySample => ({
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
  test("a live navigation or Alt command waits for KeyDown's first refusal", () => {
    const up = key({ key: "ArrowUp", code: "ArrowUp" });
    const altUp = key({ key: "ArrowUp", code: "ArrowUp", alt: true });
    // These keys used to run a command synchronously before the form's async
    // KeyDown could call preventDefault(). Holding gives that handler a serial.
    expect(holdKey(up, "native", false, true)).toBe(false);
    expect(holdForCommandKey(up, "native", false, true, true)).toBe(true);
    expect(holdForCommandKey(altUp, "none", false, true, true)).toBe(true);
    expect(holdForCommandKey(up, "native", false, true, false)).toBe(false);
    expect(holdForCommandKey(up, "native", false, false, true)).toBe(false);
    expect(holdForCommandKey(key({ kind: "up" }), "native", false, true, true)).toBe(false);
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
