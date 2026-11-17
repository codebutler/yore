import { required as requireFixture } from "../../../std/testing/required.ts";
import { FRAME_CONTROL_PATHS } from "../frame-defaults.ts";
import { FRAME_RESIZE_GRIP } from "./frame-grip.ts";
import { WINDOW_BODY_HOST_SELECTOR } from "./host-classes.ts";
import { expect, test } from "bun:test";
import {
  WINDOW_DRAG_START_DISTANCE,
  WINDOW_FRAME_CSS,
  shouldDispatchDocumentTitleClick,
  documentTitleContainsPoint,
  documentTitleClickDetail,
  windowDragMouseReleased,
  windowDragStarted,
  PressFocusKeeper,
} from "./window-frame-renderer.ts";

test("window frame styles retain shared chrome rules", () => {
  // A window's fade, tilt and inactive dim are its presence (window-presence.ts),
  // drawn inline by the frame, not rules.
  expect(WINDOW_FRAME_CSS).not.toContain(".fade-in");
  expect(WINDOW_FRAME_CSS).not.toContain("rotateX");
  expect(WINDOW_FRAME_CSS).not.toContain("opacity");
  // The grip, the body edge and the phone separator follow the frame state
  // through the shared frame style, not rules.
  expect(WINDOW_FRAME_CSS).not.toContain(".yore-resize");
  expect(WINDOW_FRAME_CSS).not.toContain("mobile-cluster-separator");
  expect(WINDOW_FRAME_CSS).not.toContain("/sdk/img/");
  // Window-control marks are elements drawn from frameControlMark.
  expect(WINDOW_FRAME_CSS).not.toContain(encodeURIComponent(FRAME_CONTROL_PATHS.close));
  expect(WINDOW_FRAME_CSS).not.toContain(".yore-close");
  expect(WINDOW_FRAME_CSS).not.toContain("data-yore-frame-projected");
  expect(WINDOW_FRAME_CSS).not.toContain('.yore-window[skin="paper"]:not(.active) .yore-titlebar');
  // The bottom accent is an element in the body (paintBodyBottomEdge).
  expect(WINDOW_FRAME_CSS).not.toContain(`${WINDOW_BODY_HOST_SELECTOR}::after`);
  expect(WINDOW_FRAME_CSS).not.toContain("M2 9 L9 2");
  // CSD and mobile hide the accent by zeroing its width (frameHidesBodyEdge).
  expect(WINDOW_FRAME_CSS).not.toContain(`.wl-csd > ${WINDOW_BODY_HOST_SELECTOR}::after`);
  // A maximized or client-decorated frame's edge and shadow are resolved
  // with its state (frameRootBase), not by a rule.
  expect(WINDOW_FRAME_CSS).not.toContain(".yore-window.maximized {");
  expect(WINDOW_FRAME_CSS).not.toContain(".yore-window.wl-csd {");
  expect(WINDOW_FRAME_CSS).not.toContain(`.maximized > ${WINDOW_BODY_HOST_SELECTOR}::after`);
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
  expect(source).toContain(
    "frame.style.transition = `height ${String(WINDOW_FRAME_MOTION.collapseMs)}ms ease`",
  );
  expect(source).toContain("void frame.offsetHeight");
  expect(source).toContain("clearHeightTransition");
});

test("window frame bind paints the body edge and resize grip inline", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(source).toContain("function paintBodyBottomEdge");
  expect(source).toContain("function paintResizeGrip");
  expect(source).toContain("light-dark(${FRAME_RESIZE_GRIP.light}, ${FRAME_RESIZE_GRIP.dark})");
  expect(source).toContain("edge.dataset.yoreFrameEdge");
  expect(source).toContain("${String(FRAME_EDGE.width)}px");
});

test("document titles can distinguish clicks from native frame drags", () => {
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
  // A plain title's inline arrow grows the pill to the right on hover.
  expect(
    documentTitleContainsPoint(
      { left: 10, right: 96, top: 4, bottom: 20 },
      { clientX: 88, clientY: 10 },
    ),
  ).toBe(true);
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

test("frame-state chrome looks are not stylesheet rules", () => {
  expect(WINDOW_FRAME_CSS).not.toContain(":not(.active) .yore-title");
  expect(WINDOW_FRAME_CSS).not.toContain(".wl-csd .yore-titlebar");
  expect(WINDOW_FRAME_CSS).not.toContain('[skin="paper"].active .yore-titlebar');
});

test("a press on the title icon gives the focus back to what had it", () => {
  // The editor's field sits in a window body's shadow root.
  const focused: string[] = [];
  const field = {
    isConnected: true,
    shadowRoot: null,
    focus: () => {
      focused.push("field");
      doc.activeElement = host;
    },
  };
  const host = { shadowRoot: { activeElement: field } };
  const body = { shadowRoot: null, isConnected: true, focus: () => focused.push("body") };
  const doc: { activeElement: unknown } = { activeElement: host };
  const keeper = new PressFocusKeeper();
  const asDoc = doc as unknown as Parameters<PressFocusKeeper["hold"]>[0];
  keeper.hold(asDoc);
  // The browser's pointerdown default moves the focus off the field…
  doc.activeElement = body;
  keeper.restore(asDoc);
  // …and the release puts it back, once.
  expect(focused).toEqual(["field"]);
  keeper.restore(asDoc);
  expect(focused).toEqual(["field"]);
  // Focus that never moved, or a field that went away, is left alone.
  keeper.hold(asDoc);
  keeper.restore(asDoc);
  field.isConnected = false;
  keeper.hold(asDoc);
  doc.activeElement = body;
  keeper.restore(asDoc);
  expect(focused).toEqual(["field"]);
});

test("a title-icon press released off the titlebar still ends the hold", () => {
  const focused: string[] = [];
  const field = {
    isConnected: true,
    shadowRoot: null,
    focus: () => {
      focused.push("field");
      doc.activeElement = field;
    },
  };
  const body = { shadowRoot: null, isConnected: true, focus: () => {} };
  const listeners = new Map<string, () => void>();
  const doc = {
    activeElement: field as unknown,
    addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
    removeEventListener: (type: string, listener: () => void) => {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
  };
  const asDoc = doc as unknown as Parameters<PressFocusKeeper["hold"]>[0];
  const keeper = new PressFocusKeeper();
  keeper.hold(asDoc);
  expect([...listeners.keys()].sort()).toEqual(["pointercancel", "pointerup"]);
  doc.activeElement = body;
  // The release lands elsewhere on the page: the document hears it.
  requireFixture(
    listeners.get("pointerup"),
    'window-frame-renderer.test.ts:227: expected listeners.get("pointerup")',
  )();
  expect(focused).toEqual(["field"]);
  expect(listeners.size).toBe(0);
  // Nothing is held any more: a later titlebar release puts nothing back.
  doc.activeElement = body;
  keeper.restore(asDoc);
  expect(focused).toEqual(["field"]);
  // A cancelled press ends the hold as well.
  doc.activeElement = field;
  keeper.hold(asDoc);
  requireFixture(
    listeners.get("pointercancel"),
    'window-frame-renderer.test.ts:237: expected listeners.get("pointercancel")',
  )();
  expect(listeners.size).toBe(0);
});

test("the frame keeps the focus across a title-icon press without cancelling its drag", async () => {
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  // The icon's pointerdown is never preventDefaulted (that cancels the native
  // file drag): it is drag-blocked, so bindDrag returns before preventDefault.
  expect(source).toContain('target?.closest("[data-window-title-icon]")) this.iconFocus.hold(doc)');
  for (const end of ["pointerup", "pointercancel", "dragstart", "dragend", "contextmenu"])
    expect(source).toContain(`"${end}"`);
  expect(source).toContain("this.iconFocus.restore(doc)");
  expect(source).toContain("if (dragBlockedBelow(event.composedPath(), this.element)) return;");
});

test("a remote drag settles where a pointer drag does: on the snap cell when it is released", async () => {
  // The frame attachment needs a DOM, so this pins the shape: both drag
  // ends settle through one method, the remote one snapping on a release
  // and not on a cancel, as the pointer one does (pointerup / pointercancel).
  const source = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  const remote = source.slice(
    source.indexOf("  remotePointer("),
    source.indexOf("\n  }\n", source.indexOf("  remotePointer(")),
  );
  const pointer = source.slice(source.indexOf("  private finishPointerDrag("));
  expect(source).not.toContain("windowDragSettlePosition(current, false");
  expect(source.match(/windowDragEndPosition\(/g)).toHaveLength(1);
  expect(remote).toContain('this.settleDrag(sample.type === "up" ? "release" : "cancel")');
  expect(pointer).toContain('this.settleDrag(options.snap ? "release" : "cancel")');
});
