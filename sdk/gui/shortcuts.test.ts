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
