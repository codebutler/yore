import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Command } from "../commands.ts";
import { Menu, menuRows } from "./menu-tree.ts";
import {
  curatedList,
  groupList,
  menuSubmenuList,
  paletteGroups,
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
    case "group":
      return `group:${row.group.title}`;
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

/** A group's page, by its title. */
function page(win: PaletteWindow, title: string): PaletteList {
  const group = paletteGroups(win).find((g) => g.title === title);
  if (!group) throw new Error(`no ${title} group`);
  return groupList(group);
}

test("the root is the app's picks, then a page per group: the app's, then File, Edit, Window", () => {
  const commands = [
    ...windowCommands(),
    cmd("doc.save", "Save…", "File"),
    cmd("doc.open", "Open…", "File"),
    cmd("speak", "Speak", "Speech"),
    cmd("voice", "Voice", "Speech"),
    cmd("wrap", "Word Wrap", "View"),
    cmd("preview", "Preview", "View"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("loose", "Loose"),
  ];
  const list = curatedList(windowOf(commands, ["wrap", "separator", "speak", "voice", "missing"]));
  expect(list.title).toBeNull();
  // Speech's every command is a pick, so it has no page; View still holds
  // Preview. No headers, no All Commands.
  expect(shapes(list)).toEqual([
    "command:wrap",
    "separator",
    "command:speak",
    "command:voice",
    "separator",
    "group:View",
    "group:Other",
    "group:File",
    "group:Edit",
    "group:Window",
  ]);
  // A page lists its whole group, the picks included.
  expect(shapes(page(windowOf(commands), "View"))).toEqual([
    "back",
    "separator",
    "command:wrap",
    "command:preview",
  ]);
});

test("the Edit and Window commands are always in their pages", () => {
  const commands = [
    ...windowCommands(),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("edit.undo", "Undo", "Edit"),
    cmd("edit.history", "History", "Edit"),
    cmd("find", "Find…", "Edit"),
    cmd("toolbar.customize", "Customize Toolbar…", "Toolbar"),
    cmd("print", "Print…"),
  ];
  const win = windowOf(commands, ["print"]);
  // Undo, Redo and History lead Edit, then its other system commands, then
  // the app's own commands in that group.
  expect(shapes(page(win, "Edit"))).toEqual([
    "back",
    "separator",
    "command:edit.undo",
    "command:edit.history",
    "separator",
    "command:edit.copy",
    "separator",
    "command:find",
  ]);
  // The Toolbar commands are the Window page's, after its own.
  expect(shapes(page(win, "Window"))).toEqual([
    "back",
    "separator",
    "command:window.minimize",
    "command:window.close",
    "separator",
    "command:toolbar.customize",
  ]);
  // A title list that names one leaves it in its page.
  expect(shapes(curatedList(windowOf(commands, ["edit.copy", "print"])))).toEqual([
    "command:print",
    "separator",
    "group:Edit",
    "group:Window",
  ]);
  // Search reaches them: from the root, and from a list that holds their page.
  expect(searchRows("copy", "everything", win).map((hit) => hit.label)).toEqual(["Copy"]);
  expect(searchRows("copy", curatedList(win), win).map((hit) => hit.label)).toEqual(["Copy"]);
});

test("a window with no picks opens on its group pages", () => {
  expect(
    shapes(curatedList(windowOf([...windowCommands(), cmd("edit.copy", "Copy", "Edit")]))),
  ).toEqual(["group:Edit", "group:Window"]);
  const app = curatedList(windowOf([...windowCommands(), cmd("calc.clear", "Clear", "Calc")]));
  expect(shapes(app)).toEqual(["group:Calc", "group:Window"]);
});

test("a document window's doc commands are the File page, with the app's File commands", () => {
  const commands = [
    cmd("edit.undo", "Undo", "Edit"),
    cmd("doc.new", "New", "File"),
    cmd("print", "Print…", "File"),
    cmd("doc.open", "Open…", "File"),
    ...windowCommands(),
  ];
  const win = windowOf(commands);
  expect(shapes(curatedList(win))).toEqual(["group:File", "group:Edit", "group:Window"]);
  expect(shapes(page(win, "File"))).toEqual([
    "back",
    "separator",
    "command:doc.new",
    "command:doc.open",
    "separator",
    "command:print",
  ]);
});

test("submenus list their children under a back row and a rule", () => {
  const card = cmd("card", "Card").submenu([
    cmd("card.new", "New Card"),
    cmd("card.del", "Delete"),
  ]);
  const list = submenuList(card);
  expect(list.title).toBe("Card");
  expect(shapes(list)).toEqual(["back", "separator", "command:card.new", "command:card.del"]);
});

test("search flattens submenus and keeps disabled rows", () => {
  const card = cmd("card", "Card", "Card").submenu([
    cmd("card.new", "New Card", "Card"),
    cmd("card.del", "Delete Card", "Card").enabled(false),
  ]);
  const commands = [...windowCommands(), card, cmd("edit.copy", "Copy", "Edit")];
  const win = windowOf(commands);
  const hits = searchRows("card", "everything", win);
  expect(hits[0].label).toBe("Card");
  expect(hits.map((hit) => hit.label).sort()).toEqual([
    "Card",
    "Card ▸ Delete Card",
    "Card ▸ New Card",
  ]);
  const disabled = requiredFixtureValue(
    hits.find((hit) => hit.label === "Card ▸ Delete Card"),
    'search flattens submenus and keeps disabled rows requires hits.find((hit) => hit.label === "Card ▸ Delete Card")',
  );
  expect(disabled.row.kind === "command" && disabled.row.command.isEnabled()).toBe(false);
  // Marks point into the shown label.
  expect(
    requiredFixtureValue(
      hits.find((hit) => hit.label === "Card ▸ New Card"),
      'search flattens submenus and keeps disabled rows requires hits.find((hit) => hit.label === "Card ▸ New Card")',
    ).marks,
  ).toHaveLength(4);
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
  expect(shapes(curatedList(win))).toEqual(["command:slide.card", "separator", "group:Window"]);
  const list = menuSubmenuList("Card", menuRows(card));
  expect(list.title).toBe("Card");
  expect(shapes(list)).toEqual([
    "back",
    "separator",
    "menu:New Card",
    "separator",
    "menu:Delete Card",
  ]);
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
  // The title list reaches the children through File: its group has no
  // page (without the Window commands, the root is File alone).
  expect(shapes(curatedList(windowOf([file, open, print], ["file"])))).toEqual(["command:file"]);
  // Unplaced, its group's page lists it as one row that opens its children.
  const unplaced = windowOf(commands);
  expect(shapes(curatedList(unplaced))).toEqual(["group:File", "group:Window"]);
  expect(shapes(page(unplaced, "File"))).toEqual(["back", "separator", "command:file"]);
  expect(shapes(submenuList(file))).toEqual([
    "back",
    "separator",
    "command:fileOpen",
    "command:filePrint",
  ]);
});

test("a child placed on its own in the title list is still its own row", () => {
  const open = cmd("fileOpen", "Open…", "File");
  const file = cmd("file", "File", "File").submenu([open]);
  const win = windowOf([...windowCommands(), file, open], ["fileOpen"]);
  // File itself is unplaced, so its group's page shows (and holds File).
  expect(shapes(curatedList(win))).toEqual([
    "command:fileOpen",
    "separator",
    "group:File",
    "group:Window",
  ]);
});

test("app.about sits directly at the foot of the palette root, never in a group page, and is searchable", () => {
  const about = cmd("app.about", "About Text", "App");
  const commands = [
    ...windowCommands(),
    cmd("edit.copy", "Copy", "Edit"),
    cmd("wrap", "Word Wrap", "View"),
    about,
  ];
  const win = windowOf(commands, ["wrap", "app.about"]);
  // Excluded from paletteGroups (no "App" or "Other" page) and from picks.
  expect(paletteGroups(win).map((g) => g.title)).toEqual(["View", "Edit", "Window"]);
  // Placed at the bottom of the root list after a rule.
  expect(shapes(curatedList(win))).toEqual([
    "command:wrap",
    "separator",
    "group:Edit",
    "group:Window",
    "separator",
    "command:app.about",
  ]);
  // Search finds it both from "everything" and from the root list.
  expect(searchRows("about", "everything", win).map((hit) => hit.label)).toEqual(["About Text"]);
  expect(searchRows("about", curatedList(win), win).map((hit) => hit.label)).toEqual([
    "About Text",
  ]);
});

test("a hidden command is in no page and no search, and comes back when shown", () => {
  const card = cmd("card", "Card", "Card").submenu([
    cmd("card.new", "New Card", "Card"),
    cmd("card.del", "Delete Card", "Card").visible(false),
  ]);
  const post = cmd("post.delete", "Delete Post", "Post").visible(false);
  const win = windowOf([...windowCommands(), card, post], ["post.delete"]);
  expect(searchRows("delete", "everything", win)).toEqual([]);
  expect(shapes(submenuList(card))).toContain("command:card.new");
  expect(shapes(submenuList(card))).not.toContain("command:card.del");
  expect(shapes(curatedList(win))).not.toContain("command:post.delete");
  post.visible(true);
  expect(shapes(curatedList(win))).toContain("command:post.delete");
  expect(searchRows("delete post", "everything", win).map((hit) => hit.label)).toEqual([
    "Delete Post",
  ]);
});
