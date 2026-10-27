import { expect, test } from "bun:test";
import { Command } from "../commands.ts";
import { Menu, menuRows } from "./menu-tree.ts";
import {
  allCommandsList,
  curatedList,
  menuSubmenuList,
  searchRows,
  submenuList,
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

test("curated sections in order", () => {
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
  expect(shapes(list)).toEqual([
    "command:doc.save",
    "command:doc.open",
    "separator",
    "command:print",
    "separator",
    "command:wrap",
    "separator",
    "command:toolbar.show",
    "command:toolbar.customize",
    "separator",
    "command:window.minimize",
    "command:window.close",
    "separator",
    "all-commands",
  ]);
});

test("a window with only Window commands has no All Commands", () => {
  expect(shapes(curatedList(windowOf(windowCommands())))).toEqual([
    "command:window.minimize",
    "command:window.close",
  ]);
  // Every command already in a section: no All Commands either.
  const full = [...windowCommands(), cmd("print", "Print…")];
  expect(shapes(curatedList(windowOf(full, ["print"])))).toEqual([
    "command:print",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
});

test("the Edit commands alone left out earn no All Commands row (Calc)", () => {
  const edit = ["undo", "redo", "cut", "copy", "paste", "select-all"].map((op) =>
    cmd(`edit.${op}`, op, "Edit"),
  );
  const calc = [...windowCommands(), ...edit, cmd("calc.clear", "Clear")];
  expect(shapes(curatedList(windowOf(calc, ["calc.clear"])))).toEqual([
    "command:calc.clear",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
  // Search still reaches them.
  const hits = searchRows("copy", "everything", windowOf(calc));
  expect(hits.map((hit) => shape(hit.row))).toContain("command:edit.copy");
  // One unplaced command of the app's own brings the row back.
  expect(shapes(curatedList(windowOf([...calc, cmd("extra", "Extra")], ["calc.clear"])))).toContain(
    "all-commands",
  );
});

test("a document window's Document section is Undo, Redo, then its doc commands", () => {
  const document = [
    cmd("edit.undo", "Undo", "Edit"),
    cmd("edit.redo", "Redo", "Edit"),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("doc.new", "New", "File"),
    cmd("doc.open", "Open…", "File"),
  ];
  const full = [...document, ...windowCommands(), cmd("print", "Print…")];
  expect(shapes(curatedList(windowOf(full, ["print"])))).toEqual([
    "command:edit.undo",
    "command:edit.redo",
    "command:doc.new",
    "command:doc.open",
    "separator",
    "command:print",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
  // A window without doc commands leaves Undo and Redo to a search.
  expect(shapes(curatedList(windowOf([...windowCommands(), document[0]!])))).toEqual([
    "command:window.minimize",
    "command:window.close",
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
  expect(shapes(list)).toEqual([
    "back",
    "header:File",
    "command:print",
    "command:doc.save",
    "header:Window",
    "command:window.minimize",
    "command:window.close",
    "header:Other",
    "command:wrap",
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
  expect(shapes(curatedList(win))).toEqual([
    "command:slide.card",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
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
  // The title list reaches the children through File: no All Commands row.
  expect(shapes(curatedList(win))).toEqual([
    "command:file",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
  // Unplaced, the submenu earns the row, and All Commands lists it as one
  // row that opens its children.
  const unplaced = windowOf(commands);
  expect(shapes(curatedList(unplaced)).at(-1)).toBe("all-commands");
  expect(shapes(allCommandsList(unplaced))).toEqual([
    "back",
    "header:Window",
    "command:window.minimize",
    "command:window.close",
    "header:File",
    "command:file",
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
    "command:window.minimize",
    "command:window.close",
    "separator",
    "all-commands",
  ]);
});
