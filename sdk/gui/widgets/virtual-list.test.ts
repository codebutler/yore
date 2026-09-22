import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { VirtualList } from "./virtual-list.ts";

test("measured virtual rows reserve wrapped height while fixed rows keep their existing geometry", async () => {
  const source = signal<readonly string[]>(["wrapped", "second", "third"]);
  const list = new VirtualList(source, { estimateSize: 20, measureRows: true }, (value) =>
    new Box().text(value.get()),
  );
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "list");
  const first = list.snapshot().children[0].children[0];
  renderer.emit({ type: "resize", id: first.id, width: 300, height: 60 });
  await Bun.sleep(20);
  const spacer = list.snapshot().children[0];
  expect(spacer.state.layout.height).toEqual({ unit: "px", value: 100 });
  expect(spacer.children[1].state.layout.top).toEqual({ unit: "px", value: 60 });
  expect(spacer.children[0].state.layout.height).toBeUndefined();
  mounted.dispose();

  const fixed = new VirtualList(source, { estimateSize: 20 }, (value) =>
    new Box().text(value.get()),
  );
  expect(fixed.snapshot().children[0].children[1].state.layout.top).toEqual({
    unit: "px",
    value: 20,
  });
  fixed.dispose();
});

test("a width change keeps the anchored row when measured heights are dropped", async () => {
  const source = signal<readonly string[]>(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const list = new VirtualList(
    source,
    { estimateSize: 20, measureRows: true, overscan: 0 },
    (value) => new Box().text(value.get()),
  );
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "list");
  renderer.emit({ type: "resize", id: list.id, width: 300, height: 40 });
  list.scrollToIndex(4);
  renderer.commands.length = 0;
  renderer.emit({ type: "resize", id: list.id, width: 120, height: 40 });
  const scrolled = renderer.commands.filter((command) => command.type === "scroll-to");
  expect(scrolled.at(-1)).toMatchObject({ top: 80 });
  expect(list.visibleRange().start).toBe(4);
  list.scrollToIndex(6);
  const row = list.snapshot().children[0].children[0];
  renderer.emit({ type: "resize", id: row.id, width: 120, height: 60 });
  await Bun.sleep(20);
  expect(list.visibleRange().start).toBe(6);
  mounted.dispose();
});
