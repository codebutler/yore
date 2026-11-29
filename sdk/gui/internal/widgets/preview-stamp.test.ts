import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { PreviewStamp } from "./preview-stamp.ts";

test("PreviewStamp is a desktop-layer surface with its watermark and placement", () => {
  expect(widgetKernel(new PreviewStamp("PR Preview #950")).snapshot()).toMatchObject({
    kind: "surface",
    state: {
      layout: {
        position: "fixed",
        left: { unit: "px", value: 14 },
        bottom: { unit: "px", value: 46 },
      },
      content: { text: "PR Preview #950", surface: { shadow: false, layer: "desktop" } },
    },
  });
});
