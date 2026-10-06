import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { VirtualList, type VirtualListOptions } from "./virtual-list.ts";
import type { ReadSignal } from "../../../std/signal.ts";

/** A list whose rows show their keys, answered as they are asked for. */
function listOf(source: ReadSignal<readonly string[]>, opts: VirtualListOptions): VirtualList {
  const list: VirtualList = new VirtualList(opts)
    .bindKeys(source)
    .onRowNeeded(({ key }) => list.setRow(key, new Box().text(key)));
  return list;
}

test("measured virtual rows reserve wrapped height while fixed rows keep their existing geometry", async () => {
  const source = signal<readonly string[]>(["wrapped", "second", "third"]);
  const list = listOf(source, { estimateSize: 20, measureRows: true });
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

  const fixed = listOf(source, { estimateSize: 20 });
  expect(fixed.snapshot().children[0].children[1].state.layout.top).toEqual({
    unit: "px",
    value: 20,
  });
  fixed.dispose();
});

test("measured row shrinkage clamps a scroll position past the new end", async () => {
  const source = signal<readonly string[]>(["a", "b", "c", "d", "e"]);
  const list = listOf(source, { estimateSize: 20, measureRows: true, overscan: 0 });
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "list");
  // A tall viewport mounts every row so each one can be measured before the
  // viewport shrinks to a window that only shows the tail.
  renderer.emit({ type: "resize", id: list.id, width: 100, height: 400 });
  for (const row of list.snapshot().children[0].children) {
    renderer.emit({ type: "resize", id: row.id, width: 100, height: 80 });
  }
  await Bun.sleep(20);
  renderer.emit({ type: "resize", id: list.id, width: 100, height: 40 });
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 360, width: 100, height: 40 });
  expect(list.visibleRange().start).toBe(4);
  renderer.commands.length = 0;
  for (const row of list.snapshot().children[0].children) {
    renderer.emit({ type: "resize", id: row.id, width: 100, height: 20 });
  }
  await Bun.sleep(20);
  // Four rows stay 80px and the tail row shrinks to 20. The old scroll (360)
  // is past the new end (340 - 40).
  const scroll = renderer.commands.find((command) => command.type === "scroll-to");
  expect(scroll).toEqual({ type: "scroll-to", id: list.id, left: 0, top: 300 });
  expect(list.visibleRange().end).toBe(5);
  expect(list.visibleRange().start).toBeLessThan(5);
  mounted.dispose();
});

test("a width change keeps the anchored row when measured heights are dropped", async () => {
  const source = signal<readonly string[]>(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const list = listOf(source, { estimateSize: 20, measureRows: true, overscan: 0 });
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

test("a width change keeps a bottom anchor when estimates undershoot measured rows", async () => {
  const source = signal<readonly string[]>(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const list = listOf(source, { estimateSize: 20, measureRows: true, overscan: 0 });
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "list");
  renderer.emit({ type: "resize", id: list.id, width: 300, height: 400 });
  for (const row of list.snapshot().children[0].children) {
    renderer.emit({ type: "resize", id: row.id, width: 300, height: 80 });
  }
  await Bun.sleep(20);
  renderer.emit({ type: "resize", id: list.id, width: 300, height: 40 });
  list.scrollToIndex(7);
  expect(list.visibleRange().start).toBe(7);
  renderer.emit({ type: "resize", id: list.id, width: 120, height: 40 });
  for (const row of list.snapshot().children[0].children) {
    renderer.emit({ type: "resize", id: row.id, width: 120, height: 80 });
  }
  await Bun.sleep(20);
  expect(list.visibleRange().start).toBe(7);
  mounted.dispose();
});

test("rows are asked for as they come into view; a late answer fills its row; a kept key keeps its widget", () => {
  const asked: string[] = [];
  const list = new VirtualList({ estimateSize: 20, overscan: 0 }).onRowNeeded(({ key }) =>
    asked.push(key),
  );
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "list");
  renderer.emit({ type: "resize", id: list.id, width: 100, height: 40 });
  list.keys(["a", "b", "c", "d", "e"]);
  // Only the rows in view (two, at 20px in a 40px viewport) are asked for.
  expect(asked).toEqual(["a", "b"]);
  // A Wren program answers a moment later: the row was empty until then.
  const row = () => list.snapshot().children[0].children[0];
  expect(row().children.length).toBe(0);
  const a = new Box().text("A");
  list.setRow("a", a);
  expect(row().children[0]?.id).toBe(a.id);
  // New keys that keep "a": its widget stays, nothing is asked again for it.
  list.keys(["a", "b", "x", "y"]);
  expect(asked).toEqual(["a", "b"]);
  expect(a.lifecycle).toBe("mounted");
  // An answer for a row out of view is dropped (disposed).
  const stray = new Box();
  list.setRow("y", stray);
  expect(stray.lifecycle).toBe("disposed");
  mounted.dispose();
});
