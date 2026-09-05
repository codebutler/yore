import { expect, test } from "bun:test";
import {
  hasWindowFrameStyles,
  registerWindowFrameStyles,
  WINDOW_DRAG_BLOCK_SELECTOR,
  WINDOW_FRAME_CSS,
} from "./window-frame-renderer.ts";

test("window frame styles are renderer-owned semantic resources", () => {
  const resource = registerWindowFrameStyles([]);
  expect(hasWindowFrameStyles(resource)).toBe(true);
  expect(resource.id).toStartWith("window-frame-style-");
  expect(WINDOW_FRAME_CSS).toContain(".yore-window.fade-in.visible:not(.active)");
  expect(WINDOW_FRAME_CSS).toContain("yore-titlebar");
  expect(WINDOW_FRAME_CSS).toContain("yore-resize");
});

test("unknown style resource ids do not resolve", () => {
  expect(hasWindowFrameStyles({ id: "missing" } as never)).toBe(false);
});

test("document titles are excluded from native frame dragging", () => {
  expect(WINDOW_DRAG_BLOCK_SELECTOR).toContain("[data-document-title]");
});
