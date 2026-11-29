import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { ScreensaverBackdrop } from "./screensaver-backdrop.ts";

test("ScreensaverBackdrop is a black sheet over the desktop that fades in while active", () => {
  const backdrop = new ScreensaverBackdrop();
  expect(widgetKernel(backdrop).snapshot()).toMatchObject({
    kind: "box",
    state: {
      layout: { position: "fixed", zIndex: Z_LAYERS.saver },
      paint: {
        background: { rgb: [0, 0, 0], opacity: 1 },
        opacity: 0,
        pointerEvents: "none",
        motion: { properties: ["opacity"], durationMs: 200, easing: "ease" },
      },
    },
  });
  expect(widgetKernel(backdrop.showing(true)).snapshot().state.paint).toMatchObject({
    opacity: 1,
    pointerEvents: "auto",
  });
});
