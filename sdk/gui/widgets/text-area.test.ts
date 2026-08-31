import { expect, test } from "bun:test";
import { RTextArea } from "./text-area.ts";

test("text area retains bounded auto-grow policy as renderer state", () => {
  expect(new RTextArea().rows(1).autoGrow(5).snapshot()).toMatchObject({
    kind: "text-area",
    state: { control: { rows: 1, autoGrowRows: 5 } },
  });
});
