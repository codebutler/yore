import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WineDemo } from "./catalog.ts";
import { buildDemosView, type DemoRow } from "./catalog-view.ts";

const demo = (id: string, label: string, group: string): WineDemo => ({
  id,
  label,
  group,
  exe: `binaries/${id}.exe`,
});
const NOTEPAD = demo("notepad", "Notepad", "Classics");
const SOL = demo("sol", "Solitaire", "Games");
const rows: DemoRow[] = [
  { demo: NOTEPAD, installed: true },
  { demo: SOL, installed: false },
];

function build() {
  const calls: string[] = [];
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "wine-catalog" } });
  host.environment.mount(win);
  const view = buildDemosView(win, {
    groups: ["Classics", "Games"],
    onRun: (d) => calls.push("run:" + d.id),
    onRemove: (d) => calls.push("remove:" + d.id),
    onOpen: () => calls.push("open"),
  });
  view.handle.setRows(rows);
  return {
    win,
    view,
    calls,
    done: () => {
      view.dispose();
      host.environment.dispose();
    },
  };
}

test("the catalog declares its commands, an empty title list and the old toolbar", () => {
  const { win, done } = build();
  const open = requiredFixtureValue(
    win.command("berrrywine.open"),
    'the catalog declares its commands, an empty title list and the old toolbar requires win.command("berrrywine.open")',
  );
  expect([open.getLabel(), open.getIcon(), open.getShortcuts()]).toEqual([
    "Open Windows Program…",
    "folder",
    ["mod+o"],
  ]);
  expect(
    requiredFixtureValue(
      win.command("berrrywine.run"),
      'the catalog declares its commands, an empty title list and the old toolbar requires win.command("berrrywine.run")',
    ).getIcon(),
  ).toBe("play");
  expect(
    requiredFixtureValue(
      win.command("berrrywine.remove"),
      'the catalog declares its commands, an empty title list and the old toolbar requires win.command("berrrywine.remove")',
    ).getIcon(),
  ).toBe("trash");
  expect(
    requiredFixtureValue(
      win.command("berrrywine.category"),
      'the catalog declares its commands, an empty title list and the old toolbar requires win.command("berrrywine.category")',
    ).getIcon(),
  ).toBe("filter");
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "berrrywine.open",
    "berrrywine.run",
    "berrrywine.remove",
    "flexible-space",
    "berrrywine.category",
    "berrrywine.search",
    "berrrywine.view",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["berrrywine.search", "berrrywine.view"]);
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  done();
});

test("Run and Remove name the selected program and follow its installed state", () => {
  const { win, view, calls, done } = build();
  const run = requiredFixtureValue(
    win.command("berrrywine.run"),
    'Run and Remove name the selected program and follow its installed state requires win.command("berrrywine.run")',
  );
  const remove = requiredFixtureValue(
    win.command("berrrywine.remove"),
    'Run and Remove name the selected program and follow its installed state requires win.command("berrrywine.remove")',
  );
  // The first row (an installed program) is selected once the rows land.
  expect([run.getLabel(), run.isEnabled()]).toEqual(["Run Notepad", true]);
  expect([remove.getLabel(), remove.isEnabled()]).toEqual(["Remove Notepad", true]);
  run.run();
  remove.run();
  requiredFixtureValue(
    win.command("berrrywine.open"),
    'Run and Remove name the selected program and follow its installed state requires win.command("berrrywine.open")',
  ).run();
  expect(calls).toEqual(["run:notepad", "remove:notepad", "open"]);
  expect(view.handle.selectedDemo()?.id).toBe("notepad");

  // No rows: nothing is selected, so neither is available.
  view.handle.setRows([]);
  expect([run.getLabel(), run.isEnabled()]).toEqual(["Run Program", false]);
  expect([remove.getLabel(), remove.isEnabled()]).toEqual(["Remove Program", false]);

  // A program that is not installed can run but not be removed.
  view.handle.setRows([{ demo: SOL, installed: false }]);
  expect([run.isEnabled(), remove.isEnabled()]).toEqual([true, false]);
  done();
});

test("the category command is a radio submenu, checked once a category is chosen", async () => {
  const { win, done } = build();
  const category = requiredFixtureValue(
    win.command("berrrywine.category"),
    'the category command is a radio submenu, checked once a category is chosen requires win.command("berrrywine.category")',
  );
  expect(category.isChecked()).toBe(false);
  const menu = requiredFixtureValue(
    category.getSubmenu(),
    "the category command is a radio submenu, checked once a category is chosen requires category.getSubmenu()",
  );
  await sourceRows(menu);
  let items = menu.items();
  expect(items.map((r) => r.getText())).toEqual(["All categories", "Classics", "Games"]);
  expect(items.map((r) => r.isChecked())).toEqual([true, false, false]);
  items[2].click();
  expect(category.isChecked()).toBe(true);
  await sourceRows(menu);
  items = menu.items();
  expect(items.map((r) => r.isChecked())).toEqual([false, false, true]);
  // The selected program (Notepad) is filtered out, so nothing is selected.
  expect(
    requiredFixtureValue(
      win.command("berrrywine.run"),
      'the category command is a radio submenu, checked once a category is chosen requires win.command("berrrywine.run")',
    ).getLabel(),
  ).toBe("Run Program");
  items[0].click();
  expect(category.isChecked()).toBe(false);
  done();
});
