import { expect, test } from "bun:test";
import { WindowTitle } from "./title.ts";

test("document window title keeps its semantic marker and blocks frame dragging", () => {
  expect(new WindowTitle().documentTitle().snapshot()).toMatchObject({
    kind: "window-title",
    state: {
      content: { documentTitle: true },
      interactions: { dragBlock: true },
    },
  });
});
