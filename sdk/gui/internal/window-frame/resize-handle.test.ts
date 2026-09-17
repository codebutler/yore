import { expect, test } from "bun:test";
import { WindowResizeHandle } from "./resize-handle.ts";

test("window resize handle uses the semantic frame kind", () => {
  expect(new WindowResizeHandle().snapshot()).toMatchObject({
    kind: "window-resize",
    state: { paint: { touchAction: "none" } },
  });
});
