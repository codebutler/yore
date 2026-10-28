import { expect, test } from "bun:test";
import { WindowTitle } from "./title.ts";

test("a pressable title keeps its semantic marker and pointer affordance", () => {
  const title = new WindowTitle().pressable().snapshot();
  expect(title).toMatchObject({
    kind: "window-title",
    state: {
      content: { documentTitle: true },
      paint: { cursor: "pointer" },
      interactions: { press: true },
    },
  });
  expect(title.state.paint.states).toBeUndefined();
});
