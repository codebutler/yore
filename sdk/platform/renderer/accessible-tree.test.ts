// What a screen reader that follows the keyboard reads
// (`accessibleReadingFocus`).
import { expect, test } from "bun:test";
import { accessibleReadingFocus, type AccessibleNode } from "./accessible-tree.ts";
import type { WidgetId } from "./types.ts";

const id = (value: number) => value as WidgetId;
const node = (
  number: number,
  role: AccessibleNode["role"],
  more: Partial<AccessibleNode> = {},
): AccessibleNode => ({ id: id(number), role, name: "", children: [], ...more });

test("the focused widget is read, wherever it is", () => {
  const button = node(3, "button", { focused: true });
  const root = node(1, "group", { children: [node(2, "group"), button] });
  expect(accessibleReadingFocus([[root]])).toBe(id(3));
  expect(accessibleReadingFocus([[node(1, "group")]])).toBeNull();
});

test("of a list that is one Tab stop, the row the keyboard is on", () => {
  const rows = (more: Partial<AccessibleNode>) => [
    node(2, "option", { selected: true }),
    node(3, "option", more),
  ];
  const list = (children: readonly AccessibleNode[]) =>
    accessibleReadingFocus([[node(1, "listbox", { focused: true, children })]]);
  expect(list(rows({}))).toBe(id(2));
  expect(list(rows({ focusMark: true }))).toBe(id(3));
  expect(list([])).toBe(id(1));
});

test("a menu and a lock screen name what they have the keyboard on", () => {
  const field = node(9, "textbox", { focused: true });
  const menu = (active: number) =>
    node(1, "menu", { active: id(active), children: [node(2, "menuitem")] });
  expect(accessibleReadingFocus([[menu(2)], [field]])).toBe(id(2));
  // What is not there any more leaves the menu.
  expect(accessibleReadingFocus([[menu(7)], [field]])).toBe(id(1));
  // One that is not on top has not got the keyboard.
  expect(accessibleReadingFocus([[node(5, "dialog")], [field], [menu(2)]])).toBe(id(9));
});

test("a field names the suggestion that is chosen in another root", () => {
  const field = node(9, "textbox", { focused: true, active: id(4) });
  const list = node(3, "listbox", { children: [node(4, "option")] });
  expect(accessibleReadingFocus([[list], [field]])).toBe(id(4));
  expect(accessibleReadingFocus([[field]])).toBe(id(9));
});
