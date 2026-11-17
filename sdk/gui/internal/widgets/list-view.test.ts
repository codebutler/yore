import { objectContaining } from "../testing/matchers.test.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { ListView, AUTO_VIRTUAL_ROWS } from "./list-view.ts";
import { computed, effect, signal } from "../../../std/signal.ts";
import { Text } from "./text.ts";

test("lists have a border by default and embedded lists can remove and restore it", () => {
  const list = new ListView().options(["One", "Two"]);
  expect(list.isBordered()).toBe(true);
  list.bordered(false);
  expect(list.state.paint.border?.width).toBe(0);
  expect(list.childNodes).toHaveLength(2);
  list.bordered(true);
  expect(list.state.paint.border?.width).toBe(1);
  list.noBorder();
  expect(list.isBordered()).toBe(false);
});

test("a ListView draws a row per item, picks by key, and reports the pick", () => {
  const picked: (string | number)[] = [];
  const list = new ListView([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana", detail: "yellow" },
  ]).onChange((id) => picked.push(id));
  expect(list.childNodes).toHaveLength(2);
  expect(list.getValue()).toBeNull();
  list.value("b");
  expect(widgetKernel(list.childNodes[1]).state.semantics.selected).toBe(true);
  expect(widgetKernel(list.childNodes[0]).state.semantics.selected).toBe(false);
  list.rows([{ id: "b", label: "Banana" }]);
  expect(list.childNodes).toHaveLength(1);
  expect(list.keyAt(0)).toBe("b");
  expect(list.indexOfKey("b")).toBe(0);
});

test("a draggable list picks on press while a plain list still picks on click", () => {
  const dragRenderer = new RecordingRenderer();
  const plainRenderer = new RecordingRenderer();
  let dragChanges = 0;
  const draggable = new ListView()
    .options(["Apple", "Banana"])
    .draggable()
    .onChange(() => dragChanges++);
  const plain = new ListView().options(["Apple", "Banana"]);
  widgetKernel(draggable).mount(dragRenderer, "drag-root");
  widgetKernel(plain).mount(plainRenderer, "plain-root");
  const down = (renderer: RecordingRenderer, id: string) =>
    renderer.emit({
      type: "pointer",
      id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 10,
      clientY: 10,
      pressure: 0.5,
      bounds: { left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

  down(dragRenderer, draggable.childNodes[1].id);
  down(plainRenderer, plain.childNodes[1].id);
  expect(draggable.getSelectedIndex()).toBe(1);
  expect(dragChanges).toBe(1);
  expect(plain.getSelectedIndex()).toBeNull();
  const press = (renderer: RecordingRenderer, id: string) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  press(dragRenderer, draggable.childNodes[1].id);
  expect(dragChanges).toBe(1);
  press(plainRenderer, plain.childNodes[1].id);
  expect(plain.getSelectedIndex()).toBe(1);
});

test("marked label stays one text node with bold accent ranges", () => {
  const list = new ListView([{ id: "symbol", label: "Go to Symbol", marks: [6, 7, 8] }]);
  const label = list.childNodes[0].childNodes[0];
  expect(label.kind).toBe("text");
  expect(label.childNodes).toHaveLength(0);
  expect(widgetKernel(label).state.content.text).toBe("Go to Symbol");
  expect(widgetKernel(label).state.content.styledText?.ranges).toEqual([
    {
      start: 6,
      end: 9,
      format: { weight: "bold", foreground: objectContaining({ token: "accent" }) },
    },
  ]);
  list.rows([{ id: "symbol", label: "Go to Symbol" }]);
  expect(widgetKernel(list.childNodes[0].childNodes[0]).state.content.styledText).toBeUndefined();
});

test("string items are keyed by index; the options face is the classic list box", () => {
  const list = new ListView().options(["pear", "apple"]).sorted(true).addOption("fig");
  expect(list.getOptions()).toEqual(["apple", "fig", "pear"]);
  list.selectedOption("fig");
  expect(list.getSelectedIndex()).toBe(1);
  expect(list.getValue()).toBe(1);
  expect(list.getRows()).toEqual(["apple", "fig", "pear"]);
  list.removeOptionAt(0);
  expect(list.getOptions()).toEqual(["fig", "pear"]);
  expect(list.getSelectedIndex()).toBe(0);
  expect(new ListView().options(["x", "y"]).keyAt(1)).toBe(1);
});

test("a program fills its rows: a ListViewRow with slots and a rule", () => {
  const asked: (string | number)[] = [];
  const list = new ListView<string>()
    .onRowNeeded(({ key, index, row }) => {
      asked.push(key);
      row
        .leading(new Text("•").style("inline"))
        .rule()
        .child(new Text(`${String(key)}@${String(index)}`));
    })
    .rows([{ id: "ada", label: "Ada" }]);
  const row = list.childNodes[0];
  expect(row.kind).toBe("box");
  expect(row.childNodes.map((c) => widgetKernel(c).state.content.text)).toEqual(["•", "ada@0"]);
  expect(widgetKernel(row).state.paint.borderBottom).toBeDefined();
  expect(list.keyAt(0)).toBe("ada");
  expect(asked).toEqual(["ada"]);
});

test("an empty list shows its note; a long list windows its rows", () => {
  const empty = new ListView([]).empty("Nothing here");
  expect(empty.childNodes).toHaveLength(1);
  expect(widgetKernel(empty.childNodes[0]).state.content.text).toBe("Nothing here");
  const renderer = new RecordingRenderer();
  const long = new ListView(
    Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => `row ${String(i)}`),
  );
  widgetKernel(long).mount(renderer, "root");
  expect(long.visibleRange().end).toBeLessThan(AUTO_VIRTUAL_ROWS);
  expect(long.visibleRange().end).toBeGreaterThan(0);
  const templated = new ListView<number>()
    .onRowNeeded(({ key, row }) => row.child(new Text(String(key))))
    .rows(Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => ({ id: i, label: String(i) })));
  widgetKernel(templated).mount(renderer, "root");
  expect(templated.visibleRange()).toEqual({ start: 0, end: AUTO_VIRTUAL_ROWS + 1 });
  const explicit = new ListView().options(["a", "b", "c"]).virtual({ estimateSize: 20 });
  widgetKernel(explicit).mount(renderer, "root");
  expect(explicit.visibleRange()).toEqual({ start: 0, end: 3 });
});

test("a row is asked for again only when its item says something new", () => {
  const items = signal([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
  ]);
  let asks = 0;
  const list = new ListView<string>()
    .onRowNeeded(({ key, row }) => {
      asks++;
      row.child(
        new Text(
          requiredFixtureValue(
            items.get().find((item) => item.id === key),
            "a row is asked for again only when its item says something new requires items.get().find((item) => item.id === key)",
          ).label,
        ),
      );
    })
    .bindRows(items);
  const [apple] = list.childNodes;
  expect(asks).toBe(2);
  // New objects saying the same (what a Wren program's items are): kept.
  items.set(items.get().map((item) => ({ ...item })));
  expect(asks).toBe(2);
  expect(list.childNodes[0]).toBe(apple);
  items.set([items.get()[0], { id: "b", label: "Blueberry" }]);
  expect(asks).toBe(3);
  expect(list.childNodes[0]).toBe(apple);
  expect(widgetKernel(list.childNodes[1].childNodes[0]).state.content.text).toBe("Blueberry");
});

test("keys publish a large on-request list and refresh visible content for unchanged keys", () => {
  let label = "first";
  let asks = 0;
  const list = new ListView<string>().virtual({ estimateSize: 24 }).onRowNeeded(({ key, row }) => {
    asks++;
    row.child(new Text(`${String(key)}: ${label}`));
  });
  const keys = Array.from({ length: 5000 }, (_, i) => `task-${String(i)}`);
  list.keys(keys, keys);
  expect(list.getRows()).toHaveLength(5000);
  expect(list.keyAt(4999)).toBe("task-4999");
  expect(asks).toBeLessThan(100);
  const before = asks;
  label = "updated";
  list.keys(
    keys,
    keys.map((key) => `${key}: ${label}`),
  );
  expect(asks).toBeGreaterThan(before);
  expect(
    widgetKernel(list.childNodes[0].childNodes[0].childNodes[0].childNodes[0]).state.content.text,
  ).toBe("task-0: updated");
});

test("keys preserve Unicode and separators", () => {
  const list = new ListView<string>().onRowNeeded(({ key, row }) => row.child(new Text(key)));
  list.keys(["a:\n🎵", "other"], ["v\n1", ""]);
  expect(list.keyAt(0)).toBe("a:\n🎵");
  expect(list.keyAt(1)).toBe("other");
});

test("building a list of a program's rows inside an effect leaves that effect alone", () => {
  // A program's view effect that builds the list must not come to depend on
  // the list's own signals (its items landing re-ran the Installer's page
  // effect, which built another list, without end).
  const items = signal([{ id: "a" }]);
  let runs = 0;
  effect(() => {
    runs++;
    new ListView<string>()
      .virtual({ estimateSize: 20 })
      .onRowNeeded(({ key, row }) => row.child(new Text(key)))
      .bindRows(computed(() => items.get().map((item) => ({ id: item.id, label: item.id }))));
  });
  items.set([{ id: "a" }, { id: "b" }]);
  expect(runs).toBe(1);
});

function pressListRow(renderer: RecordingRenderer, id: string, clickCount = 1): void {
  renderer.emit({
    type: "press",
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount,
    bounds: { left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
}

test("a string-typed list's classic options expose numeric keys and selection events", () => {
  const renderer = new RecordingRenderer();
  const requested: (string | number)[] = [],
    changes: (string | number)[] = [],
    doubles: (string | number)[] = [];
  const list = new ListView<string>()
    .onRowNeeded(({ key, row }) => {
      requested.push(key);
      row.child(new Text(String(key)));
    })
    .onChange((key) => changes.push(key))
    .onItemDoubleClick((key) => doubles.push(key))
    .options(["One", "Two"]);
  widgetKernel(list).mount(renderer, "numeric-options-root");
  expect(requested).toEqual([0, 1]);
  expect(list.keyAt(1)).toBe(1);
  pressListRow(renderer, list.childNodes[1].id, 2);
  expect(list.getValue()).toBe(1);
  expect(list.getSelectedIndex()).toBe(1);
  expect(changes).toEqual([1]);
  expect(doubles).toEqual([1]);
  list.selectedIndex(0);
  expect(list.getValue()).toBe(0);
  expect(changes).toEqual([1]);
  list.selectedIndex(null);
  expect(list.getValue()).toBeNull();
  list.dispose();
});

test("item key input types do not restrict explicit string keys or change their identity", () => {
  const renderer = new RecordingRenderer();
  const changes: (string | number)[] = [];
  const list = new ListView<number>().keys(["one", "two"]).onChange((key) => changes.push(key));
  widgetKernel(list).mount(renderer, "string-keys-root");
  expect(list.keyAt(0)).toBe("one");
  pressListRow(renderer, list.childNodes[1].id);
  expect(list.getValue()).toBe("two");
  expect(changes).toEqual(["two"]);
  expect(list.indexOfKey("two")).toBe(1);
  list.dispose();
});

test("keyed string rows retain string selection and typed input bindings", () => {
  const renderer = new RecordingRenderer(),
    selected = signal<string | null>("b");
  const changes: string[] = [];
  const list = new ListView<string>([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
  ])
    .bindValue(selected)
    .onChange((key) => {
      if (typeof key === "string") {
        changes.push(key);
        selected.set(key);
      }
    });
  widgetKernel(list).mount(renderer, "keyed-rows-root");
  expect(list.getValue()).toBe("b");
  pressListRow(renderer, list.childNodes[0].id);
  expect(changes).toEqual(["a"]);
  expect(selected.get()).toBe("a");
  expect(list.getValue()).toBe("a");
  expect(list.keyAt(0)).toBe("a");
  list.dispose();
});
