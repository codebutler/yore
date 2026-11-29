import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { DesktopIconLabel } from "./desktop-icon-label.ts";

test("desktop icon labels retain their system geometry and rename role", () => {
  expect(widgetKernel(new DesktopIconLabel("Yore Computer")).snapshot()).toMatchObject({
    kind: "box",
    state: {
      layout: { maxWidth: { unit: "px", value: 88 } },
      paint: {
        typography: {
          align: "center",
          lineHeight: 1.1,
          wordBreak: "break-word",
        },
      },
      content: { text: "Yore Computer" },
    },
  });
});
