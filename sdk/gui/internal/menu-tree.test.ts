// A Menu is a retained tree: rows are read at each open, an item sits in one
// submenu at a time, and a shortcut picks only an item the user could reach.

import { describe, expect, test } from "bun:test";
import { Menu, menuForShortcut, menuRows } from "./menu-tree.ts";
import type { MenuItem } from "../menu.ts";

/** File (New, -, Open, Recent ▸ One, Two), View (Status Bar ✓). */
function menus() {
  const item = (text: string) => new Menu(text);
  const m = {
    root: new Menu(),
    file: item("File"),
    fileNew: item("New"),
    sep: new Menu().separator(),
    open: item("Open").shortcut("Ctrl+O"),
    recent: item("Recent"),
    one: item("One").tag("/Home/one.txt"),
    two: item("Two"),
    view: item("View"),
    status: item("Status Bar").checked(true),
  };
  m.root.add(m.file).add(m.view);
  m.file.add(m.fileNew).add(m.sep).add(m.open).add(m.recent);
  m.recent.add(m.one).add(m.two);
  m.view.add(m.status);
  return m;
}

const submenu = (row: MenuItem) => (row.items as () => MenuItem[])();
const labels = (rows: MenuItem[]) => rows.map((r) => (r.separator ? "-" : r.label));
const stroke = (key: string, ctrl = false) => ({
  key,
  code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key,
  ctrl,
  meta: false,
  alt: false,
  shift: false,
});

describe("Menu", () => {
  test("rows: checks, shortcuts, submenus; hidden items and stray separators go", () => {
    const m = menus();
    const top = menuRows(m.root);
    expect(labels(top)).toEqual(["File", "View"]);
    const file = submenu(top[0]!);
    expect(labels(file)).toEqual(["New", "-", "Open", "Recent"]);
    expect(file[2]!.shortcut).toBe("Ctrl+O");
    expect(submenu(top[1]!)[0]).toMatchObject({ label: "Status Bar", current: true });
    // Hiding New leaves the separator first: it goes too. A change shows at
    // the next open.
    m.fileNew.visible(false);
    m.open.enabled(false);
    const after = submenu(menuRows(m.root)[0]!);
    expect(labels(after)).toEqual(["Open", "Recent"]);
    expect(after[0]!.disabled).toBe(true);
  });

  test("a pick runs the item's Click handlers", () => {
    const m = menus();
    const seen: string[] = [];
    m.open.onClick(() => seen.push("open")).onClick(() => seen.push("again"));
    (submenu(menuRows(m.root)[0]!)[2]!.action as () => void)();
    m.open.click();
    expect(seen).toEqual(["open", "again", "open", "again"]);
  });

  test("properties are values; a bad shortcut or a separator's text is refused", () => {
    const m = menus();
    m.open.text("Open…");
    expect(m.open.getText()).toBe("Open…");
    expect(String(m.open)).toBe("Open…");
    expect(() => m.open.shortcut("Q")).toThrow(/Ctrl or Alt/);
    expect(m.open.shortcut("ctrl+shift+o").getShortcut()).toBe("Ctrl+Shift+O");
    expect(m.open.shortcut(null).getShortcut()).toBeNull();
    expect(() => m.sep.text("x")).toThrow(/separator/);
    expect(() => m.sep.add(new Menu("x"))).toThrow(/separator/);
    expect(m.one.getTag()).toBe("/Home/one.txt");
  });

  test("a shortcut picks only a reachable item", () => {
    const m = menus();
    expect(menuForShortcut(m.root, stroke("o", true))).toBe(m.open);
    expect(menuForShortcut(m.root, stroke("o"))).toBeNull();
    m.file.enabled(false);
    expect(menuForShortcut(m.root, stroke("o", true))).toBeNull();
    m.file.enabled(true);
    m.open.visible(false);
    expect(menuForShortcut(m.root, stroke("o", true))).toBeNull();
  });

  test("an item moves between submenus; nothing goes inside itself", () => {
    const m = menus();
    const made = new Menu("Three");
    m.recent.add(made);
    expect(m.recent.items()).toEqual([m.one, m.two, made]);
    m.view.add(made, 0);
    expect(m.recent.items()).toEqual([m.one, m.two]);
    expect(m.view.items()).toEqual([made, m.status]);
    expect(() => m.one.add(m.file)).toThrow(/its own submenu/);
    expect(() => m.file.add(m.file)).toThrow(/its own submenu/);
    m.view.remove(m.status);
    expect(m.view.items()).toEqual([made]);
    m.recent.clear();
    expect(m.recent.items()).toEqual([]);
    // A cleared item can go elsewhere.
    m.view.add(m.one);
    expect(m.view.items()).toEqual([made, m.one]);
  });
});
