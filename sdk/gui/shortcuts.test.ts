import { expect, test } from "bun:test";
import { formatShortcut, standardShortcut } from "./shortcuts.ts";

test("hints spell keys for the platform's keyboard", () => {
  expect(formatShortcut("mod+shift+z", "other")).toBe("Ctrl+Shift+Z");
  expect(formatShortcut("mod+shift+z", "mac")).toBe("⇧⌘Z");
  expect(formatShortcut("ctrl+shift+f8", "other")).toBe("Ctrl+Shift+F8");
  // A real Control chord stays Control on a Mac (VB6's debugger keys).
  expect(formatShortcut("ctrl+shift+f8", "mac")).toBe("⌃⇧F8");
  expect(formatShortcut("shift+f5", "mac")).toBe("⇧F5");
  expect(formatShortcut("alt+arrowleft", "other")).toBe("Alt+Left");
  expect(formatShortcut("alt+arrowleft", "mac")).toBe("⌥←");
  expect(formatShortcut("delete", "mac")).toBe("⌦");
  expect(formatShortcut("delete", "other")).toBe("Delete");
});

test("Redo is ⇧⌘Z on a Mac and Ctrl+Y elsewhere", () => {
  expect(standardShortcut("redo", "mac")).toBe("⇧⌘Z");
  expect(standardShortcut("redo", "other")).toBe("Ctrl+Y");
  expect(standardShortcut("undo", "mac")).toBe("⌘Z");
  expect(standardShortcut("find", "other")).toBe("Ctrl+F");
});

test("a function key never yields to typing or a control's own keys", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const press = (key: string, extra: Partial<{ shift: boolean; alt: boolean }> = {}) => ({
    key,
    ctrl: false,
    meta: false,
    alt: extra.alt ?? false,
    shift: extra.shift ?? false,
    inText: true,
    inLocalControl: true,
  });
  // F5 starts a program from inside a code editor or a tree.
  expect(chordMatches(parseChord("f5"), press("F5"))).toBe(true);
  expect(chordMatches(parseChord("shift+f5"), press("F5", { shift: true }))).toBe(true);
  expect(chordMatches(parseChord("alt+f8"), press("F8", { alt: true }))).toBe(true);
  // A key that types still yields to the field.
  expect(chordMatches(parseChord("delete"), press("Delete"))).toBe(false);
  expect(chordMatches(parseChord("f"), press("f"))).toBe(false);
});

test("with Alt held a letter chord matches its physical key", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const press = {
    key: "Ï",
    code: "KeyF",
    ctrl: false,
    meta: false,
    alt: true,
    shift: true,
    inText: true,
  };
  expect(chordMatches(parseChord("shift+alt+f"), press)).toBe(true);
  // Without Alt the character is what counts (another layout's letters).
  expect(
    chordMatches(parseChord("mod+q"), {
      ...press,
      key: "a",
      code: "KeyQ",
      alt: false,
      shift: false,
      ctrl: true,
    }),
  ).toBe(false);
});

test("with Shift or ⌥ held a digit chord matches its physical key", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const press = (key: string, mods: { shift?: boolean; alt?: boolean; ctrl?: boolean }) => ({
    key,
    code: "Digit1",
    ctrl: mods.ctrl ?? false,
    meta: false,
    alt: mods.alt ?? false,
    shift: mods.shift ?? false,
    inText: false,
  });
  // Ctrl+Shift+1 types "!"; ⌥1 types "¡" on a Mac.
  expect(chordMatches(parseChord("mod+shift+1"), press("!", { ctrl: true, shift: true }))).toBe(
    true,
  );
  expect(chordMatches(parseChord("alt+1"), press("¡", { alt: true }))).toBe(true);
  // The Shift a chord leaves out is not added by the physical key: Ctrl+Shift+1
  // is not Ctrl+1.
  expect(chordMatches(parseChord("mod+1"), press("!", { ctrl: true, shift: true }))).toBe(false);
  // AltGr (Ctrl+Alt) composes characters: never by the physical key.
  expect(chordMatches(parseChord("ctrl+alt+1"), press("¹", { ctrl: true, alt: true }))).toBe(false);
  // AltGr+Shift too: the character it types is the key, never the digit.
  expect(
    chordMatches(parseChord("mod+alt+shift+1"), press("¡", { ctrl: true, alt: true, shift: true })),
  ).toBe(false);
});

test("Ctrl+Alt is AltGr: its character never matches by the physical key", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const altGr = {
    key: "{",
    code: "KeyB",
    ctrl: true,
    meta: false,
    alt: true,
    shift: false,
    inText: true,
  };
  expect(chordMatches(parseChord("ctrl+alt+b"), altGr)).toBe(false);
  expect(chordMatches(parseChord("ctrl+alt+b"), { ...altGr, key: "b" })).toBe(true);
});

test("a Mac has no AltGr: ⌃⌥ and a letter matches by the physical key", async () => {
  const { chordMatches, parseChord, setShortcutPlatform, shortcutPlatform } =
    await import("./shortcuts.ts");
  const before = shortcutPlatform();
  const sample = {
    key: "∑",
    code: "KeyW",
    ctrl: true,
    meta: false,
    alt: true,
    shift: false,
    inText: false,
  };
  try {
    setShortcutPlatform("mac");
    expect(chordMatches(parseChord("ctrl+alt+w"), sample)).toBe(true);
    setShortcutPlatform("other");
    expect(chordMatches(parseChord("ctrl+alt+w"), sample)).toBe(false);
  } finally {
    setShortcutPlatform(before);
  }
});

test("space names the space bar, which yields to typing", async () => {
  const { chordMatches, parseChord, formatShortcut } = await import("./shortcuts.ts");
  const press = (inText: boolean) => ({
    key: " ",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    inText,
  });
  expect(chordMatches(parseChord("space"), press(false))).toBe(true);
  expect(chordMatches(parseChord("space"), press(true))).toBe(false);
  expect(chordMatches(parseChord("mod+space"), { ...press(false), ctrl: true })).toBe(true);
  expect(formatShortcut("space", "other")).toBe("Space");
});

test("a trailing ++ is a modifier chord on the plus key", async () => {
  const { parseChord } = await import("./shortcuts.ts");
  expect(parseChord("mod++")).toMatchObject({ key: "+", mod: true, shift: false });
  expect(parseChord("ctrl+shift++")).toMatchObject({ key: "+", ctrl: true, shift: true });
  expect(parseChord("+")).toMatchObject({ key: "+", mod: false });
  expect(parseChord("mod+-")).toMatchObject({ key: "-", mod: true });
});

test("Shift counts on a letter, and Caps Lock is no Shift", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const runs = (chord: string, key: string, shift: boolean, ctrl = true) =>
    chordMatches(parseChord(chord), {
      key,
      code: "KeyP",
      ctrl,
      meta: false,
      alt: false,
      shift,
      inText: false,
    });
  expect(runs("mod+p", "p", false)).toBe(true);
  expect(runs("mod+p", "P", true)).toBe(false);
  expect(runs("mod+shift+p", "P", true)).toBe(true);
  expect(runs("mod+shift+p", "p", false)).toBe(false);
  // Caps Lock turns the character round and leaves Shift alone.
  expect(runs("mod+p", "P", false)).toBe(true);
  expect(runs("mod+p", "p", true)).toBe(false);
  expect(runs("mod+shift+p", "p", true)).toBe(true);
  expect(runs("mod+shift+p", "P", false)).toBe(false);
  // A letter alone, too.
  expect(runs("p", "p", false, false)).toBe(true);
  expect(runs("p", "P", false, false)).toBe(true);
  expect(runs("p", "P", true, false)).toBe(false);
});

test("on a Mac ⇧⌥ and a letter is no ⌥ chord", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const press = { key: "Ï", code: "KeyF", ctrl: false, meta: false, alt: true, inText: false };
  expect(chordMatches(parseChord("alt+f"), { ...press, shift: true })).toBe(false);
  expect(chordMatches(parseChord("alt+f"), { ...press, key: "ƒ", shift: false })).toBe(true);
});

test("a sign or digit that a keyboard types with Shift still runs its chord", async () => {
  const { chordMatches, parseChord } = await import("./shortcuts.ts");
  const runs = (chord: string, key: string, code: string, shift: boolean) =>
    chordMatches(parseChord(chord), {
      key,
      code,
      ctrl: chord.startsWith("mod+"),
      meta: false,
      alt: false,
      shift,
      inText: false,
    });
  // "+" is Shift+"=" on a US keyboard, a key of its own on a German one.
  expect(runs("mod++", "+", "Equal", true)).toBe(true);
  expect(runs("mod++", "+", "BracketRight", false)).toBe(true);
  expect(runs("+", "+", "Equal", true)).toBe(true);
  expect(runs("?", "?", "Slash", true)).toBe(true);
  // "/" is Shift+7 on a German keyboard, "1" is Shift+"&" on a French one.
  expect(runs("/", "/", "Digit7", true)).toBe(true);
  expect(runs("mod+1", "1", "Digit1", true)).toBe(true);
  // A chord that names Shift needs it.
  expect(runs("mod+shift+.", ".", "Period", false)).toBe(false);
  // A named key counts Shift as a letter does.
  expect(runs("arrowdown", "ArrowDown", "ArrowDown", true)).toBe(false);
});
