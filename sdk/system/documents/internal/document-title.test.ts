import { expect, test } from "bun:test";
import { Command } from "../../../gui/commands.ts";
import { Menu, Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { WindowFrameTitleEdit } from "../../../platform/renderer/window-frame-contract.ts";
import { installAuxiliaryTitleMenu, installDocumentRename } from "../../documents.ts";
import { setTitleMenu } from "../../windows/internal/browser-window-mounts.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

const box = { left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100 };
const titleBox = { left: 100, top: 10, right: 200, bottom: 30, width: 100, height: 20 };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function find(node: WidgetNode, kind: string): WidgetNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.childNodes) {
    const found = find(child, kind);
    if (found) return found;
  }
}

function fixture(frame: { document?: boolean } = {}) {
  const host = recordingEnvironment(800);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: box } : command(tree, request);
  const win = new Window({ frame: { name: "notes.txt", ...frame } });
  win.addCommand(new Command("window.close", "Close").group("Window"));
  const title = find(windowFrameNode(win), "window-title")!;
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const tree = host.renderer.mounts[0]!;
  const press = (clickCount: number) =>
    host.renderer.emit(
      {
        type: "press",
        id: title.id,
        button: 0,
        clientX: 120,
        clientY: 20,
        clickCount,
        bounds: titleBox,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      tree,
    );
  return { host, win, press };
}

test("double-click closes the palette and starts the rename", async () => {
  const { host, win, press } = fixture({ document: true });
  try {
    windowSystem(win).configure({ app: "text", instanceKey: "inode-1" });
    const edits: WindowFrameTitleEdit[] = [];
    windowSystem(win).beginTitleEdit = (edit) => {
      edits.push(edit);
      return () => {};
    };
    const vfs = {
      pathFor: async () => "/Home/Documents/Text/notes.txt",
      isWritablePath: () => true,
    } as unknown as AppVfs;
    installDocumentRename(win, {
      appLabel: "Text",
      draftBody: { type: "txt", creator: "text", body: "" },
      open: () => {},
      vfs,
    });
    press(1);
    // The first press opens the palette at once.
    const palette = windowSystem(win).commandPalette();
    expect(palette?.lifecycle).toBe("mounted");
    expect(edits).toEqual([]);
    press(2);
    // The second closes it and starts the rename.
    expect(palette!.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();
    await tick();
    expect(edits.map((edit) => edit.initial)).toEqual(["notes.txt"]);
  } finally {
    host.environment.dispose();
  }
});

test("a legacy setTitleMenu menu shows in the palette, not as a drop-down", async () => {
  const { host, win, press } = fixture();
  try {
    const menu = new Menu().replaceItems([new Menu("Print…").onClick(() => {})]);
    win.menu(menu);
    setTitleMenu(win, menu);
    // setTitleMenu loads the document system before it records the menu.
    for (let i = 0; i < 5; i++) await tick();
    const mounts = host.renderer.mounts.length;
    press(1);
    await tick();
    const palette = windowSystem(win).commandPalette()!;
    expect(palette.entries().map((entry) => entry.label)).toEqual(["Print…", "", "Close"]);
    // The palette is the only thing that opened: no menu dropped down.
    expect(host.renderer.mounts.length).toBe(mounts + 1);
  } finally {
    host.environment.dispose();
  }
});

test("an auxiliary title menu's blocked option keeps the title from opening the palette", async () => {
  const { host, win, press } = fixture();
  try {
    let modal = true;
    const uninstall = installAuxiliaryTitleMenu(win, new Menu().replaceItems([new Menu("Run")]), {
      // A Wren program's modal form elsewhere holds this window.
      blocked: () => modal,
    });
    press(1);
    await tick();
    expect(windowSystem(win).commandPalette()).toBeNull();
    modal = false;
    press(1);
    await tick();
    expect(
      windowSystem(win)
        .commandPalette()
        ?.entries()
        .map((entry) => entry.label),
    ).toEqual(["Run", "", "Close"]);
    // Uninstalled, the block goes with the menu.
    windowSystem(win).closeCommandPalette();
    modal = true;
    uninstall();
    press(1);
    expect(windowSystem(win).commandPalette()).not.toBeNull();
  } finally {
    host.environment.dispose();
  }
});
