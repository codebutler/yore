import { expect, test } from "bun:test";
import type { WidgetId } from "../types.ts";
import {
  claimPreservedSubtree,
  capabilityFocusRequestResult,
  pathKeepsFocus,
  windowControlTag,
  windowFrameTag,
} from "./dom-renderer.ts";
import { hasVisibleEdgeStroke } from "./edge-strokes.ts";
import { scrollbarWidthStyleValue } from "./style-declarations.ts";

test("realizing a widget on its own tree cancels a pending preserve of that tree", () => {
  const tree = { name: "same" };
  const other = { name: "other" };
  const id = 7 as WidgetId;
  const pending = new Map<WidgetId, typeof tree>([
    [id, tree],
    [8 as WidgetId, other],
  ]);
  claimPreservedSubtree(pending, id, tree);
  expect(pending.has(id)).toBe(false);
  expect(pending.get(8 as WidgetId)).toBe(other);
  claimPreservedSubtree(pending, 8 as WidgetId, tree);
  expect(pending.get(8 as WidgetId)).toBe(other);
});

test("an unready capability focus stays pending instead of rejecting Tab", () => {
  expect(capabilityFocusRequestResult(false)).toBe("pending");
  expect(capabilityFocusRequestResult(true)).toBe("confirmed");
});

test("window-control lowering keeps the four frame host classes exact", () => {
  expect(windowControlTag("window-close")).toBe("yore-close");
  expect(windowControlTag("window-minimize")).toBe("yore-minimize");
  expect(windowControlTag("window-maximize")).toBe("yore-maximize");
  expect(windowControlTag("window-collapse")).toBe("yore-collapse");
});

test("window-frame lowering keeps resize and title host classes exact", () => {
  expect(windowFrameTag("window-resize")).toBe("yore-resize");
  expect(windowFrameTag("window-titlebar")).toBe("yore-titlebar");
  expect(windowFrameTag("window-title")).toBe("yore-title");
  expect(windowFrameTag("window-title-label")).toBe("yore-title-label");
});

test("thin scrollbars leave the classic WebKit skin authoritative", () => {
  expect(scrollbarWidthStyleValue("thin")).toBeUndefined();
  expect(scrollbarWidthStyleValue("auto")).toBe("auto");
  expect(scrollbarWidthStyleValue("none")).toBe("none");
  expect(scrollbarWidthStyleValue(undefined)).toBeUndefined();
});

test("a press keeps the focus when the nearest control declares pressFocus keep", () => {
  const glyph = { kind: "icon" as const, controlState: {} };
  const keep = { kind: "button" as const, controlState: { pressFocus: "keep" as const } };
  const plain = { kind: "button" as const, controlState: {} };
  const field = { kind: "text-field" as const, controlState: {} };
  const box = { kind: "box" as const, controlState: { pressFocus: "keep" as const } };
  expect(pathKeepsFocus([glyph, keep])).toBe(true);
  expect(pathKeepsFocus([glyph, plain])).toBe(false);
  // A field inside a keep-focus widget still takes the focus.
  expect(pathKeepsFocus([field, box])).toBe(false);
  expect(pathKeepsFocus([])).toBe(false);
});

test("edge-stroke projection preserves explicitly undefined optional paint edges", () => {
  expect(hasVisibleEdgeStroke({ top: undefined, right: undefined })).toBe(false);
  expect(
    hasVisibleEdgeStroke({
      top: undefined,
      bottom: { width: 1, color: { token: "accent", alpha: 1 }, pattern: "solid" },
    }),
  ).toBe(true);
  expect(
    hasVisibleEdgeStroke({
      left: undefined,
      right: { width: 0, color: { token: "accent", alpha: 1 }, pattern: "solid" },
    }),
  ).toBe(false);
});
