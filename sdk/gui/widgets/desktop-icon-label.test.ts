import { expect, test } from "bun:test";
import { RDesktopIconLabel } from "./desktop-icon-label.ts";

test("desktop icon labels retain their system geometry and rename role", () => {
  expect(new RDesktopIconLabel("Yore Computer").snapshot()).toMatchObject({
    kind: "desktop-icon-label",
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
