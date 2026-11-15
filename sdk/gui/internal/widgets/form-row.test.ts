import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Input } from "./input.ts";
import { FormRow } from "./form-row.ts";

test("FormRow composes a semantic label and retained controls", () => {
  const input = new Input();
  const row = new FormRow("Name", input, {
    labelWidth: 96,
    gap: 6,
    align: "start",
  });

  expect(row.childNodes).toEqual([row.labelWidget, input]);
  expect(widgetKernel(row).state.layout).toMatchObject({ mode: "row", align: "start", gap: 6 });
  expect(widgetKernel(row.labelWidget).state.content.text).toBe("Name");
  expect(widgetKernel(row.labelWidget).state.layout.width).toEqual({ unit: "px", value: 96 });
  expect(widgetKernel(row.labelWidget).state.paint.typography?.align).toBe("right");
});

test("FormRow supports natural labels, between alignment, and multiple controls", () => {
  const first = new Input();
  const second = new Input();
  const row = new FormRow("Range", [first, second], {
    labelWidth: "auto",
    labelAlign: "left",
    justify: "between",
  });

  expect(row.childNodes).toEqual([row.labelWidget, first, second]);
  expect(widgetKernel(row).state.layout.justify).toBe("between");
  expect(widgetKernel(row.labelWidget).state.layout.width).toEqual({ unit: "auto" });
  expect(widgetKernel(row.labelWidget).state.paint.typography?.align).toBe("left");
});
