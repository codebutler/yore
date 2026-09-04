import { expect, test } from "bun:test";
import { windowControlTag, windowFrameTag } from "./dom-renderer.ts";

test("window-control lowering keeps the four native frame tags exact", () => {
  expect(windowControlTag("window-close")).toBe("yore-close");
  expect(windowControlTag("window-minimize")).toBe("yore-minimize");
  expect(windowControlTag("window-maximize")).toBe("yore-maximize");
  expect(windowControlTag("window-collapse")).toBe("yore-collapse");
});

test("window-frame lowering keeps the native resize tag exact", () => {
  expect(windowFrameTag("window-resize")).toBe("yore-resize");
});
