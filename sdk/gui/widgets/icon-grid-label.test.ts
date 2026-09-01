import { expect, test } from "bun:test";
import { RIconGridLabel } from "./icon-grid-label.ts";

test("IconGridLabel carries the editable-name semantic kind", () => {
  expect(new RIconGridLabel("Home").snapshot()).toMatchObject({
    kind: "icon-grid-label",
    state: { content: { text: "Home" } },
  });
});
