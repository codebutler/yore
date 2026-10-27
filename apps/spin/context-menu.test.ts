import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { spinTreeMenu } from "./context-menu.ts";
import { newItemDir, surfTargetPage } from "./store.ts";
import { SITE_ROOT } from "../../sdk/system/web/config.ts";
import { buildSpinView } from "./view.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "spin-context", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "spin-context");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function setup() {
  const win = recordingWindow();
  const view = buildSpinView(win);
  const calls: string[] = [];
  const rows = {
    rename: () => void calls.push("rename"),
    duplicate: () => void calls.push("duplicate"),
    remove: () => void calls.push("remove"),
  };
  // The commands' real handlers open dialogs and the preview; count the runs
  // instead (a row calls its command's run()).
  for (const id of ["spin.new-page", "spin.new-folder", "spin.open-in-surf"]) {
    const command = win.command(id)!;
    command.run = () => {
      calls.push(id);
      return true;
    };
  }
  return { win, view, calls, rows };
}

const label = (item: { isSeparator(): boolean; getText(): string }) =>
  item.isSeparator() ? "-" : item.getText();

test("a folder's menu has New Page and New Folder as the commands' rows", () => {
  const { win, view, rows } = setup();
  const items = spinTreeMenu(win, "branch", rows).items();
  expect(items.map(label)).toEqual(["New Page", "New Folder", "-", "Rename", "Delete"]);
  for (const [index, id] of [
    [0, "spin.new-page"],
    [1, "spin.new-folder"],
  ] as const) {
    const command = win.command(id)!;
    expect(items[index]!.getIcon()).toBe(command.getIcon());
    expect(items[index]!.isEnabled()).toBe(command.isEnabled());
  }
  view.dispose();
});

test("a page's menu has Open in Surf as the command's row; the rest are object rows", () => {
  const { win, view, rows } = setup();
  const items = spinTreeMenu(win, "leaf", rows).items();
  expect(items.map(label)).toEqual(["Open in Surf", "Rename", "Duplicate", "-", "Delete"]);
  expect(items[0]!.getIcon()).toBe(win.command("spin.open-in-surf")!.getIcon());
  view.dispose();
});

test("the empty area's menu is New Page and New Folder", () => {
  const { win, view, rows } = setup();
  expect(spinTreeMenu(win, "root", rows).items().map(label)).toEqual(["New Page", "New Folder"]);
  view.dispose();
});

test("choosing a command row runs its command once; an object row runs its own action", () => {
  const { win, view, calls, rows } = setup();
  const folder = spinTreeMenu(win, "branch", rows).items();
  folder[0]!.click();
  folder[1]!.click();
  folder[3]!.click();
  folder[4]!.click();
  expect(calls.filter((c) => c.startsWith("spin."))).toEqual(["spin.new-page", "spin.new-folder"]);
  expect(calls.filter((c) => !c.startsWith("spin."))).toEqual(["rename", "remove"]);
  const page = spinTreeMenu(win, "leaf", rows).items();
  page[0]!.click();
  page[2]!.click();
  expect(calls.filter((c) => c === "spin.open-in-surf")).toEqual(["spin.open-in-surf"]);
  expect(calls).toContain("duplicate");
  view.dispose();
});

test("a row follows its command's enabled state", () => {
  const { win, view, rows } = setup();
  const command = win.command("spin.new-page")!;
  const row = spinTreeMenu(win, "root", rows).items()[0]!;
  expect(row.isEnabled()).toBe(true);
  command.enabled(false);
  expect(row.isEnabled()).toBe(false);
  command.enabled(true);
  expect(row.isEnabled()).toBe(true);
  view.dispose();
});

const pages = [
  { path: "/Home/Site/index.md", name: "index.md" },
  { path: "/Home/Site/docs/a.md", name: "a.md" },
];

test("Open in Surf shows the page selected in the tree, not the one still loading", () => {
  // Right-clicking a.md selects it at once; the open page is still index.md.
  expect(surfTargetPage("/Home/Site/docs/a.md", pages, "/Home/Site/index.md")).toBe(
    "/Home/Site/docs/a.md",
  );
  // A folder selection is no page: the open page stands.
  expect(surfTargetPage("/Home/Site/docs", pages, "/Home/Site/index.md")).toBe(
    "/Home/Site/index.md",
  );
  expect(surfTargetPage(null, pages, null)).toBeNull();
});

test("New Page and New Folder land in the selected folder, else beside the open page", () => {
  expect(newItemDir("/Home/Site/docs", "/Home/Site/index.md")).toBe("/Home/Site/docs");
  expect(newItemDir(null, "/Home/Site/docs/a.md")).toBe("/Home/Site/docs");
  expect(newItemDir(null, null)).toBe(SITE_ROOT);
  // The empty area's menu selects the site root itself.
  expect(newItemDir(SITE_ROOT, "/Home/Site/docs/a.md")).toBe(SITE_ROOT);
});
