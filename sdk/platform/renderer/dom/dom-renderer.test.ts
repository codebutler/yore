import { expect, test } from "bun:test";
import type { WidgetId } from "../types.ts";
import {
  buttonRecipeCss,
  claimPreservedSubtree,
  capabilityFocusRequestResult,
  renderCanvasScene,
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

test("shell canvas scenes keep their CSS viewport size in sync", () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const canvasDescriptor = Object.getOwnPropertyDescriptor(globalThis, "HTMLCanvasElement");
  const context = {
    setTransform() {},
    clearRect() {},
  };
  class FakeCanvas {
    width = 1280;
    height = 640;
    style = { display: "", width: "1280px", height: "640px", imageRendering: "" };
    getContext() {
      return context;
    }
  }
  const canvas = new FakeCanvas();
  Object.defineProperty(globalThis, "HTMLCanvasElement", {
    configurable: true,
    value: FakeCanvas,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => canvas },
  });

  try {
    renderCanvasScene("grid", {
      width: 900,
      height: 700,
      resolution: "device",
      primitives: [],
    });
    expect(canvas.style.width).toBe("900px");
    expect(canvas.style.height).toBe("700px");
    expect(canvas.width).toBe(900);
    expect(canvas.height).toBe(700);
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else Reflect.deleteProperty(globalThis, "document");
    if (canvasDescriptor) Object.defineProperty(globalThis, "HTMLCanvasElement", canvasDescriptor);
    else Reflect.deleteProperty(globalThis, "HTMLCanvasElement");
  }
});
