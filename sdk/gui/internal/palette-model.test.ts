import { expect, test } from "bun:test";
import { Command } from "../commands.ts";
import { Menu, menuRows } from "./menu-tree.ts";
import {
  allCommandsList,
  curatedList,
  menuSubmenuList,
  searchRows,
  submenuList,
  systemSubmenuList,
  type PaletteList,
  type PaletteRow,
  type PaletteWindow,
} from "./palette-model.ts";

/** A window of these commands, the title list given. */
function windowOf(commands: readonly Command[], title: readonly string[] = []): PaletteWindow {
  return { commands: () => commands, getTitleCommands: () => title };
}

const cmd = (id: string, label: string, group = "") =>
  new Command(id, label).group(group).onRun(() => {});

/** A row as a short string: its kind, and the command's id where it has one. */
function shape(row: PaletteRow): string {
  switch (row.kind) {
    case "command":
      return `command:${row.command.id}`;
    case "header":
      return `header:${row.text}`;
    case "menu":
      return `menu:${row.row.label ?? ""}`;
    case "system":
      return `system:${row.submenu.title}`;
    default:
      return row.kind;
  }
}
const shapes = (list: PaletteList) => list.rows.map(shape);

const windowCommands = () => [
  cmd("window.minimize", "Minimize", "Window"),
  cmd("window.close", "Close", "Window"),
  cmd("window.command-palette", "Command Palette", "Window").shortcut("mod+shift+p"),
];

test("curated sections in order: the app's own, then All Commands", () => {
  const commands = [
    ...windowCommands(),
    cmd("doc.save", "Save…", "File"),
    cmd("doc.open", "Open…", "File"),
    cmd("print", "Print…", "File"),
    cmd("wrap", "Word Wrap", "View"),
    cmd("toolbar.show", "Hide Toolbar", "Toolbar"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("unplaced", "Unplaced"),
  ];
  const list = curatedList(windowOf(commands, ["print", "separator", "wrap", "missing"]));
  expect(list.title).toBeNull();
  // The app's own first, then the document's, then the system submenus.
  expect(shapes(list)).toEqual([
    "command:print",
    "separator",
    "command:wrap",
    "separator",
    "command:doc.save",
    "command:doc.open",
    "separator",
    "system:Edit",
    "system:Window",
    "all-commands",
  ]);
});

test("the Edit and Window commands are behind their submenus", () => {
  const commands = [
    ...windowCommands(),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("edit.undo", "Undo", "Edit"),
    cmd("edit.history", "History", "Edit"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
    cmd("print", "Print…"),
  ];
  const rows = curatedList(windowOf(commands, ["print"])).rows;
  const submenu = (title: string) => {
    const row = rows.find((r) => r.kind === "system" && r.submenu.title === title);
    if (row?.kind !== "system") throw new Error(`no ${title} row`);
    return systemSubmenuList(row.submenu);
  };
  // Undo, Redo and History lead the Edit submenu, ruled off from the rest.
  expect(shapes(submenu("Edit"))).toEqual([
    "back",
    "command:edit.undo",
    "command:edit.history",
    "separator",
    "command:edit.copy",
  ]);
  // The Toolbar commands are the Window submenu's, after its own.
  expect(shapes(submenu("Window"))).toEqual([
    "back",
    "command:window.minimize",
    "command:window.close",
    "separator",
    "command:toolbar.customize",
  ]);
  // Search reaches them: from the root, and from a list that holds their submenu.
  const win = windowOf(commands, ["print"]);
  expect(searchRows("copy", "everything", win).map((hit) => hit.label)).toEqual(["Copy"]);
  expect(searchRows("copy", allCommandsList(win), win).map((hit) => hit.label)).toEqual(["Copy"]);
  // A title list that names one leaves it in its submenu.
  expect(shapes(curatedList(windowOf(commands, ["edit.copy", "print"])))).toEqual([
    "command:print",
    "separator",
    "system:Edit",
    "system:Window",
  ]);
});

test("the Window commands earn no All Commands row: their submenu has them", () => {
  const full = [...windowCommands(), cmd("print", "Print…")];
  expect(shapes(curatedList(windowOf(full, ["print"])))).toEqual([
    "command:print",
    "separator",
    "system:Window",
  ]);
});

test("a window with nothing of its own opens on All Commands' rows", () => {
  const list = curatedList(windowOf([...windowCommands(), cmd("edit.copy", "Copy", "Edit")]));
  expect(list.title).toBeNull();
  expect(shapes(list)).toEqual(["system:Edit", "system:Window"]);
  // An app with commands but no title list: its groups first.
  const app = curatedList(windowOf([...windowCommands(), cmd("calc.clear", "Clear", "Calc")]));
  expect(shapes(app)).toEqual(["header:Calc", "command:calc.clear", "separator", "system:Window"]);
});

test("the Edit commands alone left out earn no All Commands row", () => {
  const edit = ["undo", "redo", "cut", "copy", "paste", "select-all"].map((op) =>
    cmd(`edit.${op}`, op, "Edit"),
  );
  const app = [...edit, cmd("calc.clear", "Clear")];
  expect(shapes(curatedList(windowOf(app, ["calc.clear"])))).toEqual([
    "command:calc.clear",
    "separator",
    "system:Edit",
  ]);
  // Search still reaches them.
  const hits = searchRows("copy", "everything", windowOf(app));
  expect(hits.map((hit) => shape(hit.row))).toContain("command:edit.copy");
  // One unplaced command of the app's own brings the row back.
  expect(shapes(curatedList(windowOf([...app, cmd("extra", "Extra")], ["calc.clear"])))).toContain(
    "all-commands",
  );
});

test("a document window's doc commands follow the app's; Undo and Redo are Edit's", () => {
  const document = [
    cmd("edit.undo", "Undo", "Edit"),
    cmd("edit.redo", "Redo", "Edit"),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("doc.new", "New", "File"),
    cmd("doc.open", "Open…", "File"),
  ];
  const full = [...document, ...windowCommands(), cmd("print", "Print…")];
  expect(shapes(curatedList(windowOf(full, ["print"])))).toEqual([
    "command:print",
    "separator",
    "command:doc.new",
    "command:doc.open",
    "separator",
    "system:Edit",
    "system:Window",
  ]);
});

test("all commands groups under headers", () => {
  const commands = [
    cmd("print", "Print…", "File"),
    ...windowCommands(),
    cmd("wrap", "Word Wrap"),
    cmd("doc.save", "Save…", "File"),
  ];
  const list = allCommandsList(windowOf(commands));
  expect(list.title).toBe("All Commands");
  // The app's groups first (the document's commands join their group after
  // the app's), then the system submenus.
  expect(shapes(list)).toEqual([
    "back",
    "header:File",
    "command:print",
    "command:doc.save",
    "header:Other",
    "command:wrap",
    "separator",
    "system:Window",
  ]);
});

test("submenus list their children under a back row", () => {
  const card = cmd("card", "Card").submenu([
    cmd("card.new", "New Card"),
    cmd("card.del", "Delete"),
  ]);
  const list = submenuList(card);
  expect(list.title).toBe("Card");
  expect(shapes(list)).toEqual(["back", "command:card.new", "command:card.del"]);
});

test("search flattens submenus and keeps disabled rows", () => {
  const card = cmd("card", "Card", "Card").submenu([
    cmd("card.new", "New Card", "Card"),
    cmd("card.del", "Delete Card", "Card").enabled(false),
  ]);
  const commands = [...windowCommands(), card, cmd("edit.copy", "Copy", "Edit")];
  const win = windowOf(commands);
  const hits = searchRows("card", "everything", win);
  expect(hits[0]!.label).toBe("Card");
  expect(hits.map((hit) => hit.label).sort()).toEqual([
    "Card",
    "Card ▸ Delete Card",
    "Card ▸ New Card",
  ]);
  const disabled = hits.find((hit) => hit.label === "Card ▸ Delete Card")!;
  expect(disabled.row.kind === "command" && disabled.row.command.isEnabled()).toBe(false);
  // Marks point into the shown label.
  expect(hits.find((hit) => hit.label === "Card ▸ New Card")!.marks).toHaveLength(4);
  // Commands outside every section are found by search.
  expect(searchRows("copy", "everything", win).map((hit) => hit.label)).toEqual(["Copy"]);
  // The palette does not list itself.
  expect(searchRows("palette", "everything", win)).toEqual([]);
  // A pushed list's search sees only that list.
  expect(searchRows("min", submenuList(card), win)).toEqual([]);
  expect(searchRows("new", submenuList(card), win).map((hit) => hit.label)).toEqual(["New Card"]);
});

test("a Menu submenu is a pushed list of menu rows, searched only once pushed", () => {
  const card = new Menu().replaceItems([
    new Menu("New Card").onClick(() => {}),
    new Menu().separator(),
    new Menu("Delete Card").onClick(() => {}),
  ]);
  const command = cmd("slide.card", "Card").submenu(card);
  const commands = [...windowCommands(), command];
  const win = windowOf(commands, ["slide.card"]);
  // The curated list holds commands only: the window has no menu of its own.
  expect(shapes(curatedList(win))).toEqual(["command:slide.card", "separator", "system:Window"]);
  const list = menuSubmenuList("Card", menuRows(card));
  expect(list.title).toBe("Card");
  expect(shapes(list)).toEqual(["back", "menu:New Card", "separator", "menu:Delete Card"]);
  // Search from the root sees the command, not the Menu's rows…
  expect(searchRows("new card", "everything", win)).toEqual([]);
  // …which it reaches once the list is pushed.
  expect(searchRows("new", list, win).map((hit) => hit.label)).toEqual(["New Card"]);
});

test("a submenu's children that are window commands too are listed once, under it", () => {
  // A Wren form adds every child command to its window, so their keys run
  // them (Address Book's File ▸ Open, File ▸ Print Directory).
  const open = cmd("fileOpen", "Open…", "File");
  const print = cmd("filePrint", "Print Directory", "File");
  const file = cmd("file", "File", "File").submenu([open, print]);
  const commands = [...windowCommands(), file, open, print];
  const win = windowOf(commands, ["file"]);
  // Search finds each child once, by its path.
  expect(searchRows("open", "everything", win).map((hit) => hit.label)).toEqual(["File ▸ Open…"]);
  expect(searchRows("print directory", "everything", win).map((hit) => hit.label)).toEqual([
    "File ▸ Print Directory",
  ]);
  // The title list reaches the children through File: they earn no All
  // Commands row (without the Window commands, there is none).
  expect(shapes(curatedList(windowOf([file, open, print], ["file"])))).toEqual(["command:file"]);
  // Unplaced, All Commands lists it as one row that opens its children (and
  // with nothing of the app's own, the root is those rows).
  const unplaced = windowOf(commands);
  expect(shapes(curatedList(unplaced))).toEqual(shapes(allCommandsList(unplaced)).slice(1));
  expect(shapes(allCommandsList(unplaced))).toEqual([
    "back",
    "header:File",
    "command:file",
    "separator",
    "system:Window",
  ]);
  expect(shapes(submenuList(file))).toEqual(["back", "command:fileOpen", "command:filePrint"]);
});

test("a child placed on its own in the title list is still its own row", () => {
  const open = cmd("fileOpen", "Open…", "File");
  const file = cmd("file", "File", "File").submenu([open]);
  const win = windowOf([...windowCommands(), file, open], ["fileOpen"]);
  // File itself is unplaced, so All Commands shows (and holds File).
  expect(shapes(curatedList(win))).toEqual([
    "command:fileOpen",
    "separator",
    "system:Window",
    "all-commands",
  ]);
});
