import { expect, test } from "bun:test";
import { editorTypesText } from "./editor-key.ts";

const none = { shift: false, ctrl: false, alt: false, meta: false };

test("which keys type a character, and so are left to the host's text input while an editor waits", () => {
  for (const key of ["x", " ", "é", "👍🏽"]) expect(editorTypesText(key, none, "mac")).toBe(true);
  for (const key of ["Enter", "ArrowLeft", "Backspace", "Dead", ""])
    expect(editorTypesText(key, none, "mac")).toBe(false);
  expect(editorTypesText("z", { ...none, meta: true }, "mac")).toBe(false);
  expect(editorTypesText("z", { ...none, ctrl: true }, "other")).toBe(false);
  // Option types on a Mac, AltGr elsewhere.
  expect(editorTypesText("´", { ...none, alt: true }, "mac")).toBe(true);
  expect(editorTypesText("x", { ...none, alt: true }, "other")).toBe(false);
  expect(editorTypesText("{", { ...none, ctrl: true, alt: true }, "other")).toBe(true);
});
