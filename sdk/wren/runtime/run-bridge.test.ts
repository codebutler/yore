import { describe, expect, test } from "bun:test";
import {
  accessKeyOf,
  buttonName,
  buttonNames,
  canActivateControl,
  errorReports,
  safeEventWire,
  uncompiledLibrary,
  mouseData,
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
  test("a malformed generated event sample reports the binding error without throwing", async () => {
    const { bindHost } = await import("../bindings/dispatch.ts");
    const { GENERATED_BINDINGS } = await import("../generated/host.ts");
    const { wrapForm } = await import("../generated/gui/form/host.ts");
    const { wrapWidget } = await import("../generated/gui/toolkit/host.ts");
    const { Form } = await import("../../gui/form.ts");
    const { Button } = await import("../../gui/toolkit.ts");
    const bindings = bindHost(GENERATED_BINDINGS);
    const form = new Form();
    try {
      const output: { kind: "error"; text: string }[] = [];
      const fields = safeEventWire(
        () => bindings.eventWire(wrapForm.wrap(form), "Click", { e: {} }),
        "Form1.Click",
        (entry) => output.push(entry),
      );
      expect(fields).toBeNull();
      expect(output).toEqual([
        {
          kind: "error",
          text: 'Event sample error in Form1.Click: Form.Click: arg "e" expected value, got object',
        },
      ]);
      const controlFields = safeEventWire(
        () => bindings.eventWire(wrapWidget.wrap(new Button("Go")), "Click", { e: {} }),
        "button1.Click",
        (entry) => output.push(entry),
      );
      expect(controlFields).toBeNull();
      expect(output[1]).toMatchObject({
        kind: "error",
        text: expect.stringContaining("Event sample error in button1.Click: Button.Click:"),
      });
    } finally {
      bindings.dispose();
    }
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
