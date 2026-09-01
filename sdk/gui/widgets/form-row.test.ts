import { expect, test } from "bun:test";
import { RInput } from "./input.ts";
import { RFormRow } from "./form-row.ts";

test("FormRow composes a semantic label and retained controls", () => {
  const input = new RInput();
  const row = new RFormRow("Name", input, {
    labelWidth: 96,
    gap: 6,
    align: "start",
  });

  expect(row.childNodes).toEqual([row.labelWidget, input]);
  expect(row.state.layout).toMatchObject({ mode: "row", align: "start", gap: 6 });
  expect(row.labelWidget.state.content.text).toBe("Name");
  expect(row.labelWidget.state.layout.width).toEqual({ unit: "px", value: 96 });
  expect(row.labelWidget.state.paint.typography?.align).toBe("right");
});

test("FormRow supports natural labels, between alignment, and multiple controls", () => {
  const first = new RInput();
  const second = new RInput();
  const row = new RFormRow("Range", [first, second], {
    labelWidth: "auto",
    labelAlign: "left",
    justify: "between",
  });

  expect(row.childNodes).toEqual([row.labelWidget, first, second]);
  expect(row.state.layout.justify).toBe("between");
  expect(row.labelWidget.state.layout.width).toEqual({ unit: "auto" });
  expect(row.labelWidget.state.paint.typography?.align).toBe("left");
});
