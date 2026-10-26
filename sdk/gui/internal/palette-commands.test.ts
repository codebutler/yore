import { expect, test } from "bun:test";
import {
  commandItems,
  menuCommands,
  mergeCommands,
  type PaletteCommand,
} from "./palette-commands.ts";
import { Menu } from "./menu-tree.ts";

test("a menu's runnable rows become commands, submenus walked with their path", async () => {
  const log: string[] = [];
  const view = new Menu("View");
  view.onOpen(() => view.replaceItems([new Menu("Locals").onClick(() => void log.push("locals"))]));
  const menu = new Menu().replaceItems([
    new Menu("New…").onClick(() => void log.push("new")),
    new Menu().separator(),
    new Menu("Recent").header(),
    new Menu("Undo")
      .shortcutHint("Ctrl+Z")
      .enabled(false)
      .onClick(() => void log.push("undo")),
    new Menu("Debug").replaceItems([
      new Menu("Step Into")
        .shortcutHint("F8")
        .icon("arrow-bar-down")
        .onClick(() => void log.push("step")),
      view,
    ]),
    new Menu("No action"),
    new Menu("Recents").inCommandPalette(false).replaceItems([new Menu("a.txt").onClick(() => {})]),
  ]);
  const commands = await menuCommands(menu);
  expect(commands.map((c) => [c.label, c.path, c.shortcut ?? null])).toEqual([
    ["New…", "", null],
    ["Step Into", "Debug", "F8"],
    ["Locals", "Debug ▸ View", null],
  ]);
  commands[2]!.run();
  expect(log).toEqual(["locals"]);
});

test("a command both sources carry is listed once, the first source's copy", () => {
  const run = () => {};
  const menu: PaletteCommand[] = [{ label: "Save…", path: "", run }];
  const actions: PaletteCommand[] = [
    { label: "save", path: "", shortcut: "Ctrl+S", run },
    { label: "Format Document", path: "", run },
  ];
  expect(mergeCommands(menu, actions).map((c) => c.label)).toEqual(["Save…", "Format Document"]);
});

test("palette rows carry the path as detail and the key hint; a pick runs it", () => {
  const log: string[] = [];
  const [row] = commandItems([
    { label: "Start", path: "Debug", shortcut: "F5", icon: "play", run: () => log.push("start") },
  ]);
  expect(row).toMatchObject({ label: "Start", detail: "Debug", shortcut: "F5", icon: "play" });
  row!.run();
  expect(log).toEqual(["start"]);
});
