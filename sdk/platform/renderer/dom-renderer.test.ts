import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  renderCanvasScene,
  scrollbarWidthStyleValue,
  windowControlTag,
  windowFrameTag,
} from "./dom-renderer.ts";

const rendererSource = readFileSync(new URL("./dom-renderer.ts", import.meta.url), "utf8");

test("standard buttons retain the classic keyboard-only focus ring", () => {
  expect(rendererSource).toContain(
    '[data-yore-recipe="button"]:focus-visible { outline:2px solid rgb(var(--c-accent)); outline-offset:-2px; }',
  );
});

test("window-control lowering keeps the four native frame tags exact", () => {
  expect(windowControlTag("window-close")).toBe("yore-close");
  expect(windowControlTag("window-minimize")).toBe("yore-minimize");
  expect(windowControlTag("window-maximize")).toBe("yore-maximize");
  expect(windowControlTag("window-collapse")).toBe("yore-collapse");
});

test("window-frame lowering keeps native resize and title tags exact", () => {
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
