import { describe, expect, test } from "bun:test";
import { parseShortcut, shortcutChord } from "./command-shortcut.ts";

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
});

describe("Alt without Ctrl on a key Option types with", () => {
  test("a letter, a digit or Space is refused, saying why and what to use", () => {
    expect(() => parseShortcut("Alt+S")).toThrow(
      "Alt+S can't be a shortcut: on a Mac, Option with a letter types a character, and Alt with a letter is a control's access key. Use Ctrl+S or Ctrl+Alt+S.",
    );
    expect(() => parseShortcut("option+shift+f")).toThrow(
      /Use Ctrl\+Shift\+F or Ctrl\+Alt\+Shift\+F/,
    );
    expect(() => parseShortcut("Alt+1")).toThrow(/Option with a digit/);
    expect(() => parseShortcut("Alt+Space")).toThrow(/Option with Space types a character\./);
  });

  test("with Ctrl, or on a key that types nothing, Alt is fine", () => {
    expect(parseShortcut("Ctrl+Alt+S")).toBe("Ctrl+Alt+S");
    expect(parseShortcut("Alt+Del")).toBe("Alt+Delete");
    expect(parseShortcut("Alt+F4")).toBe("Alt+F4");
    expect(parseShortcut("Alt+Up")).toBe("Alt+Up");
  });

  test("a chord set from code is refused in either spelling", () => {
    expect(() => shortcutChord("Alt+S")).toThrow(/can't be a shortcut/);
    expect(() => shortcutChord("alt+s")).toThrow(/can't be a shortcut/);
    expect(() => shortcutChord("alt+shift+7")).toThrow(/can't be a shortcut/);
    expect(shortcutChord("Ctrl+Alt+S")).toBe("mod+alt+s");
    expect(shortcutChord("meta+alt+k")).toBe("meta+alt+k");
    expect(shortcutChord("Alt+Up")).toBe("alt+arrowup");
  });
});
