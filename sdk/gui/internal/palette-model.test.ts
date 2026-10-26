import { expect, test } from "bun:test";
import { Command } from "../commands.ts";
import { Menu, menuRows } from "./menu-tree.ts";
import {
  allCommandsList,
  curatedList,
  readLegacyMenu,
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
    case "legacy":
      return `legacy:${row.row.label ?? ""}`;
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

test("a window with only Window commands has no Toolbar rows and no All Commands", () => {
  const commands = [
    ...windowCommands(),
    cmd("toolbar.show", "Hide Toolbar", "Toolbar"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
  ];
  expect(shapes(curatedList(windowOf(commands)))).toEqual([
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
    "separator",
    "all-commands",
  ]);
  // A window without doc commands leaves Undo and Redo to All Commands.
  expect(shapes(curatedList(windowOf([...windowCommands(), document[0]!])))).toEqual([
    "command:window.minimize",
    "command:window.close",
    "separator",
    "all-commands",
  ]);
});

test("doc and edit commands alone are no commands of the window's own: no Toolbar rows", () => {
  const commands = [
    ...document2(),
    ...windowCommands(),
    cmd("toolbar.show", "Hide Toolbar", "Toolbar"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
  ];
  const rows = shapes(curatedList(windowOf(commands)));
  expect(rows).not.toContain("command:toolbar.show");
  expect(rows).not.toContain("command:toolbar.customize");
});

function document2(): Command[] {
  return [
    cmd("edit.undo", "Undo", "Edit"),
    cmd("edit.redo", "Redo", "Edit"),
    cmd("doc.new", "New", "File"),
  ];
}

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

test("legacy menu rows appear as a section", async () => {
  const log: string[] = [];
  const recents = new Menu("Recents").inCommandPalette(false);
  recents.onOpen(() => recents.replaceItems([new Menu("a.txt").onClick(() => {})]));
  const menu = new Menu().replaceItems([
    new Menu("Print…").onClick(() => void log.push("print")),
    new Menu().separator(),
    new Menu("Card").replaceItems([new Menu("New Card").onClick(() => void log.push("new"))]),
    recents,
  ]);
  const legacy = await readLegacyMenu(menu);
  const commands = [...windowCommands(), cmd("doc.save", "Save…")];
  const list = curatedList(windowOf(commands, []), legacy.rows);
  expect(shapes(list)).toEqual([
    "command:doc.save",
    "separator",
    "legacy:Print…",
    "separator",
    "legacy:Card",
    "legacy:Recents",
    "separator",
    "command:window.minimize",
    "command:window.close",
  ]);
  // Search reaches legacy rows, submenus flattened; rows out of the palette stay out.
  const hits = searchRows("new", "everything", windowOf(commands), legacy.leaves);
  expect(hits.map((hit) => hit.label)).toEqual(["Card ▸ New Card"]);
  expect(searchRows("a.txt", "everything", windowOf(commands), legacy.leaves)).toEqual([]);
  // The legacy rows are the menu's own.
  expect(menuRows(menu)[0]!.label).toBe("Print…");
});
