import { expect, test } from "bun:test";
import { commandItems, menuCommands, mergeCommands, type Command } from "./commands.ts";
import type { MenuItem } from "./internal/menu-engine.ts";

test("a menu's runnable rows become commands, submenus walked with their path", async () => {
  const log: string[] = [];
  const menu: MenuItem[] = [
    { label: "New…", action: () => log.push("new") },
    { separator: true },
    { header: "Recent" },
    { label: "Undo", shortcut: "Ctrl+Z", disabled: true, action: () => log.push("undo") },
    {
      label: "Debug",
      items: () => [
        {
          label: "Step Into",
          shortcut: "F8",
          iconName: "arrow-bar-down",
          run: () => log.push("step"),
        },
        {
          label: "View",
          items: async () => [{ label: "Locals", action: () => log.push("locals") }],
        },
      ],
    },
    { label: "No action" },
    { label: "Recents", noPalette: true, items: [{ label: "a.txt", action: () => {} }] },
  ];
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
  const menu: Command[] = [{ label: "Save…", path: "", run }];
  const actions: Command[] = [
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
  row!.id();
  expect(log).toEqual(["start"]);
});
