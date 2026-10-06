import { describe, expect, test } from "bun:test";
import { parseShortcut, strokeShortcut } from "./menu-shortcut.ts";

describe("shortcuts", () => {
  test("normalized", () => {
    expect(parseShortcut("ctrl+s")).toBe("Ctrl+S");
    expect(parseShortcut("Shift + Ctrl + z")).toBe("Ctrl+Shift+Z");
    expect(parseShortcut("Cmd+O")).toBe("Ctrl+O");
    expect(parseShortcut("f5")).toBe("F5");
    expect(parseShortcut("Alt+Del")).toBe("Alt+Delete");
    expect(parseShortcut("Ctrl+1")).toBe("Ctrl+1");
  });

  test("refused, with a reason", () => {
    expect(() => parseShortcut("Q")).toThrow(/Ctrl or Alt/);
    expect(() => parseShortcut("Shift+Q")).toThrow(/Ctrl or Alt/);
    expect(() => parseShortcut("Ctrl")).toThrow(/no key/);
    expect(() => parseShortcut("Ctrl+A+B")).toThrow(/two keys/);
    expect(() => parseShortcut("Ctrl+Banana")).toThrow(/not a key/);
    expect(() => parseShortcut("F25")).toThrow(/not a key/);
  });

  test("a stroke as a shortcut", () => {
    const stroke = { key: "s", code: "KeyS", ctrl: true, meta: false, alt: false, shift: false };
    expect(strokeShortcut(stroke)).toBe("Ctrl+S");
    expect(strokeShortcut({ ...stroke, ctrl: false, meta: true })).toBe("Ctrl+S");
    // Alt+Shift characters still come from the physical key.
    expect(strokeShortcut({ ...stroke, key: "Í", alt: true, shift: true })).toBe(
      "Ctrl+Alt+Shift+S",
    );
    expect(strokeShortcut({ ...stroke, key: "F5", code: "F5", ctrl: false })).toBe("F5");
    expect(strokeShortcut({ ...stroke, key: "Shift", code: "ShiftLeft" })).toBeNull();
  });
});
