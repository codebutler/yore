import { expect, test } from "bun:test";
import { WidgetNode } from "../gui/widget-kernel.ts";
import { mountWidget, registerWidgetMount } from "./widget-mount.ts";

test("widget mounting delegates to the renderer and returns its disposer", () => {
  const root = new WidgetNode("surface");
  let mounted = 0;
  let disposed = 0;
  const restore = registerWidgetMount((candidate) => {
    expect(candidate).toBe(root);
    mounted++;
    return () => disposed++;
  });

  try {
    const dispose = mountWidget(root);
    expect(mounted).toBe(1);
    expect(disposed).toBe(0);
    dispose();
    expect(disposed).toBe(1);
  } finally {
    restore();
  }
});

test("widget mount registration restores the previous implementation", () => {
  const calls: string[] = [];
  const restoreOuter = registerWidgetMount(() => {
    calls.push("outer");
    return () => {};
  });
  const restoreInner = registerWidgetMount(() => {
    calls.push("inner");
    return () => {};
  });

  try {
    mountWidget(new WidgetNode("surface"))();
    restoreInner();
    mountWidget(new WidgetNode("surface"))();
    expect(calls).toEqual(["inner", "outer"]);
  } finally {
    restoreInner();
    restoreOuter();
  }
});
