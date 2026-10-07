import { expect, test } from "bun:test";
import { richEditorNavigation } from "./rich-editor-key.ts";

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
