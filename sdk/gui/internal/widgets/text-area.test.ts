import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { TextArea } from "./text-area.ts";

test("text area retains bounded auto-grow policy as renderer state", () => {
  expect(widgetKernel(new TextArea().rows(1).autoGrow(5)).snapshot()).toMatchObject({
    kind: "text-area",
    state: { control: { rows: 1, autoGrowRows: 5 } },
  });
});
