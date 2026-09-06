import { expect, test } from "bun:test";
import {
  hasWindowFrameStyles,
  registerWindowFrameStyles,
  WINDOW_DRAG_BLOCK_SELECTOR,
  WINDOW_DRAG_START_DISTANCE,
  WINDOW_FRAME_CSS,
  windowDragStarted,
} from "./window-frame-renderer.ts";

test("window frame styles are renderer-owned semantic resources", () => {
  const resource = registerWindowFrameStyles([]);
  expect(hasWindowFrameStyles(resource)).toBe(true);
  expect(resource.id).toStartWith("window-frame-style-");
  expect(WINDOW_FRAME_CSS).toContain(".yore-window.fade-in.visible:not(.active)");
  expect(WINDOW_FRAME_CSS).toContain("yore-titlebar");
  expect(WINDOW_FRAME_CSS).toContain("yore-resize");
  expect(WINDOW_FRAME_CSS).toContain("img/icons/pixelarticons/close.svg");
  expect(WINDOW_FRAME_CSS).toContain("img/icons/hackernoon/regular/expand.svg");
  expect(WINDOW_FRAME_CSS).not.toContain("/sdk/img/");
  expect(WINDOW_FRAME_CSS).toContain(".yore-window[data-dirty] yore-close");
  expect(WINDOW_FRAME_CSS).toContain("rgb(200, 60, 60) 28%, var(--bg-button)) !important");
  expect(WINDOW_FRAME_CSS).toContain("rgb(200, 60, 60) 38%, var(--bg-button)) !important");
});

test("unknown style resource ids do not resolve", () => {
  expect(hasWindowFrameStyles({ id: "missing" } as never)).toBe(false);
});

test("document titles can distinguish clicks from native frame drags", () => {
  expect(WINDOW_DRAG_BLOCK_SELECTOR).not.toContain("[data-document-title]");
  expect(windowDragStarted(WINDOW_DRAG_START_DISTANCE - 1, 0)).toBe(false);
  expect(windowDragStarted(WINDOW_DRAG_START_DISTANCE, 0)).toBe(true);
  expect(windowDragStarted(3, 3)).toBe(true);
});

test("inactive title pills blend into the titlebar while dialogs remain filled", () => {
  expect(WINDOW_FRAME_CSS).toContain(`.yore-window:not(.active) yore-title {
  background: none !important;
}`);
  expect(WINDOW_FRAME_CSS).toContain(
    "[data-document-title]:has(yore-title-label[contenteditable])",
  );
  expect(WINDOW_FRAME_CSS).toContain(
    ".yore-window.yore-run-dialog:not(.active) yore-title { background: var(--bg-button) !important; }",
  );
});
