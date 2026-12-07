import { expect, test } from "bun:test";
import { shouldArmRichClipboardReceiver } from "./rich-text-input.ts";

const NONE = { meta: false, ctrl: false, alt: false, shift: false };
const META = { ...NONE, meta: true };
const CTRL = { ...NONE, ctrl: true };

test("arms the hidden rich-text receiver only for copy/cut chords with a selection or pending input", () => {
  const selected = { readOnly: false, collapsed: false, pendingInputs: 0 };
  const collapsed = { readOnly: false, collapsed: true, pendingInputs: 0 };
  const pending = { readOnly: false, collapsed: true, pendingInputs: 1 };
  const readOnlySelected = { readOnly: true, collapsed: false, pendingInputs: 0 };

  expect(shouldArmRichClipboardReceiver("c", META, "mac", selected)).toBe(true);
  expect(shouldArmRichClipboardReceiver("x", META, "mac", selected)).toBe(true);
  expect(shouldArmRichClipboardReceiver("C", CTRL, "other", selected)).toBe(true);
  expect(shouldArmRichClipboardReceiver("X", CTRL, "other", selected)).toBe(true);

  // An idle collapsed caret leaves the clipboard alone; an in-flight input may
  // have just extended the selection (e.g. fast ⌘A then ⌘C).
  expect(shouldArmRichClipboardReceiver("c", META, "mac", collapsed)).toBe(false);
  expect(shouldArmRichClipboardReceiver("x", META, "mac", collapsed)).toBe(false);
  expect(shouldArmRichClipboardReceiver("c", META, "mac", pending)).toBe(true);
  expect(shouldArmRichClipboardReceiver("x", META, "mac", pending)).toBe(true);

  // Read-only documents allow Copy, never Cut.
  expect(shouldArmRichClipboardReceiver("c", META, "mac", readOnlySelected)).toBe(true);
  expect(shouldArmRichClipboardReceiver("x", META, "mac", readOnlySelected)).toBe(false);

  // Paste, shifted chords, Alt chords, and wrong-platform modifiers are ignored.
  expect(shouldArmRichClipboardReceiver("v", META, "mac", selected)).toBe(false);
  expect(shouldArmRichClipboardReceiver("c", { ...META, shift: true }, "mac", selected)).toBe(
    false,
  );
  expect(shouldArmRichClipboardReceiver("c", { ...META, alt: true }, "mac", selected)).toBe(false);
  expect(shouldArmRichClipboardReceiver("c", CTRL, "mac", selected)).toBe(false);
  expect(shouldArmRichClipboardReceiver("c", META, "other", selected)).toBe(false);
});
