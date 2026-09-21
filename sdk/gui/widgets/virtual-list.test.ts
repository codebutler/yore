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
