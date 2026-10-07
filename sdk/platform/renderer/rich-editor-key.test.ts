import { expect, test } from "bun:test";
import { richEditorKeyCommand, richEditorNavigation } from "./rich-editor-key.ts";
import { richInputSample } from "./rich-text-input-type.ts";

const none = { ctrl: false, meta: false, alt: false, shift: false };

test("rich vertical navigation distinguishes visual lines, paragraphs and document boundaries", () => {
  expect(richEditorNavigation("ArrowDown", none, "mac")).toEqual({
    direction: "forward",
    extend: false,
    granularity: "line",
  });
  expect(richEditorNavigation("ArrowUp", { ...none, shift: true }, "other")).toEqual({
    direction: "backward",
    extend: true,
    granularity: "line",
  });
  for (const platform of ["mac", "other"] as const)
    expect(
      richEditorNavigation(
        "ArrowDown",
        { ...none, [platform === "mac" ? "alt" : "ctrl"]: true },
        platform,
      )?.granularity,
    ).toBe("paragraphboundary");
  expect(richEditorNavigation("ArrowUp", { ...none, meta: true }, "mac")?.granularity).toBe(
    "documentboundary",
  );
});

test("mac rich control aliases retain logical-line semantics", () => {
  expect(richEditorNavigation("p", { ...none, ctrl: true }, "mac")).toEqual({
    direction: "backward",
    extend: false,
    granularity: "line",
  });
  expect(richEditorNavigation("e", { ...none, ctrl: true }, "mac")?.granularity).toBe(
    "lineboundary",
  );
  expect(richEditorNavigation("End", none, "mac")?.granularity).toBe("documentboundary");
  expect(richEditorNavigation("End", none, "other")?.granularity).toBe("lineboundary");
});

test("rich horizontal selection keeps the existing platform word and line conventions", () => {
  expect(richEditorNavigation("ArrowRight", { ...none, ctrl: true, shift: true }, "other")).toEqual(
    {
      direction: "right",
      extend: true,
      granularity: "word",
    },
  );
  expect(richEditorNavigation("ArrowLeft", { ...none, alt: true }, "mac")?.granularity).toBe(
    "word",
  );
  expect(richEditorNavigation("ArrowLeft", { ...none, meta: true }, "mac")?.granularity).toBe(
    "lineboundary",
  );
  expect(richEditorNavigation("ArrowLeft", none, "other")?.granularity).toBe("character");
});

test("rich navigation leaves system shortcuts and non-navigation input to their owners", () => {
  expect(richEditorNavigation("ArrowDown", { ...none, alt: true }, "other")).toBeNull();
  expect(richEditorNavigation("ArrowRight", { ...none, meta: true }, "other")).toBeNull();
  expect(richEditorNavigation("ArrowUp", { ...none, meta: true, alt: true }, "mac")).toBeNull();
  expect(richEditorNavigation("x", none, "mac")).toBeNull();
});

test("editing keys map to the same owner commands on every host", () => {
  expect(richEditorKeyCommand("a", { ...none, meta: true }, "mac")).toEqual({ type: "select-all" });
  expect(richEditorKeyCommand("a", { ...none, ctrl: true }, "mac")).toBeNull();
  expect(richEditorKeyCommand("z", { ...none, ctrl: true }, "other")).toEqual({ type: "undo" });
  expect(richEditorKeyCommand("Z", { ...none, meta: true, shift: true }, "mac")).toEqual({
    type: "redo",
  });
  expect(richEditorKeyCommand("y", { ...none, ctrl: true }, "other")).toEqual({ type: "redo" });
  expect(richEditorKeyCommand("Backspace", none, "mac")).toEqual({ type: "delete", direction: -1 });
  expect(richEditorKeyCommand("Delete", none, "other")).toEqual({ type: "delete", direction: 1 });
  expect(richEditorKeyCommand("Backspace", { ...none, alt: true }, "mac")).toBeNull();
  expect(richEditorKeyCommand("Enter", { ...none, shift: true }, "mac")).toEqual({
    type: "break",
    kind: "line",
  });
  expect(richEditorKeyCommand("x", none, "mac")).toBeNull();
});

test("accepted input reports the browser's input types", () => {
  expect(richInputSample({ type: "insert-text", text: "a" })).toEqual({
    inputType: "insertText",
    data: "a",
    composing: false,
  });
  expect(richInputSample({ type: "commit-composition", text: "日本" })?.inputType).toBe(
    "insertFromComposition",
  );
  expect(richInputSample({ type: "break", kind: "line" })?.inputType).toBe("insertLineBreak");
  expect(richInputSample({ type: "undo" })?.inputType).toBe("historyUndo");
  expect(richInputSample({ type: "preedit", text: "か", start: 1, length: 0 })).toBeNull();
});
