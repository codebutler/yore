import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, expect, test } from "bun:test";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Tree, Widget, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { spinTreeMenu } from "./context-menu.ts";
import { newItemDir, surfTargetPage } from "./store.ts";
import { vfsFolder } from "../../sdk/system/files/internal/vfs-folders.ts";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { buildSpinView } from "./view.ts";

const environments: Array<ReturnType<typeof recordingEnvironment>> = [];
afterAll(() => {
  for (const host of environments) host.environment.dispose();
});
function recordingWindow(): Window {
  const root = new Window({ frame: { name: "spin-context", noTitlebar: true, noResize: true } });
  const host = recordingEnvironment();
  environments.push(host);
  host.environment.mount(root);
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
    const command = requiredFixtureValue(
      win.command(id),
      "apps/spin/context-menu.test.ts requires win.command(id)",
    );
    command.run = () => {
      calls.push(id);
      return true;
    };
  }
  return { win, view, calls, rows };
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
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
    const command = requiredFixtureValue(
      win.command(id),
      "a folder's menu has New Page and New Folder as the commands' rows requires win.command(id)",
    );
    expect(items[index].getIcon()).toBe(command.getIcon());
    expect(items[index].isEnabled()).toBe(command.isEnabled());
  }
  view.dispose();
});

test("a page's menu has Open in Surf as the command's row; the rest are object rows", () => {
  const { win, view, rows } = setup();
  const items = spinTreeMenu(win, "leaf", rows).items();
  expect(items.map(label)).toEqual(["Open in Surf", "Rename", "Duplicate", "-", "Delete"]);
  expect(items[0].getIcon()).toBe(
    requiredFixtureValue(
      win.command("spin.open-in-surf"),
      "a page's menu has Open in Surf as the command's row; the rest are object rows requires win.command(\"spin.open-in-surf\")",
    ).getIcon(),
  );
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
  folder[0].click();
  folder[1].click();
  folder[3].click();
  folder[4].click();
  expect(calls.filter((c) => c.startsWith("spin."))).toEqual(["spin.new-page", "spin.new-folder"]);
  expect(calls.filter((c) => !c.startsWith("spin."))).toEqual(["rename", "remove"]);
  const page = spinTreeMenu(win, "leaf", rows).items();
  page[0].click();
  page[2].click();
  expect(calls.filter((c) => c === "spin.open-in-surf")).toEqual(["spin.open-in-surf"]);
  expect(calls).toContain("duplicate");
  view.dispose();
});

test("a row follows its command's enabled state", () => {
  const { win, view, rows } = setup();
  const command = requiredFixtureValue(
    win.command("spin.new-page"),
    'a row follows its command\'s enabled state requires win.command("spin.new-page")',
  );
  const row = spinTreeMenu(win, "root", rows).items()[0];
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
  const release = bindVfsFolders();
  try {
    expect(newItemDir(null, null)).toBe("/Home/Site");
    // The empty area's menu selects the site root itself.
    expect(newItemDir("/Home/Site", "/Home/Site/docs/a.md")).toBe("/Home/Site");
  } finally {
    release();
  }
});

test("right-clicking a page selects its row but leaves the open page alone", async () => {
  // Every page the view asks the filesystem about is recorded: opening a page
  // stats it, so a right-click that opened the page would show here.
  const statted: string[] = [];
  const unbindFs = bindFileSystem({
    list: () => fixturePromise(() => []),
    stat: (path: string) => {
      return fixturePromise(() => {
        statted.push(path);
        return { path, name: path.slice(path.lastIndexOf("/") + 1), type: "note", body: "# A" };
      });
    },
    watch: () => ({ cancel() {} }),
    folder: vfsFolder,
    invalidate() {},
  } as unknown as FileSystemHost);
  const host = recordingEnvironment(800);
  const uninstall = installDesktopEnvironment(host.environment);
  const win = new Window({ frame: { name: "spin-right-click" } });
  const view = buildSpinView(win);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  try {
    const tree = requiredFixtureValue(
      descendants(windowFrameNode(win)).find((node): node is Tree => node instanceof Tree),
      "right-clicking a page selects its row but leaves the open page alone requires descendants(windowFrameNode(win)).find( (node): node is Tree => node instanceof Tree, )",
    );
    tree.nodes([{ id: "/Home/Site/a.md", label: "a.md", icon: "px-file-text" }]);
    const row = requiredFixtureValue(
      descendants(tree).find(
        (node): node is Widget => node instanceof Widget && node.getAriaLabel() === "a.md",
      ),
      'right-clicking a page selects its row but leaves the open page alone requires descendants(tree).find( (node) => node.state.semantics.role === "treeitem" && node.state.semantics.l',
    );
    expect(row.isSelected()).toBe(false);
    host.renderer.emit({
      type: "context-press",
      id: row.id,
      clientX: 5,
      clientY: 5,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    // The right-click selected the page's row…
    expect(row.isSelected()).toBe(true);
    // …and nothing opened it: no stat, so no editor tab and no save of the open page.
    expect(statted).not.toContain("/Home/Site/a.md");
  } finally {
    await view.handle.onQuit();
    view.dispose();
    host.environment.dispose();
    uninstall();
    unbindFs();
  }
});
