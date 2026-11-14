// The Repeater's child list (F16 § 6): a replacement queues ONE child-list
// patch, and a selectable list's `selected` marks on the rows follow it —
// never precede it. The kernel's replaceChildren inserts through the
// widget's own insert, and a sync per step ran the selection effect before
// the list's patch was queued, so a renderer met a new row's `selected`
// before the row was mounted (Wrench's Rolodex: a Store row added at run
// time crashed the desktop).

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "../../toolkit.ts";
import { Repeater } from "./repeater.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { effect, root } from "../../../std/signal.ts";

function batchOrder(batch: readonly { type: string; id: number }[]): string[] {
  return batch.map((p) => `${p.type}:${String(p.id)}`);
}

test("a selectable list's row marks come after the child-list patch that mounts the rows", () => {
  const renderer = new RecordingRenderer();
  const list = new Repeater().rowsSelectable(true);
  const first = new Box();
  list.replaceChildren([first]);
  const mounted = widgetKernel(list).mount(renderer, "list");
  mounted.flush();
  renderer.batches.length = 0;
  const second = new Box();
  list.replaceChildren([first, second]);
  mounted.flush();
  const batch = renderer.batches.flat();
  const order = batchOrder(batch);
  const children = order.indexOf(`children:${String(list.id)}`);
  const mark = order.indexOf(`semantics:${String(second.id)}`);
  expect(children).toBeGreaterThanOrEqual(0);
  expect(mark).toBeGreaterThanOrEqual(0);
  expect(children).toBeLessThan(mark);
  // One list patch for the whole replacement, and every row marked.
  expect(order.filter((p) => p === `children:${String(list.id)}`)).toHaveLength(1);
  list.selectedIndex(1);
  mounted.flush();
  expect(widgetKernel(second).state.semantics.selected).toBe(true);
  expect(widgetKernel(first).state.semantics.selected).toBe(false);
});

test("small eager repeaters still navigate their child rows", () => {
  const list = new Repeater().rowsSelectable(true);
  list.replaceChildren([new Box(), new Box()]);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "small-repeater");
  renderer.emit({
    type: "key",
    id: list.id,
    kind: "down",
    key: "ArrowDown",
    code: "ArrowDown",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(list.getSelectedIndex()).toBe(0);
  mounted.dispose();
});

test("large repeaters keep row identity while realizing a small scroll window", () => {
  const rows = Array.from({ length: 1000 }, () => new Box().h(24));
  const list = new Repeater().h(200).scrollY().rowsSelectable(true);
  list.replaceChildren(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "virtual-repeater");
  const spacer = list.childNodes[0];
  expect(spacer.childNodes.length).toBeLessThan(30);
  list.selectedIndex(800);
  expect(list.getSelectedIndex()).toBe(800);
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 800 * 24, width: 320, height: 200 });
  expect(spacer.childNodes.length).toBeLessThan(30);
  expect(rows[800].lifecycle).toBe("mounted");
  expect(widgetKernel(rows[800]).state.semantics.selected).toBe(true);
  list.remove(rows[5]);
  expect(list.getSelectedIndex()).toBe(799);
  mounted.dispose();
});

test("a horizontal repeater windows along its scrolling axis", () => {
  const rows = Array.from({ length: 1000 }, () => new Box().w(24));
  const list = new Repeater().direction("row").w(200).h(40);
  list.replaceChildren(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "horizontal-repeater");
  renderer.emit({ type: "scroll", id: list.id, left: 800 * 24, top: 0, width: 200, height: 40 });
  expect(rows[800].lifecycle).toBe("mounted");
  expect(list.childNodes[0].childNodes.length).toBeLessThan(30);
  mounted.dispose();
});

test("virtual repeaters retain gap, padding, and measured row offsets", () => {
  const rows = Array.from({ length: 1000 }, () => new Box().h(24));
  const list = new Repeater().h(200).scrollY().gap(4).padY(10);
  list.replaceChildren(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "spaced-repeater");
  const spacer = list.childNodes[0];
  expect(widgetKernel(list).state.layout.paddingTop).toBe(10);
  expect(widgetKernel(list).state.layout.paddingBottom).toBe(10);
  expect(widgetKernel(spacer).state.layout.height).toEqual({ unit: "px", value: 27_996 });
  expect(widgetKernel(spacer.childNodes[1]).state.layout.top).toEqual({ unit: "px", value: 28 });
  renderer.emit({ type: "resize", id: spacer.childNodes[0].id, width: 200, height: 40 });
  expect(widgetKernel(spacer).state.layout.height).toEqual({ unit: "px", value: 28_012 });
  renderer.emit({
    type: "scroll",
    id: list.id,
    left: 0,
    top: 900 * 28 + 16,
    width: 200,
    height: 200,
  });
  expect(rows[900].lifecycle).toBe("mounted");
  mounted.dispose();
});

test("data-backed repeaters build a bounded window and release rows on long scroll", () => {
  const made: Box[] = [];
  const list = new Repeater().h(200).scrollY().gap(4).padY(10).rowsSelectable(true);
  list.data(
    Array.from({ length: 100_000 }, (_, index) => index),
    () => {
      const row = new Box().h(24);
      made.push(row);
      return row;
    },
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "on-request-repeater");
  const first = made[0];
  expect(made.length).toBeLessThan(30);
  list.selectedIndex(90_000);
  renderer.emit({
    type: "scroll",
    id: list.id,
    left: 0,
    top: 90_000 * 28,
    width: 320,
    height: 200,
  });
  expect(list.getSelectedIndex()).toBe(90_000);
  expect(first.lifecycle).toBe("disposed");
  expect(made.length).toBeLessThan(60);
  expect(list.childNodes[0].childNodes.length).toBeLessThan(30);
  mounted.dispose();
});

test("data-backed repeaters keep overlapping rows through 200 one-row scrolls", () => {
  const made: Box[] = [];
  const list = new Repeater().h(200).scrollY().gap(4);
  list.data(
    Array.from({ length: 100_000 }, (_, index) => index),
    () => {
      const row = new Box().h(24);
      made.push(row);
      return row;
    },
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(list).mount(renderer, "sustained-repeater");
  renderer.emit({ type: "resize", id: list.id, width: 320, height: 200 });
  const firstWindow = made.length;
  const retained = list.childNodes[0].childNodes[5];
  let maxPerStep = 0;
  for (let step = 1; step <= 200; step++) {
    const before = made.length;
    renderer.emit({
      type: "scroll",
      id: list.id,
      left: 0,
      top: step * 28,
      width: 320,
      height: 2_800_000,
    });
    maxPerStep = Math.max(maxPerStep, made.length - before);
    if (step === 1) expect(list.childNodes[0].childNodes).toContain(retained);
  }
  expect(maxPerStep).toBeLessThanOrEqual(2);
  expect(made.length).toBeLessThan(firstWindow + 400);
  mounted.dispose();
});

test("changing the rows inside an effect does not make the effect depend on them", () => {
  // Wrench's designer builds a placed UserControl's image inside an effect:
  // a Repeater on it, whose template child was appended there, read its rows
  // (tracked), and the next change to them (the image mounting) ran the
  // effect again, which built a new Repeater, and so on until the stack ran
  // out.
  let runs = 0;
  const lists: Repeater[] = [];
  const stop = root((dispose) => {
    effect(() => {
      runs++;
      if (runs > 5) return;
      const list = new Repeater().rowsSelectable(true);
      const first = new Box();
      list.append(first);
      list.insert(new Box(), 0);
      list.selectedIndex(1);
      list.remove(first);
      list.replaceChildren([new Box()]);
      lists.push(list);
    });
    return dispose;
  });
  // Later changes to the rows, outside the effect (each its own flush).
  const list = lists[0];
  list.append(new Box());
  list.replaceChildren([new Box(), new Box()]);
  list.selectedIndex(1);
  list.remove(list.getRows()[1]);
  stop();
  expect(runs).toBe(1);
});
