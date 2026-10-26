import { expect, test } from "bun:test";
import { codeEditorLinePitch, codeEditorType } from "./code-editor-presentation.ts";

test("code is set on a pixel face's grid with a whole-pixel line pitch", () => {
  // Spleen (the default) and Departure Mono are pixel faces.
  expect(codeEditorType(false, "spleen")).toEqual({
    size: 16,
    lineHeight: { unit: "px", value: 24 },
  });
  expect(codeEditorType(true, "spleen")).toEqual({
    size: 16,
    lineHeight: { unit: "px", value: 20 },
  });
  expect(codeEditorType(false, "departure")).toEqual({
    size: 11,
    lineHeight: { unit: "px", value: 16 },
  });
  for (const face of ["spleen", "departure"] as const)
    for (const prompt of [false, true])
      expect(Number.isInteger(codeEditorLinePitch(prompt, face))).toBe(true);
  // Outline faces keep the editor's long-standing 13px (12px in a prompt).
  for (const face of ["iosevka", "krypton"] as const) {
    expect(codeEditorType(false, face)).toEqual({ size: 13, lineHeight: 1.5 });
    expect(codeEditorType(true, face)).toEqual({ size: 12, lineHeight: 1.5 });
  }
  expect(codeEditorType(false)).toEqual(codeEditorType(false, "spleen"));
});
