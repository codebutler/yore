import { expect, test } from "bun:test";
import { scrollbarWidthStyleValue, windowControlTag, windowFrameTag } from "./dom-renderer.ts";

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
