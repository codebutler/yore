import { expect, test } from "bun:test";
import { findTitlebarMenuHooks } from "./check-titlebar-menus.mjs";

const lines = (source: string) => findTitlebarMenuHooks(source).map((hit) => hit.line);

test("each titlebar-menu hook is reported with its line", () => {
  const source = [
    "const cfg = {", // 1
    "  extraMenuItems: (win) => [],", // 2
    "};", // 3
    "installAuxiliaryTitleMenu(win, menu);", // 4
    "mountWindow({ app: 'x', titleMenu: true });", // 5
    "win.menu(new Menu());", // 6
    "cx.window.menu(file);", // 7
    'const bar = new Button("File")', // 8
    '  .look("tool")', // 9
    "  .menu(fileMenu);", // 10
    "new Button('Emulation').menu(emulation);", // 11
    'new Button("Movie").look("tool").menu(movie);', // 12
    'const w = new Window({ frame: { name: "x" } })', // 13
    '  .title("Notes")', // 14
    "  .menu(file);", // 15
  ].join("\n");
  expect(lines(source)).toEqual([2, 4, 5, 6, 7, 8, 11, 12, 13]);
  for (const hit of findTitlebarMenuHooks(source))
    expect(hit.message).toContain(".claude/rules/gui-apps.md");
});

test("every menubar label is banned", () => {
  for (const label of ["File", "Edit", "View", "Help", "Movie", "Emulation"])
    expect(lines(`new Button("${label}").menu(m);`)).toEqual([1]);
});

test("a clean source passes", () => {
  const source = [
    "window.titleCommands(['app.print', 'separator']);",
    "window.addCommand(new Command('app.print', 'Print…'));",
    "const doc = documentTitleMenu(win);",
    'new Button("Align").look("tool").menu(alignMenu);',
    'new Button().look("tool").icon("add").menu(addMenu);',
    'new Button("View").minW(0);', // a menubar label with no menu (Version History)
    'const viewBtn = new Button("View").minW(0).onClick(() => show());',
    "button.menu(menu);",
    "openMenu({ menu, x, y });",
    "window.popupMenu(menu);",
    "dock.panelsButton();",
    "new Select().entries(rows);",
    "tray.add({ id, menu });",
    "command.toolButton().menu(menu);",
    "// win.menu(menu) and extraMenuItems are gone",
    " * titleMenu: true used to be an option",
  ].join("\n");
  expect(findTitlebarMenuHooks(source)).toEqual([]);
});

test("a menubar Button's chain ends where the chain does", () => {
  // A plain "Edit" button beside a menu button: the menu is not the Edit button's.
  const row =
    'row.children([new Button("Edit").onClick(save), new Button().icon("more").menu(m)]);';
  expect(findTitlebarMenuHooks(row)).toEqual([]);
  const nested = 'new Button("Help").onClick(() => other.menu(m)).tooltip("Help");';
  expect(findTitlebarMenuHooks(nested)).toEqual([]);
  // A Window built in place may take commands, not a menu.
  expect(findTitlebarMenuHooks('new Window().title("x").popupMenu(m);')).toEqual([]);
});

test("a menubar Button's chain stops at the end of its statement", () => {
  const source = ['const view = new Button("View").minW(0);', "other.menu(m);"].join("\n");
  expect(findTitlebarMenuHooks(source)).toEqual([]);
});

test("a trailing comment is not code", () => {
  expect(findTitlebarMenuHooks("save(); // win.menu(m) used to be here")).toEqual([]);
  expect(findTitlebarMenuHooks('const url = "http://x"; win.menu(m);').map((h) => h.line)).toEqual([
    1,
  ]);
  // An apostrophe in a comment inside a chain does not hide its `.menu(`.
  const chain = ['new Button("File")', '  .look("tool") // don\'t', "  .menu(file);"].join("\n");
  expect(findTitlebarMenuHooks(chain).map((h) => h.line)).toEqual([1]);
});

test("Wren: a menubar Button is rejected; other menus pass", () => {
  const wren = (source: string) => findTitlebarMenuHooks(source, "wren").map((h) => h.line);
  for (const label of ["File", "Edit", "View", "Help", "Movie", "Emulation"])
    expect(wren(`var b = Button.new("${label}").menu(m)`)).toEqual([1]);
  const source = [
    'var file = Button.new("File")', // 1
    '  .tooltip("File")', // 2
    "  .menu(fileMenu)", // 3
    'var edit = Button.new("Edit").onClick {|e| save() }.menu = editMenu', // 4
    'var align = Button.new("Align").menu(alignMenu)', // 5
    'var view = Button.new("View").onClick {|e| other.menu(m) }', // 6
    "panelsButton.menu(dock.viewMenu())", // 7
    '// Button.new("Help").menu(help)', // 8
    'var help = Button.new("Help") // .menu(help)', // 9
  ].join("\n");
  expect(wren(source)).toEqual([1, 4]);
  // TypeScript-only rules do not apply to Wren.
  expect(wren("win.menu(m)")).toEqual([]);
});
