// The Repeater's child list (F16 § 6): a replacement queues ONE child-list
// patch, and a selectable list's `selected` marks on the rows follow it —
// never precede it. The kernel's replaceChildren inserts through the
// widget's own insert, and a sync per step ran the selection effect before
// the list's patch was queued, so a renderer met a new row's `selected`
// before the row was mounted (Wrench's Rolodex: a Store row added at run
// time crashed the desktop).

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, setSystemTime, test } from "bun:test";
import { Box, Text } from "../../toolkit.ts";
import { Repeater } from "./repeater.ts";
import type { RepeaterRow } from "./repeater-row.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { effect, root } from "../../../std/signal.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";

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

test("rows on request: the program fills the rows in view and gets each back as it leaves", () => {
  const needed: number[] = [];
  const released: RepeaterRow[] = [];
  const list = new Repeater().h(200).scrollY().rowsSelectable(true);
  list.estimatedRowSize(20);
  list.onRowNeeded(({ index, row }) => {
    needed.push(index);
    row.child(new Box().h(20));
  });
  list.onRowReleased(({ row }) => {
    released.push(row);
    row.dispose();
  });
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "rows-on-request");
  list.rowCount(5000);
  renderer.emit({ type: "resize", id: list.id, width: 320, height: 200 });
  expect(list.getRowCount()).toBe(5000);
  // Only the rows near the view are asked for.
  expect(needed.length).toBeLessThan(30);
  expect(Math.max(...needed)).toBeLessThan(30);
  const first = requiredFixtureValue(
    requiredFixtureValue(
      requiredFixtureValue(list.childNodes[0], "repeater fixture list child").childNodes[0],
      "repeater fixture row host",
    ).childNodes[0],
    "first requested repeater row",
  );
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 4000 * 20, width: 320, height: 200 });
  // The first row went back to the program, which disposed it.
  expect(released).toContain(first);
  expect(first.lifecycle).toBe("disposed");
  expect(needed).toContain(4000);
  // A smaller count keeps the rows still in range; the pick past it clears.
  list.selectedIndex(4002);
  const askedBefore = needed.length;
  list.rowCount(4005);
  expect(needed.length).toBe(askedBefore);
  expect(list.getSelectedIndex()).toBe(4002);
  list.rowCount(10);
  expect(list.getSelectedIndex()).toBe(null);
  mounted.dispose();
  // Rows the program never took back go with the list.
  expect(released.every((row) => row.lifecycle === "disposed")).toBe(true);
});

test("rows on request: the empty note follows the count, and the list keeps its size to scroll", () => {
  const list = new Repeater().h(100).empty("Nothing here");
  list.onRowNeeded(({ row }) => void row.child(new Box().h(24)));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "rows-on-request-note");
  const note = () => list.childNodes.find((n) => n !== list.childNodes[0]) as Box;
  list.rowCount(0);
  expect(note().isVisible()).toBe(true);
  list.rowCount(4000);
  // The note set before any row was asked for hides once there are rows.
  expect(note().isVisible()).toBe(false);
  // The list scrolls itself, and its spacer keeps the whole list's height
  // (a flex item that shrank to the view would leave nothing to scroll).
  expect(list.state.layout.overflowY).toBe("auto");
  const spacer = list.childNodes[0] as Box;
  expect(spacer.state.layout.height).toEqual({ unit: "px", value: 4000 * 24 });
  expect(spacer.state.layout.shrink).toBe(0);
  mounted.dispose();
});

test("rows on request a program has not taken back are disposed with the list", () => {
  const rows: RepeaterRow[] = [];
  const list = new Repeater().h(100).scrollY();
  list.onRowNeeded(({ row }) => void rows.push(row));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "rows-on-request-dispose");
  list.rowCount(1000);
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 500 * 24, width: 320, height: 100 });
  mounted.dispose();
  list.dispose();
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((row) => row.lifecycle === "disposed")).toBe(true);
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
  list.remove(list.getRowWidgets()[1]);
  stop();
  expect(runs).toBe(1);
});

// A selectable list subscribes to presses itself, so the renderer reports a
// press on the LIST (the nearest widget with a press handler), never on the
// row inside it; the row is the one the pointer went down on. Telnet's
// Favorites never opened on a double-click: the press named the list, which
// is no row.
test("a double-click activates the row the pointer went down on, though the press names the list", () => {
  const rows = [new Box().h(24), new Box().h(24), new Box().h(24)];
  const list = new Repeater().rowsSelectable(true);
  list.replaceChildren(rows);
  const activated: number[] = [];
  list.onItemActivate((index) => activated.push(index));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "activate-repeater");
  const bounds = { left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 };
  const modifiers = { ctrl: false, meta: false, shift: false, alt: false };
  const click = (clickCount: number) => {
    for (const phase of ["down", "up"] as const)
      renderer.emit({
        type: "pointer",
        id: requiredFixtureValue(rows[1], "second requested repeater row").id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "down" ? 1 : 0,
        clientX: 10,
        clientY: 30,
        pressure: 0.5,
        bounds,
        modifiers,
      });
    renderer.emit({
      type: "press",
      id: list.id,
      button: 0,
      clientX: 10,
      clientY: 30,
      clickCount,
      bounds,
      modifiers,
    });
  };
  click(1);
  expect(list.getSelectedIndex()).toBe(1);
  expect(activated).toEqual([]);
  click(2);
  expect(activated).toEqual([1]);
  mounted.dispose();
});

// Rows on request by key: a row stands for its key, not its place, so the
// program's items can move (an insert above, a re-sort) without the rows
// near the view being built again, and the pick stays on its item.

function keyedList(height = 200) {
  const needed: { key: string | number; index: number; row: RepeaterRow }[] = [];
  const released: { key: string | number; index: number; row: RepeaterRow }[] = [];
  const list = new Repeater().h(height).scrollY().rowsSelectable(true);
  list.onRowNeeded((request) => {
    needed.push({ key: request.key, index: request.index, row: request.row });
    request.row.child(new Box().h(24));
  });
  list.onRowReleased((request) => {
    released.push({ key: request.key, index: request.index, row: request.row });
    request.row.dispose();
  });
  return { list, needed, released };
}

test("rowKeys moves a realized row to its new place instead of rebuilding it", () => {
  const { list, needed, released } = keyedList();
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "keyed-move");
  list.rowKeys(["a", "b", "c", "d", "e"]);
  expect(needed.map((n) => n.key)).toEqual(["a", "b", "c", "d", "e"]);
  expect(needed.map((n) => n.index)).toEqual([0, 1, 2, 3, 4]);
  const rowA = needed[0].row;
  list.rowKeys(["x", "a", "b", "c", "d", "e"]);
  expect(needed).toHaveLength(6);
  expect(needed[5].key).toBe("x");
  expect(needed[5].index).toBe(0);
  expect(released).toEqual([]);
  expect(list.getRowCount()).toBe(6);
  expect(list.getRowKeys()).toEqual(["x", "a", "b", "c", "d", "e"]);
  const rows = list.getRowWidgets();
  expect(rows[1]).toBe(rowA);
  expect(rowA.lifecycle).toBe("mounted");
  // Its frame moved down one row.
  expect(
    requiredFixtureValue(rowA.parent, "repeater.test.ts:389: expected rowA.parent").state.layout
      .top,
  ).toEqual({ unit: "px", value: 24 });
  // A key that left gives its row back.
  list.rowKeys(["x", "a", "c", "d", "e"]);
  expect(released.map((r) => r.key)).toEqual(["b"]);
  expect(needed).toHaveLength(6);
  mounted.dispose();
});

test("spliceRowKeys changes the keys in one place as rowKeys with the whole list would", () => {
  const { list, needed, released } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "keyed-splice");
  list.rowKeys(["a", "b", "c"]);
  const rowB = needed[1].row;
  list.selectedKey("c");
  // An append: only the new key's row is asked for.
  list.spliceRowKeys(3, 0, ["d"], 3);
  expect(list.getRowKeys()).toEqual(["a", "b", "c", "d"]);
  expect(needed.map((n) => [n.key, n.index])).toEqual([
    ["a", 0],
    ["b", 1],
    ["c", 2],
    ["d", 3],
  ]);
  // An insert above: the rows after it move, and the pick follows its key.
  list.spliceRowKeys(1, 0, ["x"], 4);
  expect(list.getRowKeys()).toEqual(["a", "x", "b", "c", "d"]);
  expect(list.getRowWidgets()[2]).toBe(rowB);
  expect(list.getSelectedIndex()).toBe(3);
  expect(list.getSelectedKey()).toBe("c");
  // A removal gives its rows back; the picked key going clears the pick.
  list.spliceRowKeys(2, 2, [], 5);
  expect(list.getRowKeys()).toEqual(["a", "x", "d"]);
  expect(released.map((r) => r.key)).toEqual(["b", "c"]);
  expect(list.getSelectedKey()).toBe(null);
  // A key given twice, or a place the keys lack, is refused and changes nothing.
  expect(() => list.spliceRowKeys(0, 0, ["d"], 3)).toThrow(
    /Repeater\.spliceRowKeys: the key "d" is given twice/,
  );
  expect(() => list.spliceRowKeys(2, 2, [], 3)).toThrow(RangeError);
  // A key that goes and comes back in the same place is no duplicate.
  list.spliceRowKeys(0, 1, ["a"], 3);
  expect(list.getRowKeys()).toEqual(["a", "x", "d"]);
  mounted.dispose();
});

test("spliceRowKeys refuses a list whose keys changed since the caller gave them", () => {
  // The caller last gave three keys; someone else gave two since. A blind
  // splice would put the new key in the wrong place (or past the end).
  const { list } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "keyed-splice-drift");
  list.rowKeys(["a", "b", "c"]);
  list.rowKeys(["x", "y"]);
  expect(() => list.spliceRowKeys(3, 0, ["d"], 3)).toThrow(
    "Repeater.spliceRowKeys: the caller expected 3 rows, but the list has 2",
  );
  expect(list.getRowKeys()).toEqual(["x", "y"]);
  list.spliceRowKeys(2, 0, ["d"], 2);
  expect(list.getRowKeys()).toEqual(["x", "y", "d"]);
  mounted.dispose();
});

test("spliceRowKeys needs keys to splice into", () => {
  const { list } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "keyed-splice-none");
  expect(() => list.spliceRowKeys(0, 0, ["a"], 0)).toThrow(/no keys yet/);
  list.rowCount(2);
  expect(() => list.spliceRowKeys(0, 0, ["a"], 2)).toThrow(/no keys yet/);
  mounted.dispose();
});

test("rowCount's rows carry their index as their key", () => {
  const { list, needed } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "unkeyed-key");
  list.rowCount(3);
  expect(needed.map((n) => n.key)).toEqual([0, 1, 2]);
  expect(list.getRowKeys()).toEqual([0, 1, 2]);
  list.selectedIndex(1);
  expect(list.getSelectedKey()).toBe(1);
  mounted.dispose();
});

test("the pick follows its key and drops when the key leaves", () => {
  const { list } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "keyed-pick");
  const changes: (number | null)[] = [];
  list.onSelectionChange((index) => changes.push(index));
  list.rowKeys(["a", "b", "c"]);
  list.selectedKey("c");
  expect(list.getSelectedIndex()).toBe(2);
  expect(list.getSelectedKey()).toBe("c");
  list.rowKeys(["c", "a"]);
  expect(list.getSelectedIndex()).toBe(0);
  expect(list.getSelectedKey()).toBe("c");
  // The picked row is the one marked selected, at its new place.
  const marked = list.getRowWidgets().filter((row) => row.state.semantics.selected === true);
  expect(marked).toEqual([list.getRowWidgets()[0]]);
  list.rowKeys(["a"]);
  expect(list.getSelectedKey()).toBe(null);
  expect(list.getSelectedIndex()).toBe(null);
  expect(changes).toEqual([null]);
  // selectedIndex picks the key at that place.
  list.rowKeys(["a", "b"]);
  list.selectedIndex(1);
  expect(list.getSelectedKey()).toBe("b");
  mounted.dispose();
});

test("a pick whose key no row has yet waits for it", () => {
  const { list } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "keyed-waiting-pick");
  const changes: (number | null)[] = [];
  list.onSelectionChange((index) => changes.push(index));
  // Picked before there are any rows.
  list.selectedKey("b");
  expect(list.getSelectedKey()).toBe("b");
  expect(list.getSelectedIndex()).toBe(null);
  list.rowKeys(["a", "b"]);
  expect(list.getSelectedIndex()).toBe(1);
  expect(list.getRowWidgets()[1].state.semantics.selected).toBe(true);
  // Picked before its row arrives; keys without it clear it, unreported.
  list.selectedKey("z");
  expect(list.getSelectedIndex()).toBe(null);
  list.rowKeys(["a", "b", "c"]);
  expect(list.getSelectedKey()).toBe(null);
  expect(changes).toEqual([]);
  mounted.dispose();
});

test("selectedIndex refuses a place the list does not have, and keeps its pick", () => {
  // A place names a row that is there; a pick made before its row arrives
  // is selectedKey's. Wrench warns about a stored index this refuses.
  const { list } = keyedList();
  const mounted = list.mount(new RecordingRenderer(), "index-refused");
  // No rows yet: no place at all.
  expect(() => list.selectedIndex(0)).toThrow(RangeError);
  expect(() => list.selectedIndex(7)).toThrow(/7.*0 rows/);
  list.rowKeys(["a", "b"]);
  list.selectedIndex(1);
  for (const bad of [2, -1, 0.5, Number.NaN])
    expect(() => list.selectedIndex(bad)).toThrow(RangeError);
  expect(list.getSelectedKey()).toBe("b");
  // null clears; a count's places and rows of its own are refused alike.
  list.selectedIndex(null);
  expect(list.getSelectedIndex()).toBe(null);
  list.rowCount(3);
  expect(() => list.selectedIndex(3)).toThrow(/3.*3 rows/);
  list.selectedIndex(2);
  expect(list.getSelectedIndex()).toBe(2);
  mounted.dispose();
  const own = new Repeater().rowsSelectable(true).children([new Box(), new Box()]);
  expect(() => own.selectedIndex(2)).toThrow(RangeError);
  own.selectedIndex(1);
  expect(own.getSelectedIndex()).toBe(1);
});

test("a double-click activates the keyed row it went down on, after the rows moved", () => {
  const { list, needed } = keyedList();
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "keyed-activate");
  list.rowKeys(["a", "b", "c"]);
  // Picking a row moves it to the top (a most-recent-first list).
  list.onSelectionChange(() => {
    const key = list.getSelectedKey();
    if (key !== null && key !== list.getRowKeys()[0])
      list.rowKeys([key, ...list.getRowKeys().filter((k) => k !== key)]);
  });
  const activated: number[] = [];
  list.onItemActivate((index) => activated.push(index));
  const rowB = requiredFixtureValue(
    needed.find((n) => n.key === "b"),
    'repeater.test.ts:495: expected needed.find((n) => n.key === "b")',
  ).row;
  const bounds = { left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 };
  const modifiers = { ctrl: false, meta: false, shift: false, alt: false };
  for (const phase of ["down", "up"] as const)
    renderer.emit({
      type: "pointer",
      id: rowB.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "down" ? 1 : 0,
      clientX: 10,
      clientY: 30,
      pressure: 0.5,
      bounds,
      modifiers,
    });
  expect(list.getRowKeys()).toEqual(["b", "a", "c"]);
  renderer.emit({
    type: "press",
    id: list.id,
    button: 0,
    clientX: 10,
    clientY: 30,
    clickCount: 2,
    bounds,
    modifiers,
  });
  expect(activated).toEqual([0]);
  mounted.dispose();
});

test("a pick outside the window follows its key", () => {
  const { list, needed, released } = keyedList(200);
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "keyed-far-pick");
  const keys = Array.from({ length: 5000 }, (_, i) => `k${String(i)}`);
  list.rowKeys(keys);
  renderer.emit({ type: "resize", id: list.id, width: 320, height: 200 });
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 4000 * 24, width: 320, height: 200 });
  list.selectedKey("k4000");
  expect(list.getSelectedIndex()).toBe(4000);
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 0, width: 320, height: 200 });
  list.rowKeys([...keys].reverse());
  expect(list.getSelectedIndex()).toBe(999);
  expect(list.getSelectedKey()).toBe("k4000");
  // No row stands for it: the window is at the top.
  const live = new Set(needed.map((n) => n.row));
  for (const r of released) live.delete(r.row);
  const liveKeys = needed.filter((n) => live.has(n.row)).map((n) => n.key);
  expect(liveKeys).not.toContain("k4000");
  expect(list.getRowWidgets().length).toBeLessThan(30);
  mounted.dispose();
});

test("a moved row keeps its measured size", () => {
  const { list } = keyedList();
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "keyed-measure");
  list.rowKeys(["a", "b", "c"]);
  const frameOf = (index: number) =>
    requiredFixtureValue(
      list.getRowWidgets()[index].parent,
      "repeater.test.ts:557: expected list.getRowWidgets()[index]!.parent",
    );
  renderer.emit({ type: "resize", id: frameOf(0).id, width: 200, height: 40 });
  expect(frameOf(1).state.layout.top).toEqual({ unit: "px", value: 40 });
  list.rowKeys(["x", "a", "b", "c"]);
  // x (estimated 24), then a (measured 40).
  expect(frameOf(1).state.layout.top).toEqual({ unit: "px", value: 24 });
  expect(frameOf(2).state.layout.top).toEqual({ unit: "px", value: 64 });
  mounted.dispose();
});

test("a row the program has not filled yet is not measured", () => {
  // A Wren program fills its rows a turn later: an empty row is only its
  // padding (a ListView row's 12px), and measuring it would place every
  // row after it too high until it is shown again (a fast scroll through
  // Tasks' 5,000 rows ran twice as far as the wheel moved).
  const rows: RepeaterRow[] = [];
  const list = new Repeater().h(200).scrollY().rowsSelectable(true);
  list.onRowNeeded((request) => {
    rows.push(request.row);
  });
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "unfilled-measure");
  list.rowKeys(["a", "b", "c"]);
  const frameOf = (index: number) =>
    requiredFixtureValue(list.getRowWidgets()[index].parent, "expected a row's frame");
  renderer.emit({ type: "resize", id: frameOf(0).id, width: 200, height: 12 });
  expect(frameOf(1).state.layout.top).toEqual({ unit: "px", value: 24 });
  requiredFixtureValue(rows[0], "expected row a").child(new Box().h(40));
  renderer.emit({ type: "resize", id: frameOf(0).id, width: 200, height: 40 });
  expect(frameOf(1).state.layout.top).toEqual({ unit: "px", value: 40 });
  mounted.dispose();
});

test("rowKeys refuses a key given twice", () => {
  const { list } = keyedList();
  expect(() => list.rowKeys(["a", "b", "a"])).toThrow(/"a"/);
});

test("a row that leaves the view after its key moved is released where its key is now", () => {
  const { list, released } = keyedList(200);
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "keyed-release-index");
  const keys = Array.from({ length: 1000 }, (_, i) => `k${String(i)}`);
  list.rowKeys(keys);
  renderer.emit({ type: "resize", id: list.id, width: 320, height: 200 });
  list.rowKeys([...keys].reverse());
  const k0 = released.find((r) => r.key === "k0");
  expect(k0?.index).toBe(999);
  mounted.dispose();
});

// The engine's windowing seam (moved here from ListView): a windowed list's
// visible range, its content height, a jump to a row, and a transcript that
// puts a row back under its top edge.

test("a waiting pick does not survive rows of the program's own", () => {
  const list = new Repeater().rowsSelectable(true);
  list.selectedKey("b");
  expect(list.getSelectedKey()).toBe("b");
  list.replaceChildren([new Box(), new Box()]);
  expect(list.getSelectedIndex()).toBeNull();
  list.onRowNeeded(({ row }) => row.child(new Box().h(24)));
  list.rowKeys(["a", "b"]);
  expect(list.getSelectedKey()).toBeNull();
  expect(list.getSelectedIndex()).toBeNull();
});

test("virtual windows rows of a fixed size, with an overscan, and reports the range", () => {
  const list = new Repeater().virtual({ estimateSize: 20, overscan: 2 });
  list.onRowNeeded(({ row }) => row.child(new Box()));
  list.onRowReleased(({ row }) => {
    row.dispose();
  });
  const heights: number[] = [];
  list.onContentHeightChange((height) => heights.push(height));
  list.rowCount(1000);
  expect(heights.at(-1)).toBe(20000);
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "virtual-repeater");
  renderer.emit({ type: "resize", id: list.id, width: 200, height: 100 });
  expect(list.visibleRange()).toEqual({ start: 0, end: 8 });
  // A fixed-size row's frame is that size: it is not measured.
  const frame = requiredFixtureValue(
    list.getRowWidgets()[0].parent,
    "repeater.test.ts:614: expected list.getRowWidgets()[0]!.parent",
  );
  expect(frame.state.layout.height).toEqual({ unit: "px", value: 20 });
  expect(list.scrollToIndex(500)).toBe(false);
  expect(list.visibleRange()).toEqual({ start: 498, end: 508 });
  mounted.dispose();
});

test("restoreTop puts a row back under the top edge with the sizes it had", () => {
  const list = new Repeater().virtual({ estimateSize: 10, measureRows: true });
  list.onRowNeeded(({ row }) => row.child(new Box()));
  list.onRowReleased(({ row }) => {
    row.dispose();
  });
  list.rowCount(100);
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "restore-repeater");
  renderer.emit({ type: "resize", id: list.id, width: 200, height: 50 });
  renderer.commands.length = 0;
  list.restoreTop(
    20,
    Array.from({ length: 100 }, () => 30),
  );
  const placed = renderer.commands.filter((command) => command.type === "scroll-to");
  expect(placed.at(-1)).toMatchObject({ top: 600 });
  mounted.dispose();
});

test("Enter is the list's only when someone hears the activation", () => {
  const list = new Repeater().rowsSelectable(true);
  list.replaceChildren([new Box(), new Box()]);
  list.selectedIndex(0);
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "enter-repeater");
  const enter = () =>
    renderer.emit({
      type: "key",
      id: list.id,
      kind: "down",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  // Nobody activates: Enter goes on (a dialog's default button).
  expect(enter()).toEqual({ type: "ignored" });
  const activated: number[] = [];
  list.onItemActivate((index) => activated.push(index));
  expect(enter()).toEqual({ type: "consume" });
  expect(activated).toEqual([0]);
  mounted.dispose();
});

// Keys a list moves its pick by: navigation (the shared list policy) and
// typing (the next row whose text starts with what was typed).

const MOD = { shift: false, alt: false, ctrl: false, meta: false };
const keyDown = (id: number, key: string, modifiers = MOD) =>
  ({
    type: "key",
    id,
    kind: "down",
    key,
    code: key,
    repeat: false,
    composing: false,
    modifiers,
  }) as const;

function namedList(names: readonly string[]) {
  const list = new Repeater().h(200).scrollY().rowsSelectable(true);
  list.onRowNeeded((request) => {
    request.row.child(new Text(names[request.index] ?? "?"));
  });
  list.onRowReleased((request) => {
    request.row.dispose();
  });
  list.rowKeys(names.map((_, i) => `k${String(i)}`));
  return list;
}

test("typing picks the next row whose text starts with it, and a pause starts again", () => {
  let clock = Date.UTC(2026, 0, 1);
  setSystemTime(clock);
  try {
    const list = namedList(["Apple", "Banana", "Blueberry", "Cherry"]);
    const renderer = new RecordingRenderer();
    const mounted = list.mount(renderer, "typeahead");
    const changes: (number | null)[] = [];
    list.onSelectionChange((index) => changes.push(index));
    renderer.emit(keyDown(list.id, "b"));
    expect(list.getSelectedIndex()).toBe(1);
    setSystemTime((clock += 100));
    renderer.emit(keyDown(list.id, "l"));
    expect(list.getSelectedIndex()).toBe(2);
    setSystemTime((clock += 2000));
    renderer.emit(keyDown(list.id, "c"));
    expect(list.getSelectedIndex()).toBe(3);
    // The user's typing is a user pick: reported.
    expect(changes).toEqual([1, 2, 3]);
    // A character no row starts with is not the list's.
    setSystemTime((clock += 2000));
    expect(list.moveByKey({ key: "z", ...MOD })).toBe(false);
    mounted.dispose();
  } finally {
    setSystemTime();
  }
});

test("moveByKey moves the pick as the list's keys would, without reporting it", () => {
  const list = namedList(["a", "b", "c", "d"]);
  const mounted = list.mount(new RecordingRenderer(), "move-by-key");
  const changes: (number | null)[] = [];
  list.onSelectionChange((index) => changes.push(index));
  // With nothing picked, Up starts at the last row (the shared policy).
  expect(list.moveByKey({ key: "ArrowUp", ...MOD })).toBe(true);
  expect(list.getSelectedIndex()).toBe(3);
  expect(list.moveByKey({ key: "Home", ...MOD })).toBe(true);
  expect(list.getSelectedIndex()).toBe(0);
  // A chord belongs to the window.
  expect(list.moveByKey({ key: "ArrowDown", ...MOD, shift: true })).toBe(false);
  expect(list.getSelectedIndex()).toBe(0);
  expect(changes).toEqual([]);
  mounted.dispose();
});

test("rows that fill: every row on request is built in flow, each an equal part of the list", () => {
  const needed: number[] = [];
  const list = new Repeater().h(300).rowsFill();
  list.onRowNeeded(({ index, row }) => {
    needed.push(index);
    row.child(new Box());
  });
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "rows-fill");
  list.rowCount(60);
  renderer.emit({ type: "resize", id: list.id, width: 320, height: 300 });
  // No window: all sixty rows are asked for, and they are the list's own
  // children rather than rows placed in a spacer.
  expect(needed).toHaveLength(60);
  expect(list.isRowsFill()).toBe(true);
  const rows = list.childNodes.filter((node) => node.childNodes.length > 0);
  expect(rows).toHaveLength(60);
  for (const row of rows) {
    const layout = widgetKernel(row).state.layout;
    expect(layout.mode).toBe("column");
    expect(layout.grow).toBeGreaterThan(0);
  }
  mounted.dispose();
});
