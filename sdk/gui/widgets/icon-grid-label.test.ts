import { expect, test } from "bun:test";
import { IconGridLabel } from "./icon-grid-label.ts";

test("IconGridLabel carries the editable-name semantic kind", () => {
  expect(new IconGridLabel("Home").snapshot()).toMatchObject({
    kind: "icon-grid-label",
    state: { content: { text: "Home" } },
  });
});
