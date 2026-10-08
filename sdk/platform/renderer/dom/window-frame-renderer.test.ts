import { FRAME_CONTROL_PATHS, FRAME_UNSAVED_CLOSE } from "../frame-defaults.ts";
import { cssColor } from "./css-color.ts";
import { FRAME_RESIZE_GRIP } from "./frame-grip.ts";
import { WINDOW_BODY_HOST_SELECTOR } from "./host-classes.ts";
import { expect, test } from "bun:test";
import {
  WINDOW_DRAG_BLOCK_SELECTOR,
  WINDOW_DRAG_START_DISTANCE,
  WINDOW_FRAME_CSS,
  shouldDispatchDocumentTitleClick,
  documentTitleContainsPoint,
  documentTitleClickDetail,
  windowDragMouseReleased,
  windowDragStarted,
} from "./window-frame-renderer.ts";

test("window frame styles retain shared chrome rules", () => {
  expect(WINDOW_FRAME_CSS).toContain(".yore-window.fade-in.visible:not(.active)");
  expect(WINDOW_FRAME_CSS).toContain(".yore-titlebar");
  expect(WINDOW_FRAME_CSS).toContain(".yore-resize");
  expect(WINDOW_FRAME_CSS).toContain(encodeURIComponent(FRAME_CONTROL_PATHS.close));
  expect(WINDOW_FRAME_CSS).toContain(encodeURIComponent(FRAME_CONTROL_PATHS.maximize));
  expect(WINDOW_FRAME_CSS).not.toContain("/sdk/img/");
  expect(WINDOW_FRAME_CSS).toContain(".yore-window[data-dirty] .yore-close");
  // The unsaved mark is the shared value Skia paints too.
  expect(WINDOW_FRAME_CSS).toContain(`${cssColor(FRAME_UNSAVED_CLOSE.background)} !important`);
  expect(WINDOW_FRAME_CSS).toContain(
    `${cssColor(FRAME_UNSAVED_CLOSE.pressedBackground)} !important`,
  );
  expect(WINDOW_FRAME_CSS).toContain("[data-yore-frame-projected-hidden]");
  expect(WINDOW_FRAME_CSS).toContain("opacity: 0 !important");
  expect(WINDOW_FRAME_CSS).toContain("pointer-events: none !important");
  expect(WINDOW_FRAME_CSS).not.toContain('.yore-window[skin="paper"]:not(.active) .yore-titlebar');
  expect(WINDOW_FRAME_CSS).toContain(`${WINDOW_BODY_HOST_SELECTOR}::after`);
  expect(WINDOW_FRAME_CSS).toContain("pointer-events: none");
  expect(WINDOW_FRAME_CSS).not.toContain("M2 9 L9 2");
  expect(WINDOW_FRAME_CSS).toContain(
    `.yore-window.wl-csd > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
}`,
  );
  expect(WINDOW_FRAME_CSS).toContain(
    `html.mobile .yore-window > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
}`,
  );
  expect(WINDOW_FRAME_CSS).toContain(`.yore-window.maximized {
  border-width: 0 !important;
  box-shadow: none !important;
}`);
  expect(WINDOW_FRAME_CSS).toContain(
    `.yore-window.maximized > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
}`,
  );
});

test("maximize morphs resize the live frame instead of scaling a snapshot", async () => {
  const effects = await Bun.file(new URL("./dom-window-effects.ts", import.meta.url)).text();
  const morph = effects.slice(
    effects.indexOf("async function morphResize"),
    effects.indexOf("function wobble"),
  );
  expect(morph).toContain("runFrameResizeAnimation");
  expect(morph).not.toContain("captureWindow");
  expect(morph).not.toContain("visibility");
  expect(morph).not.toContain("scale(");
});

test("resize grip and body edge paint from frame defaults, not stylesheet art", () => {
  expect(FRAME_RESIZE_GRIP.light).toContain("M2 9 L9 2");
  expect(FRAME_RESIZE_GRIP.dark).toContain("M2 9 L9 2");
  expect(FRAME_RESIZE_GRIP.light).toContain("%23284870");
  expect(FRAME_RESIZE_GRIP.dark).toContain("%23a0c8ff");
});

test("collapse height transition runs on the host frame, not only the child", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(source).toContain('frame.style.transition = "height 0.15s ease"');
  expect(source).toContain("void frame.offsetHeight");
  expect(source).toContain("clearHeightTransition");
});

test("window frame bind paints the body edge and resize grip inline", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(source).toContain("function paintBodyBottomEdge");
  expect(source).toContain("function paintResizeGrip");
  expect(source).toContain("light-dark(${FRAME_RESIZE_GRIP.light}, ${FRAME_RESIZE_GRIP.dark})");
  expect(source).toContain("--yore-frame-edge-color");
  expect(source).toContain("--yore-frame-edge-width");
  expect(source).toContain("${FRAME_EDGE.width}px");
});

test("document titles can distinguish clicks from native frame drags", () => {
  expect(WINDOW_DRAG_BLOCK_SELECTOR).not.toContain("[data-document-title]");
  expect(windowDragStarted(WINDOW_DRAG_START_DISTANCE - 1, 0)).toBe(false);
  expect(windowDragStarted(WINDOW_DRAG_START_DISTANCE, 0)).toBe(true);
  expect(windowDragStarted(3, 3)).toBe(true);
  expect(
    shouldDispatchDocumentTitleClick({ pending: true, dragging: false, eventType: "pointerup" }),
  ).toBe(true);
  expect(
    shouldDispatchDocumentTitleClick({ pending: true, dragging: true, eventType: "pointerup" }),
  ).toBe(false);
  expect(
    shouldDispatchDocumentTitleClick({
      pending: true,
      dragging: false,
      eventType: "pointercancel",
    }),
  ).toBe(false);
  expect(
    shouldDispatchDocumentTitleClick({
      pending: false,
      dragging: false,
      eventType: "pointerup",
    }),
  ).toBe(false);
  expect(
    documentTitleContainsPoint(
      { left: 10, right: 80, top: 4, bottom: 20 },
      { clientX: 40, clientY: 10 },
    ),
  ).toBe(true);
  expect(
    documentTitleContainsPoint(
      { left: 10, right: 80, top: 4, bottom: 20 },
      { clientX: 90, clientY: 10 },
    ),
  ).toBe(false);
  expect(documentTitleClickDetail(null, 1000)).toBe(1);
  expect(documentTitleClickDetail({ timeStamp: 1000 }, 1300)).toBe(2);
  expect(documentTitleClickDetail({ timeStamp: 1000 }, 1500)).toBe(1);
});

test("a mouse move with no buttons ends an armed titlebar drag", () => {
  expect(windowDragMouseReleased({ pointerType: "mouse", buttons: 0 })).toBe(true);
  expect(windowDragMouseReleased({ pointerType: "mouse", buttons: 1 })).toBe(false);
  expect(windowDragMouseReleased({ pointerType: "touch", buttons: 0 })).toBe(false);
});

test("titlebar drag tracking survives child rebinds and lost capture", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(source).toContain("bindDragTracking");
  expect(source).toContain("lostpointercapture");
  expect(source).toContain("setPointerCapture");
  expect(source).toContain("windowDragMouseReleased");
  expect(source).toContain("documentTitleFromDragTarget");
  expect(source).toContain("shouldDispatchDocumentTitleClick");
});

test("drag and resize read authored layout, not a live bounding box", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(source).toContain("function layoutFrameOf");
  expect(source).toContain("layoutFrameOf(this.element)");
  expect(source).toContain("windowHandle(element).frame()");
});

test("frame state projection leaves authored stacking to the window manager", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  const commit = source.slice(
    source.indexOf("commit: () => {"),
    source.indexOf("rollback: () => {"),
  );
  expect(commit).not.toContain("FRAME_Z_BANDS");
  expect(commit).not.toContain("style.zIndex");
});

test("inactive title pills blend into the titlebar while dialogs remain filled", () => {
  expect(WINDOW_FRAME_CSS).toContain(`.yore-window:not(.active) .yore-title {
  background: rgb(0 0 0 / 0) !important;
}`);
  expect(WINDOW_FRAME_CSS).toContain(
    "[data-document-title]:has(.yore-title-label[contenteditable])",
  );
  expect(WINDOW_FRAME_CSS).toContain(
    ".yore-window.yore-floating-dialog:not(.active) .yore-title { background: var(--bg-button) !important; }",
  );
});
