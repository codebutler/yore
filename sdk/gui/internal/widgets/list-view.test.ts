import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { ListView, AUTO_VIRTUAL_ROWS } from "./list-view.ts";
import { effect, signal } from "../../../std/signal.ts";
import { Text } from "./text.ts";

test("a ListView draws a row per item, picks by key, and reports the pick", () => {
  const picked: (string | number)[] = [];
  const list = new ListView([
    { id: "a", label: "Apple" },
    { id: "b", label: "Banana", detail: "yellow" },
  ]).onChange((id) => picked.push(id));
  expect(list.childNodes).toHaveLength(2);
  expect(list.getValue()).toBeNull();
  list.value("b");
  expect(list.childNodes[1]!.state.semantics.selected).toBe(true);
  expect(list.childNodes[0]!.state.semantics.selected).toBe(false);
  list.rows([{ id: "b", label: "Banana" }]);
  expect(list.childNodes).toHaveLength(1);
  expect(list.keyAt(0)).toBe("b");
  expect(list.indexOfKey("b")).toBe(0);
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

test("a template's content sits in a ListViewRow with slots and a rule", () => {
  const list = new ListView<string>().template(
    [{ name: "Ada" }],
    (item) => item.name,
    (item, row) => {
      row.leading(new Text("•").style("inline")).rule();
      return new Text(item.name);
    },
  );
  const row = list.childNodes[0]!;
  expect(row.kind).toBe("box");
  expect(row.childNodes.map((c) => c.state.content.text)).toEqual(["•", "Ada"]);
  expect(row.state.paint.borderBottom).toBeDefined();
  expect(list.keyAt(0)).toBe("Ada");
});

test("an empty list shows its note; a long list windows its rows", () => {
  const empty = new ListView([]).empty("Nothing here");
  expect(empty.childNodes[0]!.state.content.text).toBe("Nothing here");
  const renderer = new RecordingRenderer();
  const long = new ListView(Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => `row ${i}`));
  long.mount(renderer, "root");
  expect(long.visibleRange().end).toBeLessThan(AUTO_VIRTUAL_ROWS);
  expect(long.visibleRange().end).toBeGreaterThan(0);
  const templated = new ListView<number>().template(
    Array.from({ length: AUTO_VIRTUAL_ROWS + 1 }, (_, i) => i),
    (i) => i,
    (i) => new Text(String(i)),
  );
  templated.mount(renderer, "root");
  expect(templated.visibleRange()).toEqual({ start: 0, end: AUTO_VIRTUAL_ROWS + 1 });
  const explicit = new ListView().options(["a", "b", "c"]).virtual({ estimateSize: 20 });
  explicit.mount(renderer, "root");
  expect(explicit.visibleRange()).toEqual({ start: 0, end: 3 });
});

test("a replaced item is drawn again in the same row; a kept one is left alone", () => {
  const items = signal([
    { id: "a", text: "Apple" },
    { id: "b", text: "Banana" },
  ]);
  let renders = 0;
  const list = new ListView<string>().template(
    items,
    (item) => item.id,
    (item, row, index) => {
      renders++;
      return row.leading(new Text(String(index))).child(new Text(item.text));
    },
  );
  const [apple, banana] = list.childNodes;
  expect(renders).toBe(2);
  items.set([items.get()[0]!, { id: "b", text: "Blueberry" }]);
  expect(list.childNodes[0]).toBe(apple!);
  expect(list.childNodes[1]).toBe(banana!);
  expect(renders).toBe(3);
  expect(banana!.childNodes.map((c) => c.state.content.text)).toEqual(["1", "Blueberry"]);
  expect(apple!.childNodes.map((c) => c.state.content.text)).toEqual(["0", "Apple"]);
});

test("building a templated list inside an effect leaves that effect alone", () => {
  // A program's view effect that builds the list must not come to depend on
  // the list's own signals (its items landing re-ran the Installer's page
  // effect, which built another list, without end).
  const items = signal([{ id: "a" }]);
  let runs = 0;
  effect(() => {
    runs++;
    new ListView<string>().virtual({ estimateSize: 20 }).template(
      items,
      (item) => item.id,
      (item) => new Text(item.id),
    );
  });
  items.set([{ id: "a" }, { id: "b" }]);
  expect(runs).toBe(1);
});
