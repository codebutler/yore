import { expect, test } from "bun:test";
import { codeEditorLinePitch, codeEditorType } from "./code-editor-presentation.ts";
import { configureCoreCodeSize } from "../font-assets.ts";

test("pixel code faces keep a whole-pixel line pitch", () => {
  // Spleen and Departure Mono are pixel faces.
  expect(codeEditorType(false, "spleen")).toEqual({
    size: 16,
    lineHeight: { unit: "px", value: 24 },
  });
  expect(codeEditorType(true, "spleen")).toEqual({
    size: 16,
    lineHeight: { unit: "px", value: 20 },
  });
  expect(codeEditorType(false, "departure")).toEqual({
    size: 13,
    lineHeight: { unit: "px", value: 19 },
  });
  expect(codeEditorType(true, "departure")).toEqual({
    size: 13,
    lineHeight: { unit: "px", value: 17 },
  });
  for (const face of ["spleen", "departure"] as const)
    for (const prompt of [false, true])
      expect(Number.isInteger(codeEditorLinePitch(prompt, face))).toBe(true);
  // Outline faces keep the editor's long-standing 13px (12px in a prompt).
  for (const face of ["iosevka", "krypton"] as const) {
    expect(codeEditorType(false, face)).toEqual({ size: 13, lineHeight: 1.5 });
    expect(codeEditorType(true, face)).toEqual({ size: 12, lineHeight: 1.5 });
  }
  expect(codeEditorType(false)).toEqual(codeEditorType(false, "departure"));
});

test("chosen code size scales pixel leading and applies to prompts", () => {
  try {
    configureCoreCodeSize(16);
    expect(codeEditorType(false)).toEqual({ size: 16, lineHeight: { unit: "px", value: 23 } });
    expect(codeEditorType(true)).toEqual({ size: 16, lineHeight: { unit: "px", value: 21 } });
  } finally {
    configureCoreCodeSize(null);
  }
});
