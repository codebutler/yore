import { expect, test } from "bun:test";
import { WindowTitle } from "./title.ts";

test("a pressable title keeps its semantic marker and pointer affordance", () => {
  expect(new WindowTitle().pressable().snapshot()).toMatchObject({
    kind: "window-title",
    state: {
      content: { documentTitle: true },
      paint: {
        cursor: "pointer",
        states: {
          hover: { background: { token: "accent", opacity: 0.15 } },
          pressed: { background: { token: "accent", opacity: 0.25 } },
        },
      },
      interactions: { press: true },
    },
  });
});
