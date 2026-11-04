import { describe, expect, test } from "bun:test";
import { formatShortcut } from "../../gui/shortcuts.ts";
import { checkShortcut, parseShortcut } from "./command-shortcut.ts";

describe("what a designer types is a chord", () => {
  test("every spelling of Ctrl or ⌘ is mod", () => {
    expect(parseShortcut("Ctrl+S")).toBe("mod+s");
    expect(parseShortcut("ctrl+s")).toBe("mod+s");
    expect(parseShortcut("Control+S")).toBe("mod+s");
    expect(parseShortcut("Cmd+O")).toBe("mod+o");
    expect(parseShortcut("Command+O")).toBe("mod+o");
    expect(parseShortcut("⌘S")).toBe("mod+s");
    expect(parseShortcut("⇧⌘Z")).toBe("mod+shift+z");
    expect(parseShortcut("Shift + Ctrl + z")).toBe("mod+shift+z");
    expect(parseShortcut("mod+shift+z")).toBe("mod+shift+z");
  });

  test("⌃ is the Control key itself, Option is Alt", () => {
    expect(parseShortcut("⌃Tab")).toBe("ctrl+tab");
    expect(parseShortcut("⌃⇥")).toBe("ctrl+tab");
    expect(parseShortcut("Option+F4")).toBe("alt+f4");
    expect(parseShortcut("⌥↑")).toBe("alt+arrowup");
  });

  test("keys by their names and glyphs", () => {
    expect(parseShortcut("f5")).toBe("f5");
    expect(parseShortcut("Alt+Del")).toBe("alt+delete");
    expect(parseShortcut("Ctrl+1")).toBe("mod+1");
    expect(parseShortcut("Ctrl+PgDn")).toBe("mod+pagedown");
    expect(parseShortcut("Ctrl+Space")).toBe("mod+space");
    expect(parseShortcut("Ctrl+Esc")).toBe("mod+escape");
    expect(parseShortcut("⌘↩")).toBe("mod+enter");
  });

  test("a shown shortcut reads back as the chord it shows", () => {
    for (const chord of [
      "mod+s",
      "mod+shift+z",
      "ctrl+tab",
      "alt+f4",
      "mod+alt+delete",
      "mod+arrowup",
      "mod+space",
      "f5",
      "shift+f5",
      "mod+escape",
      "mod+enter",
      "mod+backspace",
    ]) {
      expect(parseShortcut(formatShortcut(chord, "mac"))).toBe(chord);
      // Off a Mac, Ctrl is how both mod and ctrl show; it reads as mod.
      expect(parseShortcut(formatShortcut(chord, "other"))).toBe(chord.replace(/^ctrl\b/, "mod"));
    }
  });

  test("refused, with a reason", () => {
    expect(() => parseShortcut("Q")).toThrow("Q needs Ctrl or Alt");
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
    expect(() => parseShortcut("⌥S")).toThrow(/can't be a shortcut/);
    expect(() => parseShortcut("Alt+1")).toThrow(/Option with a digit/);
    expect(() => parseShortcut("Alt+Space")).toThrow(/Option with Space types a character\./);
  });

  test("with Ctrl, ⌘ or ⌃, or on a key that types nothing, Alt is fine", () => {
    expect(parseShortcut("Ctrl+Alt+S")).toBe("mod+alt+s");
    expect(parseShortcut("⌃⌥S")).toBe("ctrl+alt+s");
    expect(parseShortcut("Alt+F4")).toBe("alt+f4");
    expect(parseShortcut("Alt+Up")).toBe("alt+arrowup");
  });
});

describe("a stored shortcut is a chord", () => {
  test("chords pass", () => {
    for (const chord of ["mod+s", "mod+shift+z", "ctrl+tab", "meta+k", "alt+f4", "f5", "mod+alt+s"])
      expect(() => checkShortcut(chord)).not.toThrow();
  });

  test("a chord comes back in canonical order, a repeated modifier once", () => {
    expect(checkShortcut("mod+s")).toBe("mod+s");
    expect(checkShortcut("shift+mod+z")).toBe("mod+shift+z");
    expect(checkShortcut("alt+ctrl+shift+alt+k")).toBe("ctrl+alt+shift+k");
  });

  test("another spelling is refused, naming the chord to write", () => {
    expect(() => checkShortcut("Ctrl+S")).toThrow('"Ctrl+S" is not a chord: write mod+s.');
    expect(() => checkShortcut("Ctrl+Shift+Z")).toThrow(/write mod\+shift\+z/);
    expect(() => checkShortcut("mod+del")).toThrow(/write mod\+delete/);
    expect(() => checkShortcut("hyper+k")).toThrow(/like mod\+s or f5/);
  });

  test("the rules hold on chords", () => {
    expect(() => checkShortcut("s")).toThrow("s needs mod, ctrl, meta or alt");
    expect(() => checkShortcut("alt+s")).toThrow(
      "alt+s can't be a shortcut: on a Mac, Option with a letter types a character, and Alt with a letter is a control's access key. Use mod+s or mod+alt+s.",
    );
    expect(() => checkShortcut("alt+shift+7")).toThrow(/Use mod\+shift\+7 or mod\+alt\+shift\+7/);
    expect(() => checkShortcut("alt+space")).toThrow(/Option with Space/);
  });
});
