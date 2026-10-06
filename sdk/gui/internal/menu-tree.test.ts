// A Menu is a retained tree: rows are read at each open, an item sits in one
// submenu at a time, and a shortcut picks only an item the user could reach.

import { describe, expect, test, spyOn } from "bun:test";
import { Color } from "../../std/color.ts";
import { root, signal } from "../../std/signal.ts";
import { Menu, menuForShortcut, menuOpening, menuRows, watchMenu } from "./menu-tree.ts";
import type { MenuItem } from "./menu-engine.ts";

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

const submenu = (row: MenuItem) => menuRows(row.items as Menu);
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

  test("a row carries an icon, swatch, trailing glyph, indicator, header and keepOpen", () => {
    const root = new Menu();
    root
      .add(new Menu("Appearance").header())
      .add(new Menu("Light").indicator("radio").checked(true).keepOpen())
      .add(new Menu("Save").icon("px-save").trailingIcon("star-solid"))
      .add(new Menu("Yellow").swatch(Color.hex("#ffee00")))
      .add(new Menu("Recent").inCommandPalette(false).add(new Menu("a.txt")));
    const rows = menuRows(root);
    expect(rows[0]).toEqual({ header: "Appearance" });
    expect(rows[1]).toMatchObject({
      label: "Light",
      indicator: "radio",
      current: true,
      keepOpen: true,
    });
    expect(rows[2]).toMatchObject({ iconName: "save", trailingIconName: "star-solid" });
    expect(rows[3]!.swatch).toEqual(Color.hex("#ffee00"));
    expect(rows[4]).toMatchObject({ label: "Recent", noPalette: true });
  });

  test("a change reaches the menu the item sits in; a list change, its own", () => {
    const m = menus();
    const heard: string[] = [];
    watchMenu(m.root, () => heard.push("root"));
    watchMenu(m.file, () => heard.push("file"));
    m.open.text("Open…");
    expect(heard).toEqual(["file"]);
    heard.length = 0;
    m.recent.add(new Menu("Three"));
    // Recent's own list changed: its open submenu redraws; File's row for it
    // (a submenu before and after) does not.
    expect(heard).toEqual([]);
    heard.length = 0;
    m.view.checked(false);
    expect(heard).toEqual(["root"]);
    heard.length = 0;
    const stop = watchMenu(m.file, () => heard.push("again"));
    stop();
    m.file.add(new Menu("Close"));
    // File was a submenu already: the root's row for it is unchanged.
    expect(heard).toEqual(["file"]);
    heard.length = 0;
    // An item that becomes a submenu, or stops being one, redraws its row.
    const tools = new Menu("Tools");
    m.root.add(tools);
    heard.length = 0;
    tools.add(new Menu("Options"));
    expect(heard).toEqual(["root"]);
    heard.length = 0;
    tools.items()[0]!.visible(false);
    expect(heard).toEqual(["root"]);
  });

  test("a submenu that fills itself as it opens does not redraw the menu opening it", () => {
    const root = new Menu();
    const recent = new Menu("Recent");
    recent.onOpen(() => recent.replaceItems([new Menu("a.txt"), new Menu("b.txt")]));
    root.add(recent);
    const heard: string[] = [];
    watchMenu(root, () => heard.push("root"));
    menuOpening(recent);
    menuOpening(recent);
    expect(heard).toEqual([]);
  });

  test("onOpen fills a submenu before its rows are read", () => {
    const recent = new Menu("Recent");
    let n = 0;
    recent.onOpen(() => {
      recent.clear();
      n += 1;
      recent.add(new Menu(`file ${n}`));
    });
    const bar = new Menu().add(recent);
    // An empty item that fills itself still shows as a submenu.
    expect(menuRows(bar)[0]!.items).toBe(recent);
    menuOpening(recent);
    expect(menuRows(recent).map((r) => r.label)).toEqual(["file 1"]);
    menuOpening(recent);
    expect(menuRows(recent).map((r) => r.label)).toEqual(["file 2"]);
  });

  test("bound state follows its signal until the owner is disposed", () => {
    const on = signal(false);
    const enabled = signal(true);
    const item = new Menu("Snap");
    let dispose = () => {};
    root((d) => {
      dispose = d;
      item.bindChecked(on).bindEnabled(enabled);
    });
    const rows = () => menuRows(new Menu().add(item))[0]!;
    expect(rows().current).toBeUndefined();
    on.set(true);
    enabled.set(false);
    expect(rows()).toMatchObject({ current: true, disabled: true });
    dispose();
    on.set(false);
    expect(item.isChecked()).toBe(true);
  });
});

test("host menu actions await every asynchronous handler and preserve the failure object", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const failure = new Error("document save failed");
  const menu = new Menu().add(
    new Menu("Duplicate").onClick(() => first.promise).onClick(() => second.promise),
  );
  const row = menuRows(menu)[0]!;
  expect("action" in row && row.action).toBeTruthy();
  if (!("action" in row) || !row.action) throw new Error("Missing command");
  let settled = false;
  const result = Promise.resolve(row.action())
    .catch((error) => error)
    .finally(() => {
      settled = true;
    });
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    first.reject(failure);
    await Promise.resolve();
    expect(settled).toBe(false);
    second.resolve();
    expect(await result).toBe(failure);
    expect(log).toHaveBeenCalledWith("[menu] action rejected:", failure);
  } finally {
    log.mockRestore();
  }
});

test("menu observes a rejected asynchronous command", async () => {
  const failure = new Error("file operation rejected");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    new Menu("Delete")
      .onClick(async () => {
        throw failure;
      })
      .click();
    await Promise.resolve();
    expect(log).toHaveBeenCalledWith("[menu] action rejected:", failure);
  } finally {
    log.mockRestore();
  }
});

test("a synchronous menu failure still awaits previously admitted asynchronous work", async () => {
  const pending = Promise.withResolvers<void>();
  const failure = new Error("later callback failed");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const menu = new Menu().add(
      new Menu("Save")
        .onClick(() => pending.promise)
        .onClick(() => {
          throw failure;
        }),
    );
    const row = menuRows(menu)[0]!;
    if (!("action" in row) || !row.action) throw new Error("Missing command");
    let settled = false;
    const result = Promise.resolve(row.action())
      .catch((error) => error)
      .finally(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve();
    expect(await result).toBe(failure);
    expect(log).toHaveBeenCalledWith("[menu] action rejected:", failure);
  } finally {
    log.mockRestore();
  }
});
