import { expect, test } from "bun:test";
import { windowControlTag } from "./dom-renderer.ts";

test("window-control lowering keeps the four native frame tags exact", () => {
  expect(windowControlTag("window-close")).toBe("yore-close");
  expect(windowControlTag("window-minimize")).toBe("yore-minimize");
  expect(windowControlTag("window-maximize")).toBe("yore-maximize");
  expect(windowControlTag("window-collapse")).toBe("yore-collapse");
});
