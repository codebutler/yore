import { expect, test } from "bun:test";
import { WindowTitle } from "./title.ts";

test("document window title keeps its semantic marker and pointer affordance", () => {
  expect(new WindowTitle().documentTitle().snapshot()).toMatchObject({
    kind: "window-title",
    state: {
      content: { documentTitle: true },
      paint: { cursor: "pointer" },
      interactions: { press: true },
    },
  });
});
