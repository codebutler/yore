import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { signal } from "../reactive.ts";
import { RecordingRenderer, WidgetNode } from "../widget-kernel.ts";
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
  const items = signal<readonly SelectListItem[]>([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
    { id: "c", label: "C" },
  ]);
  const current = signal<string | null>(null);
  const changes: string[] = [];
  const list = new SelectList(items, current, {
    onChange: (id) => {
      changes.push(id);
      current.set(id);
    },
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
  const items = signal<readonly SelectListItem[]>([{ id: "a", label: "A" }]);
  const current = signal<string | null>(null);
  const changes: string[] = [];
  const doubles: string[] = [];
  const list = new SelectList(items, current, {
    onChange: (id) => {
      changes.push(id);
      current.set(id);
    },
    onDblClick: (id) => doubles.push(id),
  });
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
