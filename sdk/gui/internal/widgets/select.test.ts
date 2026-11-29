import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Select } from "./select.ts";
import { Box } from "./box.ts";
import { setWidgetDesignRows } from "./widget.ts";
import { RetainedScene } from "../../../platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../../platform/renderer/scene-layout.ts";

test("Select binds a non-first value into its custom trigger and visible label", () => {
  const value = signal("second");
  const select = new Select([
    { value: "first", label: "First" },
    { value: "second", label: "Second" },
  ]).bindValue(value);

  expect(select.getValue()).toBe("second");
  expect(widgetKernel(select).snapshot().children).toMatchObject([
    { kind: "text", state: { content: { text: "Second", textStyle: "inline" } } },
    {
      kind: "icon",
      state: { content: { icon: "chevron-down-2" } },
    },
  ]);

  value.set("first");
  expect(select.getValue()).toBe("first");
  expect(widgetKernel(select).snapshot()).toMatchObject({
    kind: "box",
    state: {
      paint: { recipe: "select" },
      semantics: { role: "button", focusable: true, tabIndex: 0, expanded: false },
      interactions: { keyboard: true, press: true },
    },
    children: [{ state: { content: { text: "First" } } }, {}],
  });
});

test("Select preserves its subtle caret and disabled trigger contracts", () => {
  const select = new Select([{ value: "first", label: "First" }])
    .subtleCaret()
    .popupStyle("context")
    .enabled(false);

  expect(widgetKernel(select).snapshot()).toMatchObject({
    state: {
      layout: { mode: "row", align: "center" },
      paint: { opacity: 0.55, cursor: "default", pointerEvents: "none" },
      semantics: { disabled: true, focusable: false, tabIndex: -1 },
    },
    children: [
      {
        state: {
          layout: { grow: 1, minWidth: { unit: "px", value: 0 } },
          content: { text: "First" },
        },
      },
      {
        state: {
          layout: {
            grow: 0,
            shrink: 0,
            width: { unit: "px", value: 11 },
            height: { unit: "px", value: 11 },
          },
          paint: {
            opacity: 1,
          },
          content: { icon: "chevron-down" },
        },
      },
    ],
  });
});

// The Yoga layout the Skia renderer uses: 10px per character, one 20px line.
const layoutEnvironment: SceneLayoutEnvironment = {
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
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

function labelWidth(select: Select, root: Box): number {
  const scene = new RetainedScene(widgetKernel(root).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, layoutEnvironment);
    const label = widgetKernel(select).snapshot().children[0];
    return layout.get(label.id).rect.width;
  } finally {
    layout.dispose();
  }
}

test("a Select that hugs its content gives its label the text's width under Yoga", () => {
  // Buzz's status pill: a content-width Select. With a flex-basis-0 label
  // Yoga sized the row from the basis and the label drew nothing on Skia.
  const select = new Select([{ value: "a", label: "Available" }]).flexNone();
  const root = new Box().flexCol().w(400).child(new Box().alignSelf("start").child(select));
  expect(labelWidth(select, root)).toBe(90);
});

test("a narrow Select still shrinks its label to fit", () => {
  const select = new Select([{ value: "a", label: "A very long option label" }]).w(100);
  const root = new Box().flexCol().w(400).child(select);
  expect(labelWidth(select, root)).toBeLessThan(100);
});

// ── Rows by key (the list engine's keyed API, as a ListView has it) ────────

import { recordingEnvironment } from "../../test-environment.ts";
import type { RepeaterRowRequest } from "./repeater.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";

/** The first text under a widget, depth first. */
function firstText(node: WidgetNode): string | null {
  const text = node.state.content.text;
  if (typeof text === "string" && text !== "") return text;
  for (const child of node.childNodes) {
    const found = firstText(child);
    if (found !== null) return found;
  }
  return null;
}

/** A Select whose rows a program fills with each key's name, and the
 *  requests it was given and gave back. */
function keyedSelect(names: Record<string, string>) {
  const needed: RepeaterRowRequest[] = [];
  const released: RepeaterRowRequest[] = [];
  const changes: (number | null)[] = [];
  const select = new Select()
    .onRowNeeded((request) => {
      needed.push(request);
      request.row.child(new Select().defaultRow(names[String(request.key)] ?? "?"));
    })
    .onRowReleased((request) => {
      released.push(request);
      request.row.dispose();
    })
    .onSelectionChange((index) => changes.push(index));
  return { select, needed, released, changes };
}

test("rows by key: a key given twice throws, a pending pick waits, a code pick is not reported", () => {
  const { select, changes } = keyedSelect({ a: "Ada", b: "Bo" });
  expect(() => select.rowKeys(["a", "a"])).toThrow(/Select\.rowKeys: the key "a" is given twice/);
  select.selectedKey("b");
  expect(select.getSelectedKey()).toBe("b");
  expect(select.getSelectedIndex()).toBe(null);
  select.rowKeys(["a", "b"]);
  expect(select.getSelectedIndex()).toBe(1);
  select.selectedIndex(0);
  expect(select.getSelectedKey()).toBe("a");
  expect(changes).toEqual([]);
});

test("spliceRowKeys splices in one place, and refuses keys changed since the caller gave them", () => {
  const { select } = keyedSelect({ a: "Ada", b: "Bo", c: "Cy", x: "Xi" });
  select.rowKeys(["a", "c"]);
  select.spliceRowKeys(1, 0, ["b"], 2);
  expect(select.getRowKeys()).toEqual(["a", "b", "c"]);
  // Someone else gave other keys: the caller's count (3) is out of step.
  select.rowKeys(["x"]);
  expect(() => select.spliceRowKeys(3, 0, ["d"], 3)).toThrow(
    "Select.spliceRowKeys: the caller expected 3 rows, but the list has 1",
  );
  expect(select.getRowKeys()).toEqual(["x"]);
});

test("selectedIndex refuses a place the list does not have, as a Repeater's does", () => {
  // A place names a row that is there; a pick made before its row arrives
  // is selectedKey's. Wrench warns about a stored index this refuses.
  const { select, changes } = keyedSelect({ a: "Ada", b: "Bo" });
  // No rows yet (or rows by entries): no place at all.
  expect(() => select.selectedIndex(0)).toThrow(RangeError);
  expect(() => select.selectedIndex(7)).toThrow(
    "Select.selectedIndex: no row at 7 (the list has 0 rows).",
  );
  select.rowKeys(["a", "b"]);
  select.selectedIndex(1);
  for (const bad of [2, -1, 0.5, Number.NaN])
    expect(() => select.selectedIndex(bad)).toThrow(RangeError);
  expect(select.getSelectedKey()).toBe("b");
  // null clears; a key no row has still waits, as selectedKey's.
  select.selectedIndex(null);
  expect(select.getSelectedIndex()).toBe(null);
  select.selectedKey("c");
  expect(select.getSelectedKey()).toBe("c");
  select.rowKeys(["a", "b", "c"]);
  expect(select.getSelectedIndex()).toBe(2);
  expect(changes).toEqual([]);
});

test("rows by key: a picked key that leaves gives null and is reported; a pending one is not", () => {
  const { select, changes } = keyedSelect({ a: "Ada", b: "Bo" });
  select.selectedKey("z").rowKeys(["a", "b"]);
  expect(select.getSelectedKey()).toBe(null);
  expect(changes).toEqual([]);
  select.selectedKey("b").rowKeys(["a"]);
  expect(select.getSelectedKey()).toBe(null);
  expect(changes).toEqual([null]);
  // Never moved to the item now in its place.
  expect(select.getSelectedIndex()).toBe(null);
});

test("rows by key: the closed face is the picked key's row, given back when the pick moves", () => {
  const { select, needed, released } = keyedSelect({ a: "Ada", b: "Bo" });
  select.rowKeys(["a", "b"]);
  expect(needed).toEqual([]);
  expect(firstText(select)).toBe(null);
  select.selectedKey("b");
  expect(needed.map((r) => [r.key, r.index])).toEqual([["b", 1]]);
  expect(firstText(select)).toBe("Bo");
  // The face replaced the entries' label: the Select holds it and the caret.
  expect(select.childNodes).toHaveLength(2);
  select.selectedKey("a");
  expect(released.map((r) => r.key)).toEqual(["b"]);
  expect(released[0].row).toBe(needed[0].row);
  expect(firstText(select)).toBe("Ada");
  // Back to entries: the face's row goes back and the label shows.
  select.entries([{ value: "x", label: "Ex" }]);
  expect(released.map((r) => r.key)).toEqual(["b", "a"]);
  expect(firstText(select)).toBe("Ex");
  expect(select.childNodes).toHaveLength(2);
  expect(select.getRowKeys()).toEqual([]);
});

test("rows by key: the open list is a ListView of the program's rows; a click picks and closes it", () => {
  const { select, needed, released, changes } = keyedSelect({ a: "Ada", b: "Bo", c: "Cy" });
  const values: string[] = [];
  select.onChange((value) => values.push(value));
  const { environment, renderer, keyboard } = recordingEnvironment(400);
  environment.mount(select);
  select.rowKeys(["a", "b", "c"]).selectedKey("a");
  const bounds = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  renderer.commandResults.push({ type: "rect", rect: { ...bounds, bottom: 90, height: 90 } });
  renderer.emit({
    type: "press",
    id: select.id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers,
  });
  expect(select.snapshot().state.semantics.expanded).toBe(true);
  const rows = select.getRowWidgets();
  expect(rows.map((row) => firstText(row))).toEqual(["Ada", "Bo", "Cy"]);
  // The face and the open list each have a row of "a".
  expect(needed.filter((r) => r.key === "a")).toHaveLength(2);
  // Arrow keys move the highlight only; Enter would pick it.
  const key = (k: string) => ({
    kind: "down" as const,
    key: k,
    code: k,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault: () => {},
    consume: () => {},
  });
  keyboard.dispatch(key("ArrowDown"));
  expect(select.getSelectedKey()).toBe("a");
  expect(changes).toEqual([]);
  // A click on the last row picks it and closes the list. As a browser
  // reports it: the pointer goes down on the row; the press names the list
  // (its press target).
  renderer.emit({
    type: "pointer",
    id: rows[2].id,
    phase: "down",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 5,
    clientY: 5,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  });
  renderer.emit({
    type: "press",
    id: requireFixture(rows[2].parent, "select.test.ts:297: expected rows[2]!.parent").id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers,
  });
  expect(select.getSelectedKey()).toBe("c");
  expect(changes).toEqual([2]);
  expect(values).toEqual(["c"]);
  expect(select.snapshot().state.semantics.expanded).toBe(false);
  expect(select.getRowWidgets()).toEqual([]);
  // Every popup row went back to the program (reduced motion: at once).
  const popupRows = new Set(needed.slice(1, 4).map((r) => r.row));
  expect(released.filter((r) => popupRows.has(r.row))).toHaveLength(3);
  expect(firstText(select)).toBe("Cy");
});

test("rows by key alone (no program rows) show each key's text", () => {
  const select = new Select().rowKeys(["north", "south"]).selectedKey("south");
  expect(firstText(select)).toBe("south");
});

// The open list's keys are the list engine's (moveByKey): the shared list
// policy and typing, not a copy of them in Select.

/** A key the desktop's key stack hands the open list. */
const stackKey = (key: string, shift = false) => ({
  kind: "down" as const,
  key,
  code: key,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault: () => {},
  consume: () => {},
});

/** A Select of `names` open on a recording desktop whose open list shows 96px
 *  of 24px rows (four to a page). */
function openNamed(names: readonly string[]) {
  const select = new Select()
    .onRowNeeded((request) => {
      request.row.child(new Select().defaultRow(names[request.index] ?? "?"));
    })
    .onRowReleased((request) => {
      request.row.dispose();
    });
  const { environment, renderer, keyboard } = recordingEnvironment(400);
  environment.mount(select);
  select.rowKeys(names.map((_, i) => `k${String(i)}`));
  const rect = (height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 120, bottom: height, width: 120, height },
  });
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, request) => {
    if (request.type !== "measure") return command(tree, request);
    const rows = select.getRowWidgets();
    if (rows.some((row) => row.id === request.id)) return rect(24);
    if (rows[0]?.parent?.id === request.id) return rect(96);
    return rect(300);
  };
  const bounds = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  renderer.emit({
    type: "press",
    id: select.id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  const press = (key: string, shift = false) => keyboard.dispatch(stackKey(key, shift));
  const highlighted = () =>
    select.getRowWidgets().findIndex((row) => row.state.semantics.selected === true);
  return { select, press, highlighted };
}

test("the open list's PageDown moves by the rows in view", () => {
  const { select, press, highlighted } = openNamed(
    Array.from({ length: 20 }, (_, i) => `Row ${String(i)}`),
  );
  press("PageDown");
  expect(highlighted()).toBe(0);
  press("PageDown");
  expect(highlighted()).toBe(4);
  expect(select.getSelectedKey()).toBe(null);
});

test("the open list's ArrowUp with nothing highlighted goes to the last row", () => {
  const { press, highlighted } = openNamed(["a", "b", "c"]);
  press("ArrowUp");
  expect(highlighted()).toBe(2);
});

test("Shift+ArrowDown is not the open list's", () => {
  const { press, highlighted } = openNamed(["a", "b", "c"]);
  const result = press("ArrowDown", true);
  expect(result.propagation).toBe("continue");
  expect(highlighted()).toBe(-1);
});

test("typing in the open list highlights the row it starts, and Enter picks it", () => {
  const { select, press, highlighted } = openNamed(["Apple", "Banana", "Cherry"]);
  press("c");
  expect(highlighted()).toBe(2);
  press("Enter");
  expect(select.getSelectedKey()).toBe("k2");
});

// ── A designer's sketch (setWidgetDesignRows) ─────────────────────────────

test("a designer's template leaves the face empty, the caret kept", () => {
  const select = new Select();
  // The designer's rows are a list's, sized to the control: the closed face
  // holds none of them (the template's controls are drawn over it), so the
  // caret keeps its place inside the box.
  const slot = new Box().w(120).h(24);
  setWidgetDesignRows(select, { kind: "template", rows: [slot, new Box()] });
  expect(select.childNodes).toHaveLength(2);
  expect(select.childNodes[0].childNodes).toEqual([]);
  expect(select.childNodes[1].state.content.icon).toBe("chevron-down-2");
  // A template row is laid from the Select's edge, as the open list's rows are.
  expect(select.childNodes[0].state.layout.margin).toMatchObject({ left: -6 });
  setWidgetDesignRows(select, null);
  expect(select.childNodes).toHaveLength(2);
  expect(select.childNodes[1].state.content.icon).toBe("chevron-down-2");
});

test("a designer's default rows show the first label in the face, the caret kept", () => {
  const select = new Select();
  setWidgetDesignRows(select, { kind: "default", labels: ["Item 1", "Item 2", "Item 3"] });
  expect(firstText(select)).toBe("Item 1");
  expect(select.childNodes[1].state.content.icon).toBe("chevron-down-2");
  // A default row is text at the Select's own padding, like an entry's label.
  expect(select.childNodes[0].state.layout.margin?.left ?? 0).toBe(0);
});

test("a program's row in the face starts at the Select's edge, as in the open list", () => {
  const { select } = keyedSelect({ a: "Ada" });
  select.rowKeys(["a"]).selectedKey("a");
  expect(select.childNodes[0].state.layout.margin).toMatchObject({
    left: -6,
    top: -4,
    bottom: -4,
  });
});

test("a program's face row carries the Select's padding, so its default row's text stays put", () => {
  const { select } = keyedSelect({ a: "Ada" });
  select.rowKeys(["a"]).selectedKey("a");
  const row = select.childNodes[0].childNodes[0];
  // The face cancels the Select's padding and the row puts it back: a
  // default row's text sits where an entry's label does; a program that
  // lays its row from the edge (Wrench's templates) zeroes it.
  expect(row.state.layout).toMatchObject({ paddingLeft: 6, paddingTop: 4, paddingBottom: 4 });
});

test("onPick reports every pick from the open list, the shown one included; onChange only a change", () => {
  const { select } = keyedSelect({ a: "Ada", b: "Bo", c: "Cy" });
  const values: string[] = [];
  const picks: string[] = [];
  select.onChange((value) => values.push(value)).onPick((value) => picks.push(value));
  const { environment, renderer, keyboard } = recordingEnvironment(400);
  environment.mount(select);
  select.rowKeys(["a", "b", "c"]).selectedKey("c");
  const key = (k: string) => ({
    kind: "down" as const,
    key: k,
    code: k,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault: () => {},
    consume: () => {},
  });
  const bounds = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  // Open the list and press Enter on the highlighted row: the one shown.
  renderer.commandResults.push({ type: "rect", rect: { ...bounds, bottom: 90, height: 90 } });
  renderer.emit({
    type: "press",
    id: select.id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(select.snapshot().state.semantics.expanded).toBe(true);
  keyboard.dispatch(key("Enter"));
  expect(select.snapshot().state.semantics.expanded).toBe(false);
  expect(values).toEqual([]);
  expect(picks).toEqual(["c"]);
});
