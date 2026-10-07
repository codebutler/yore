// The Repeater's child list (F16 § 6): a replacement queues ONE child-list
// patch, and a selectable list's `selected` marks on the rows follow it —
// never precede it. The kernel's replaceChildren inserts through the
// widget's own insert, and a sync per step ran the selection effect before
// the list's patch was queued, so a renderer met a new row's `selected`
// before the row was mounted (Wrench's Rolodex: a Store row added at run
// time crashed the desktop).

import { expect, test } from "bun:test";
import { Box } from "../../toolkit.ts";
import { Repeater } from "./repeater.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

function batchOrder(batch: readonly { type: string; id: number }[]): string[] {
  return batch.map((p) => `${p.type}:${p.id}`);
}

test("a selectable list's row marks come after the child-list patch that mounts the rows", () => {
  const renderer = new RecordingRenderer();
  const list = new Repeater().rowsSelectable(true);
  const first = new Box();
  list.replaceChildren([first]);
  const mounted = list.mount(renderer, "list");
  mounted.flush();
  renderer.batches.length = 0;
  const second = new Box();
  list.replaceChildren([first, second]);
  mounted.flush();
  const batch = renderer.batches.flat();
  const order = batchOrder(batch);
  const children = order.indexOf(`children:${list.id}`);
  const mark = order.indexOf(`semantics:${second.id}`);
  expect(children).toBeGreaterThanOrEqual(0);
  expect(mark).toBeGreaterThanOrEqual(0);
  expect(children).toBeLessThan(mark);
  // One list patch for the whole replacement, and every row marked.
  expect(order.filter((p) => p === `children:${list.id}`)).toHaveLength(1);
  list.selectedIndex(1);
  mounted.flush();
  expect(second.state.semantics.selected).toBe(true);
  expect(first.state.semantics.selected).toBe(false);
});
