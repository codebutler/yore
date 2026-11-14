import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { WindowTitleBar } from "./title-bar.ts";

test("titlebar drag cursor is grab unless the frame opts out", () => {
  expect(widgetKernel(new WindowTitleBar()).snapshot().state.paint).toMatchObject({
    cursor: "grab",
    ownsTouch: true,
    states: { pressed: { cursor: "grabbing" } },
  });
  expect(widgetKernel(new WindowTitleBar({ drag: false })).snapshot().state.paint).toMatchObject({
    cursor: "default",
    ownsTouch: true,
  });
});
