import { expect, test } from "bun:test";
import { WidgetNode } from "../gui/widget-kernel.ts";
import { mountWidget, registerWidgetMount } from "./widget-mount.ts";

test("widget mounting delegates to the renderer and returns its disposer", () => {
  const root = new WidgetNode("surface");
  let mounted = 0;
  let disposed = 0;
  registerWidgetMount((candidate) => {
    expect(candidate).toBe(root);
    mounted++;
    return () => disposed++;
  });

  const dispose = mountWidget(root);
  expect(mounted).toBe(1);
  expect(disposed).toBe(0);
  dispose();
  expect(disposed).toBe(1);

  registerWidgetMount(() => () => {});
});
