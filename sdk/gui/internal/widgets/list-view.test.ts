import { objectContaining } from "../testing/matchers.test.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { ListView, AUTO_VIRTUAL_ROWS } from "./list-view.ts";
import { computed, effect, signal } from "../../../std/signal.ts";
import { Text } from "./text.ts";
import { setWidgetDesignRows } from "./widget.ts";
import { Repeater } from "./repeater.ts";
import { RepeaterRow } from "./repeater-row.ts";
import { ListViewRow } from "./list-view-row.ts";
import { RetainedScene } from "../../../platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../../platform/renderer/scene-layout.ts";

test("lists have a border by default and embedded lists can remove and restore it", () => {
  const list = new ListView([
    { id: 1, label: "One" },
    { id: 2, label: "Two" },
  ]);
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
  const fruit = [
    { id: 0, label: "Apple" },
    { id: 1, label: "Banana" },
  ];
  const draggable = new ListView(fruit).draggable().onChange(() => dragChanges++);
  const plain = new ListView(fruit);
  draggable.mount(dragRenderer, "drag-root");
  plain.mount(plainRenderer, "plain-root");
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

test("a row template supplied at construction fills the initial rows and can be replaced", () => {
  const asked: (string | number)[] = [];
  const list = new ListView([{ id: "a", label: "Apple" }], ({ key, row }) => {
    asked.push(key);
    row.child(new Text("First"));
  });
  expect(asked).toEqual(["a"]);
  expect(widgetKernel(list.childNodes[0].childNodes[0]).state.content.text).toBe("First");
  list.onRowNeeded(({ row }) => row.child(new Text("Second")));
  expect(widgetKernel(list.childNodes[0].childNodes[0]).state.content.text).toBe("Second");
  expect(asked).toEqual(["a"]);
  list.dispose();
});

test("an empty list shows its note; a long list windows its rows, a program's rows too", () => {
  const empty = new ListView([]).empty("Nothing here");
  expect(empty.childNodes).toHaveLength(1);
  expect(widgetKernel(empty.childNodes[0]).state.content.text).toBe("Nothing here");
  const renderer = new RecordingRenderer();
  const long = new ListView(
    Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => ({ id: i, label: `row ${String(i)}` })),
  );
  long.mount(renderer, "root");
  expect(long.visibleRange().end).toBeLessThan(AUTO_VIRTUAL_ROWS);
  expect(long.visibleRange().end).toBeGreaterThan(0);
  const templated = new ListView<number>()
    .onRowNeeded(({ key, row }) => row.child(new Text(String(key))))
    .rows(Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => ({ id: i, label: String(i) })));
  templated.mount(renderer, "root");
  // A program's rows window too: the engine measures each row it shows.
  expect(templated.visibleRange().start).toBe(0);
  expect(templated.visibleRange().end).toBeLessThan(AUTO_VIRTUAL_ROWS);
  const explicit = new ListView(["a", "b", "c"].map((label) => ({ id: label, label }))).virtual({
    estimateSize: 20,
  });
  explicit.mount(renderer, "root");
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
  const list = new ListView<string>().onRowNeeded(({ key, row }) =>
    row.child(new Text(String(key))),
  );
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
      .onRowNeeded(({ key, row }) => row.child(new Text(String(key))))
      .bindRows(computed(() => items.get().map((item) => ({ id: item.id, label: item.id }))));
  });
  items.set([{ id: "a" }, { id: "b" }]);
  expect(runs).toBe(1);
});

// ListView is the engine (Repeater) plus the ListViewItem row: the pick,
// the keys, Enter and the double-click are the engine's.

const BOUNDS = { left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 };
const NO_MODIFIERS = { ctrl: false, meta: false, shift: false, alt: false };

test("ListView is a Repeater", () => {
  const list = new ListView();
  expect(list instanceof Repeater).toBe(true);
  expect(list.kind).toBe("list");
  expect(new Repeater().kind).toBe("box");
});

test("Enter on the picked row reports onItemDoubleClick", () => {
  const opened: (string | number)[] = [];
  const list = new ListView<string>([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
  ]).onItemDoubleClick((key) => opened.push(key));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "enter-list");
  list.value("b");
  renderer.emit({
    type: "key",
    id: list.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: NO_MODIFIERS,
  });
  expect(opened).toEqual(["b"]);
  mounted.dispose();
});

test("a double-click reports the pressed row though the press names the list", () => {
  const opened: (string | number)[] = [];
  const picked: (string | number)[] = [];
  const list = new ListView<string>([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
    { id: "c", label: "Cherry" },
  ])
    .onChange((key) => picked.push(key))
    .onItemDoubleClick((key) => opened.push(key));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "double-list");
  const row = list.getRowWidgets()[1];
  const click = (clickCount: number) => {
    for (const phase of ["down", "up"] as const)
      renderer.emit({
        type: "pointer",
        id: row.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "down" ? 1 : 0,
        clientX: 10,
        clientY: 30,
        pressure: 0.5,
        bounds: BOUNDS,
        modifiers: NO_MODIFIERS,
      });
    renderer.emit({
      type: "press",
      id: list.id,
      button: 0,
      clientX: 10,
      clientY: 30,
      clickCount,
      bounds: BOUNDS,
      modifiers: NO_MODIFIERS,
    });
  };
  click(1);
  expect(picked).toEqual(["b"]);
  expect(opened).toEqual([]);
  click(2);
  expect(opened).toEqual(["b"]);
  mounted.dispose();
});

test("the value stays while its key leaves the rows and comes back with it", () => {
  const list = new ListView<string>([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
  ]);
  list.value("b");
  list.rows([{ id: "a", label: "Apple" }]);
  expect(list.getValue()).toBe("b");
  list.rows([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana" },
  ]);
  expect(list.getSelectedKey()).toBe("b");
  expect(list.getRowWidgets()[1].state.semantics.selected).toBe(true);
});

test("a ListView's rows are ListView rows of the engine: no second row around them", () => {
  const list = new ListView<string>()
    .onRowNeeded(({ row }) => row.child(new Text("x")))
    .rows([{ id: "a", label: "A" }]);
  const row = list.getRowWidgets()[0];
  expect(row).toBeInstanceOf(ListViewRow);
  expect(row).toBeInstanceOf(RepeaterRow);
  expect(row.state.semantics.role).toBe("option");
});

test("a long list disposes the rows it scrolls past, and a program's scope with them", () => {
  let ended = 0;
  const list = new ListView<number>().onRowNeeded(({ key, row }) => {
    row.child(new Text(String(key)));
    row.own(() => ended++);
  });
  list.rows(Array.from({ length: 1000 }, (_, i) => ({ id: i, label: String(i) })));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "long-list");
  renderer.emit({ type: "resize", id: list.id, width: 200, height: 100 });
  const first = list.getRowWidgets()[0];
  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 12000, width: 200, height: 24000 });
  expect(first.lifecycle).toBe("disposed");
  expect(ended).toBeGreaterThan(0);
  expect(list.getRowWidgets().length).toBeLessThan(40);
  mounted.dispose();
});

test("revealIndex brings a row into view, in flow or windowed", () => {
  const renderer = new RecordingRenderer();
  const short = new ListView<number>()
    .onRowNeeded(({ key, row }) => row.child(new Text(String(key))))
    .rows(Array.from({ length: 3 }, (_, i) => ({ id: i, label: String(i) })));
  short.mount(renderer, "short");
  renderer.commands.length = 0;
  short.revealIndex(2);
  expect(renderer.commands.at(-1)).toMatchObject({
    type: "scroll-into-view",
    id: short.getRowWidgets()[2].id,
  });
  // Past AUTO_VIRTUAL_ROWS a program's rows window: the row is scrolled to,
  // not looked for among children the list does not have.
  const long = new ListView<number>()
    .onRowNeeded(({ key, row }) => row.child(new Text(String(key))))
    .rows(Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => ({ id: i, label: String(i) })));
  const mounted = long.mount(renderer, "long");
  renderer.emit({ type: "resize", id: long.id, width: 200, height: 100 });
  renderer.commands.length = 0;
  long.revealIndex(300);
  expect(long.visibleRange().start).toBeGreaterThan(250);
  expect(renderer.commands.some((command) => command.type === "scroll-to")).toBe(true);
  mounted.dispose();
});

test("Enter is a list key only while someone hears the double-click", () => {
  const list = new ListView<string>([{ id: "a", label: "A" }]);
  expect(list.state.interactions.localKeys).not.toContain("Enter");
  list.onItemDoubleClick(() => {});
  expect(list.state.interactions.localKeys).toContain("Enter");
  list.picking(false);
  expect(list.state.interactions.localKeys).toEqual([]);
});

test("a size the program gave the list stays when its rows become the program's or the default's", () => {
  const list = new ListView<string>().size(14);
  list
    .onRowNeeded(({ row }) => row.child(list.defaultRow("Ada")))
    .rows([{ id: "a", label: "Ada" }]);
  expect(list.state.paint.typography?.size).toBe(14);
  // A list the program never sized keeps the faces it switches between.
  const plain = new ListView<string>();
  expect(plain.state.paint.typography?.size).toBe(16);
  plain.onRowNeeded(({ row }) => row.child(new Text("own")));
  expect(plain.state.paint.typography?.size).toBe("inherit");
  plain
    .onRowNeeded(({ row }) => row.child(plain.defaultRow("Ada")))
    .rows([{ id: "a", label: "Ada" }]);
  expect(plain.state.paint.typography?.size).toBe(16);
});

test("typing finds a row by its item's label, even one a long list has not built", () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({
    id: `r${String(i)}`,
    label: i === 900 ? "Zebra" : `Row ${String(i)}`,
  }));
  const picked: (string | number)[] = [];
  const list = new ListView<string>(items).h(200).onChange((id) => picked.push(id));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "typeahead-list");
  expect(list.getRowWidgets().length).toBeLessThan(100);
  renderer.emit({
    type: "key",
    id: list.id,
    kind: "down",
    key: "z",
    code: "KeyZ",
    repeat: false,
    composing: false,
    modifiers: NO_MODIFIERS,
  });
  expect(list.getSelectedIndex()).toBe(900);
  expect(picked).toEqual(["r900"]);
  mounted.dispose();
});

test("a designer's default rows are the list's own default rows, its template rows its children", () => {
  const list = new ListView();
  setWidgetDesignRows(list, { kind: "default", labels: ["Item 1", "Item 2"] });
  expect(list.getRowKeys()).toEqual(["Item 1", "Item 2"]);
  const slot = new Text("slot");
  setWidgetDesignRows(list, { kind: "template", rows: [slot] });
  expect(list.childNodes).toEqual([slot]);
  setWidgetDesignRows(list, null);
  expect(list.childNodes).toEqual([]);
});

test("a designer's template rows take the window's text size, as a program's rows do; its default rows the list-box face", () => {
  const list = new ListView();
  expect(list.state.paint.typography?.size).toBe(16);
  setWidgetDesignRows(list, { kind: "template", rows: [new Text("slot")] });
  expect(list.state.paint.typography?.size).toBe("inherit");
  setWidgetDesignRows(list, { kind: "default", labels: ["Item 1"] });
  expect(list.state.paint.typography?.size).toBe(16);
  // A size the program set is its own: template rows leave it.
  const sized = new ListView().size(20);
  setWidgetDesignRows(sized, { kind: "template", rows: [new Text("slot")] });
  expect(sized.state.paint.typography?.size).toBe(20);
});

// A long detail must not squeeze the label out of a narrow row.
test("layout: a long detail ellipsizes and gives up width before the label does", () => {
  const environment: SceneLayoutEnvironment = {
    metrics: {
      viewportWidth: 800,
      viewportHeight: 600,
      containingWidth: 800,
      containingHeight: 600,
      fontSize: 20,
      characterWidth: 10,
      safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
    },
    typography: { family: "ui", size: 20 },
    intrinsicText: (text) => ({ minWidth: 0, maxWidth: text.length * 10 }),
    measureText: (text, _style, width) => ({
      width: Math.min(width ?? Infinity, text.length * 10),
      height: 20,
    }),
  };
  const measure = (item: { id: string; label: string; detail?: string }) => {
    const list = new ListView([item]).w(270).h(100);
    const scene = new RetainedScene(widgetKernel(list).snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      const row = list.childNodes[0] as ListViewRow;
      const [label, detail] = row.childNodes;
      return {
        label: layout.get(requiredFixtureValue(label, "label").id).rect.width,
        detail: detail ? layout.get(detail.id).rect.width : 0,
      };
    } finally {
      layout.dispose();
    }
  };
  const long = measure({
    id: "a",
    label: "Phoenix",
    detail: "Military · AZ · Maricopa County — Active during World War II",
  });
  // "Phoenix" is 70px: it keeps (nearly) all of it.
  expect(long.label).toBeGreaterThanOrEqual(60);
  expect(long.detail).toBeGreaterThan(0);
  expect(long.label + long.detail).toBeLessThanOrEqual(270);
  expect(long.detail).toBeLessThanOrEqual(0.6 * 270);
  // A short detail is not shrunk at all.
  const short = measure({ id: "b", label: "Phoenix", detail: "AZ" });
  expect(short.detail).toBe(20);
});

test("string-key and indexed sources preserve their actual selection keys", () => {
  const named = new ListView<number>().keys(["one", "two"]);
  const indexed = new ListView<string>().rowKeys([0, 1]);
  for (const list of [named, indexed]) {
    const renderer = new RecordingRenderer();
    const mounted = list.mount(renderer, "pick-list");
    renderer.emit({
      type: "key",
      id: list.id,
      kind: "down",
      key: "End",
      code: "End",
      repeat: false,
      composing: false,
      modifiers: NO_MODIFIERS,
    });
    const expected = list === named ? "two" : 1;
    expect(list.getValue()).toBe(expected);
    mounted.dispose();
  }
  expect(named.keyAt(1)).toBe("two");
  expect(named.indexOfKey("two")).toBe(1);
});
