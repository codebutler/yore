import { TestWidgetNode } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Radio } from "./radio.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("authored radio selection normalizes its group without a change event", () => {
  const renderer = new RecordingRenderer();
  const first = new Radio(true).group("g");
  const second = new Radio(false).group("g");
  let changes = 0;
  first.onChange(() => {
    changes++;
  });
  second.onChange(() => {
    changes++;
  });
  const mounted = new TestWidgetNode("column").append(first).append(second).mount(renderer, null);
  try {
    second.checked(true);
    expect(first.isChecked()).toBe(false);
    expect(widgetKernel(first).state.semantics.checked).toBe(false);
    expect(second.isChecked()).toBe(true);
    expect(widgetKernel(second).state.semantics.checked).toBe(true);
    expect(changes).toBe(0);
  } finally {
    mounted.dispose();
  }
});
