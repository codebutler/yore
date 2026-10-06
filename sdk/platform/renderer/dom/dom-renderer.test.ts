import { expect, test } from "bun:test";
import type { WidgetId } from "../types.ts";
import {
  buttonRecipeCss,
  claimPreservedSubtree,
  capabilityFocusRequestResult,
  scrollbarWidthStyleValue,
  windowControlTag,
  windowFrameTag,
} from "./dom-renderer.ts";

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

test("standard buttons retain the classic keyboard-only focus ring", () => {
  expect(buttonRecipeCss()).toContain(
    '[data-yore-recipe="button"]:focus-visible { outline:2px solid rgb(var(--c-accent) / 1); outline-offset:-2px; }',
  );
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
