import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { WindowResizeHandle } from "./resize-handle.ts";

test("window resize handle uses the semantic frame kind", () => {
  expect(widgetKernel(new WindowResizeHandle()).snapshot()).toMatchObject({
    kind: "window-resize",
    state: { paint: { ownsTouch: true } },
  });
});
