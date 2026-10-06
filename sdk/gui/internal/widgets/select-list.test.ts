import { expect, test } from "bun:test";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, WidgetNode } from "../../widget-kernel.ts";
import { SelectList, type SelectListItem } from "./select-list.ts";

const key = (value: string): KeyInput => ({
  kind: "down",
  key: value,
  code: value,
  keyCode: value === "Tab" ? 9 : 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

function fixture() {
  const items = signal<readonly SelectListItem<string>[]>([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
    { id: "c", label: "C" },
  ]);
  const current = signal<string | null>(null);
  const changes: string[] = [];
  const list = new SelectList<string>()
    .bindRows(items)
    .bindValue(current)
    .onChange((id) => {
      changes.push(id);
      current.set(id);
    });
  const renderer = new RecordingRenderer();
  const before = new WidgetNode("button");
  const after = new WidgetNode("button");
  const mounted = new WidgetNode("column")
    .append(before)
    .append(list)
    .append(after)
    .mount(renderer, "window");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const press = (value: string, shift = false) => inputs.key({ ...key(value), shift });
  const focusIds = () => renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  return { list, before, after, mounted, inputs, press, changes, renderer, focusIds };
}

test("the list is one Tab stop; its rows are not", () => {
  const { list, before, after, mounted, inputs, press, focusIds } = fixture();
  inputs.observeFocus({ id: before.id, focused: true });
  press("Tab");
  inputs.observeFocus({ id: list.id, focused: true });
  press("Tab");
  inputs.observeFocus({ id: after.id, focused: true });
  press("Tab", true);
  expect(focusIds()).toEqual([list.id, after.id, list.id]);
  mounted.dispose();
});

test("navigation keys move the selection through onChange and reveal the row", () => {
  const { list, mounted, inputs, press, changes, renderer } = fixture();
  inputs.observeFocus({ id: list.id, focused: true });
  expect(press("ArrowDown")).toMatchObject({ handled: true, nativeDefault: "suppress" });
  press("ArrowDown");
  press("End");
  press("ArrowDown");
  press("Home");
  press("ArrowUp");
  // The clamped presses at either end report no change.
  expect(changes).toEqual(["a", "b", "c", "a"]);
  const scrolled = renderer.commands.filter((c) => c.type === "scroll-into-view").map((c) => c.id);
  expect(scrolled.at(-1)).toBe(list.childNodes[0]!.id);
  expect(scrolled).toContain(list.childNodes[2]!.id);
  expect(press("Enter").response).toEqual({ type: "ignored" });
  mounted.dispose();
});

test("a double-click reports onDblClick from the same press as onChange", () => {
  const items = signal<readonly SelectListItem<string>[]>([{ id: "a", label: "A" }]);
  const current = signal<string | null>(null);
  const changes: string[] = [];
  const doubles: string[] = [];
  const list = new SelectList<string>()
    .bindRows(items)
    .bindValue(current)
    .onChange((id) => {
      changes.push(id);
      current.set(id);
    })
    .onItemDoubleClick((id) => void doubles.push(id));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "window");
  const row = list.childNodes[0];
  expect(row).toBeDefined();
  const press = (clickCount: number) =>
    renderer.emit({
      type: "press",
      id: row!.id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount,
      bounds: { left: 0, top: 0, right: 40, bottom: 16, width: 40, height: 16 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  press(1);
  expect(changes).toEqual(["a"]);
  expect(doubles).toEqual([]);
  press(2);
  expect(changes).toEqual(["a", "a"]);
  expect(doubles).toEqual(["a"]);
  mounted.dispose();
});

test("PageDown pages by the rows that fit in the scrolling viewport", () => {
  const { list, mounted, inputs, press, changes, renderer } = fixture();
  list.scrollY();
  inputs.observeFocus({ id: list.id, focused: true });
  press("Home");
  const rect = (height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 100, bottom: height, width: 100, height },
  });
  // The list scrolls itself: 40px of viewport over 20px rows is two rows.
  renderer.commandResults.push(rect(40), rect(20));
  press("PageDown");
  expect(changes).toEqual(["a", "c"]);
  mounted.dispose();
});

test("selectOnPress picks the row on pointer-down; its click only reports a double-click", () => {
  const items = signal<readonly SelectListItem<string>[]>([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  const current = signal<string | null>(null);
  const changes: string[] = [];
  const doubles: string[] = [];
  const list = new SelectList<string>()
    .bindRows(items)
    .bindValue(current)
    .selectOnPress()
    .onChange((id) => {
      changes.push(id);
      current.set(id);
    })
    .onItemDoubleClick((id) => void doubles.push(id));
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "window");
  const row = list.childNodes[1]!;
  const bounds = { left: 0, top: 16, right: 40, bottom: 32, width: 40, height: 16 };
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const pointer = (phase: "down" | "up", button = 0) =>
    renderer.emit({
      type: "pointer",
      id: row.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button,
      buttons: phase === "down" ? 1 : 0,
      clientX: 4,
      clientY: 20,
      movementX: 0,
      movementY: 0,
      pressure: phase === "down" ? 0.5 : 0,
      bounds,
      modifiers,
    });
  const click = (clickCount: number) =>
    renderer.emit({
      type: "press",
      id: row.id,
      button: 0,
      clientX: 4,
      clientY: 20,
      clickCount,
      bounds,
      modifiers,
    });
  pointer("down");
  // Picked before the button comes up (a drag starting here carries "b").
  expect(changes).toEqual(["b"]);
  pointer("up");
  click(1);
  expect(changes).toEqual(["b"]);
  pointer("down");
  pointer("up");
  click(2);
  expect(changes).toEqual(["b", "b"]);
  expect(doubles).toEqual(["b"]);
  // A secondary button does not pick.
  pointer("down", 2);
  expect(changes).toEqual(["b", "b"]);
  mounted.dispose();
});

test("the empty row shows the text `empty` sets, whenever it is set", () => {
  const list = new SelectList<string>().empty("Nothing here");
  const renderer = new RecordingRenderer();
  const mounted = list.mount(renderer, "window");
  expect(list.childNodes[0]!.state.content.text).toBe("Nothing here");
  list.empty("");
  mounted.flush();
  expect(list.childNodes[0]!.state.content.text).toBe("");
  mounted.dispose();
});
