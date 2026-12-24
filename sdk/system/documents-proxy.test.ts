import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { Command } from "../gui/commands.ts";
import { Window } from "../gui/toolkit.ts";
import { windowSystem } from "../gui/internal/window-system.ts";
import { windowFrameNode } from "../gui/internal/window-frame/frame-node.ts";
import { WindowTitleIcon } from "../gui/internal/window-frame/title-icon.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import type { WidgetNode } from "../gui/widget-kernel.ts";
import type { WidgetEvent } from "../platform/renderer/types.ts";
import type { WindowFrameTitleEdit } from "../platform/renderer/window-frame-contract.ts";
import {
  documentPathMenu,
  installDocumentClose,
  installDocumentProxy,
  installDocumentRename,
  type DocumentCfg,
} from "./documents.ts";
import { LIMITS } from "./documents/internal/last-save.ts";
import type { AppVfs } from "./files/internal/vfs-instance.ts";
import { vfsAppDataFolder, vfsFolder } from "./files/internal/vfs-folders.ts";
import {
  getWindowCloseAction,
  getWindowClosePrompt,
  setWindowDocumentEdited,
  setWindowRevert,
} from "./windows/internal/window-policy-state.ts";
import { quitForSessionEnd } from "./windows/internal/session-end.ts";

const titleBox = { left: 100, top: 10, right: 200, bottom: 30, width: 100, height: 20 };
const iconBox = { left: 110, top: 12, right: 126, bottom: 28, width: 16, height: 16 };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function find(node: WidgetNode, test: (node: WidgetNode) => boolean): WidgetNode | undefined {
  if (test(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child, test);
    if (found) return found;
  }
}

// One file, inode "inode-1", that moves the way the VFS moves files: the
// watchers hear `{ kind: "move", id, to }`.
function fakeVfs(start: string) {
  let path: string | null = start;
  let modifiedAt = 1;
  const watchers = new Set<(event: object) => void>();
  const removed: string[] = [];
  const vfs = {
    pathFor: (id: string) => fixturePromise(() => (id === "inode-1" ? path : null)),
    statById: () => fixturePromise(() => (path ? { id: "inode-1", path, modifiedAt } : null)),
    isWritablePath: () => true,
    watch: (_path: string, handler: (event: object) => void) => {
      watchers.add(handler);
      return { cancel: () => void watchers.delete(handler) };
    },
    move: (from: string, to: string) => {
      return fixturePromise(() => {
        if (from !== path) throw new Error(`no file at ${from}`);
        path = to;
        for (const watcher of Array.from(watchers)) watcher({ kind: "move", id: "inode-1", to });
      });
    },
    remove: (at: string) => fixturePromise(() => void removed.push(at)),
    moveToTrash: (at: string) => fixturePromise(() => void removed.push(at)),
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
  } as unknown as AppVfs;
  // A save: the watchers hear a write on the inode.
  const save = () => {
    modifiedAt++;
    for (const watcher of Array.from(watchers)) watcher({ kind: "write", id: "inode-1" });
  };
  return { vfs, removed, save, path: () => path };
}

function fixture(start: string) {
  const files = fakeVfs(start);
  const host = recordingEnvironment(800);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: titleBox } : command(tree, request);
  const win = new Window({
    frame: { name: "notes.txt", document: true, documentIcon: "px-file-text" },
  });
  win.addCommand(new Command("window.close", "Close").group("Window"));
  const icon = requireFixture(
    find(windowFrameNode(win), (node) => node instanceof WindowTitleIcon),
    "documents-proxy.test.ts:74: expected find(windowFrameNode(win), (node) => node instanceof WindowTitleIcon)",
  );
  host.environment.mount(win);
  win.visible(true).activate();
  windowSystem(win).configure({ app: "text", instanceKey: "inode-1" });
  const tree = host.renderer.mounts[0];
  const cfg: DocumentCfg = {
    app: "text",
    appLabel: "Text",
    draftBody: { type: "txt", creator: "text", body: "" },
    open: () => {},
    vfs: files.vfs,
  };
  const pressIcon = (clickCount: number) =>
    host.renderer.emit(
      {
        type: "press",
        id: icon.id,
        button: 0,
        clientX: 118,
        clientY: 20,
        clickCount,
        bounds: iconBox,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      tree,
    );
  const dragPaths = () => {
    const response = host.renderer.emit({ type: "file-drag-start", id: icon.id }, tree);
    host.renderer.emit({ type: "file-drag-end", id: icon.id }, tree);
    return response.type === "file-drag-start" ? response.paths : null;
  };
  const prepareDrag = () => host.renderer.emit({ type: "file-drag-prepare", id: icon.id }, tree);
  const emit = (event: WidgetEvent) => host.renderer.emit(event, tree);
  return { host, win, cfg, files, icon, emit, pressIcon, dragPaths, prepareDrag };
}

test("dragging the icon starts the file's Filer drag", async () => {
  const { host, win, cfg, dragPaths } = fixture("/Home/Documents/Text/notes.txt");
  try {
    installDocumentProxy(win, cfg);
    await tick();
    // The same payload a Filer tile drag carries: the file's own path.
    expect(dragPaths()).toEqual(["/Home/Documents/Text/notes.txt"]);
  } finally {
    host.environment.dispose();
  }
});

test("a click on the icon opens the palette; double-click renames", async () => {
  const { host, win, cfg, pressIcon } = fixture("/Home/Documents/Text/notes.txt");
  try {
    const edits: WindowFrameTitleEdit[] = [];
    windowSystem(win).beginTitleEdit = (edit) => {
      edits.push(edit);
      return () => {};
    };
    installDocumentProxy(win, cfg);
    installDocumentRename(win, cfg, () => windowSystem(win).closeCommandPalette());
    pressIcon(1);
    expect(windowSystem(win).commandPalette()).not.toBeNull();
    pressIcon(2);
    expect(windowSystem(win).commandPalette()).toBeNull();
    await tick();
    expect(edits.map((edit) => edit.initial)).toEqual(["notes.txt"]);
  } finally {
    host.environment.dispose();
  }
});

test("a moved document window follows its file", async () => {
  const { host, win, cfg, files, dragPaths } = fixture("/Home/Documents/Text/notes.txt");
  try {
    installDocumentProxy(win, cfg);
    await tick();
    // A drop on another folder moves the file (same backend).
    await files.vfs.move("/Home/Documents/Text/notes.txt", "/Home/Desktop/notes.txt");
    expect(dragPaths()).toEqual(["/Home/Desktop/notes.txt"]);
  } finally {
    host.environment.dispose();
  }
});

test("dropping a draft into Documents promotes it", async () => {
  const draft = "/Home/Library/text/Drafts/Draft";
  const before = fixture(draft);
  try {
    // Still a draft: closing it removes it.
    installDocumentClose(before.win, before.cfg);
    await requireFixture(
      getWindowCloseAction(before.win),
      "documents-proxy.test.ts:163: expected getWindowCloseAction(before.win)",
    )();
    expect(before.files.removed).toEqual([draft]);
  } finally {
    before.host.environment.dispose();
  }
  const { host, win, cfg, files, dragPaths } = fixture(draft);
  try {
    installDocumentProxy(win, cfg);
    installDocumentClose(win, cfg);
    await tick();
    expect(dragPaths()).toEqual([draft]);
    // The icon dropped on Documents: Filer's drop moves it out of Drafts,
    // and it is a document now — closing it keeps it.
    await files.vfs.move(draft, "/Home/Documents/Draft");
    expect(dragPaths()).toEqual(["/Home/Documents/Draft"]);
    await requireFixture(
      getWindowCloseAction(win),
      "documents-proxy.test.ts:178: expected getWindowCloseAction(win)",
    )();
    expect(files.removed).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});

test("the end of the session keeps a draft with something in it, and does not ask", async () => {
  const draft = "/Home/Library/text/Drafts/Draft";
  const { host, win, cfg, files } = fixture(draft);
  const close = async () => {
    if (!(await getWindowClosePrompt(win)?.(win))) return false;
    await getWindowCloseAction(win)?.(win);
    return true;
  };
  try {
    installDocumentClose(win, cfg);
    setWindowDocumentEdited(win, true);
    // The recording environment shows no question: one asked would not end.
    expect(await quitForSessionEnd(close)).toBe(true);
    expect(files.removed).toEqual([]);
    // One nobody wrote in goes, as ever.
    setWindowDocumentEdited(win, false);
    expect(await quitForSessionEnd(close)).toBe(true);
    expect(files.removed).toEqual([draft]);
  } finally {
    host.environment.dispose();
  }
});

test("a draft nobody was asked about, because it was not found in time, is kept", async () => {
  const draft = "/Home/Library/text/Drafts/Draft";
  const { host, win, cfg, files } = fixture(draft);
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const limit = LIMITS.save;
  let looks = 0;
  const disk = Promise.withResolvers<string>();
  const pathFor = () => {
    looks++;
    return disk.promise;
  };
  try {
    installDocumentClose(win, {
      ...cfg,
      vfs: { ...files.vfs, pathFor } as AppVfs,
      // The disk answers again while the last save is made.
      save: async () => {
        LIMITS.save = limit;
        disk.resolve(draft);
        await disk.promise;
      },
    });
    setWindowDocumentEdited(win, true);
    LIMITS.save = 5;
    expect(await getWindowClosePrompt(win)?.(win)).toBe(true);
    await getWindowCloseAction(win)?.(win);
    expect(looks).toBe(1);
    expect(files.removed).toEqual([]);
  } finally {
    LIMITS.save = limit;
    warned.mockRestore();
    host.environment.dispose();
  }
});

test("the path menu lists the folders up to /Home", () => {
  const opened: string[] = [];
  const menu = documentPathMenu("/Home/Documents/My Text/notes.txt", "/Home", (url) =>
    opened.push(url),
  );
  expect(menu.items().map((item) => item.getText())).toEqual(["My Text", "Documents", "Home"]);
  // Each row opens through its file: URL (Filer's): the nearest shows the
  // file selected in its folder, the others open their folder.
  for (const item of menu.items()) item.click();
  expect(opened).toEqual([
    "file:///Home/Documents/My%20Text/notes.txt",
    "file:///Home/Documents",
    "file:///Home",
  ]);
  // A file outside /Home walks to the root.
  expect(
    documentPathMenu("/Discs/Omnia/a.txt", "/Home", () => {})
      .items()
      .map((item) => item.getText()),
  ).toEqual(["Omnia", "Discs", "Yore Computer"]);
});

test("a drag out of the browser exports the document as saved now", async () => {
  const { host, win, cfg, files, icon, emit, prepareDrag } = fixture(
    "/Home/Documents/Text/notes.txt",
  );
  try {
    const order: string[] = [];
    // The editor's pending save is a real write: the watchers hear it.
    setWindowRevert(win, {
      flush: () => {
        return fixturePromise(() => {
          order.push("flush");
          files.save();
        });
      },
      apply: async () => {},
    });
    let snapshots = 0;
    installDocumentProxy(win, cfg, (paths) => {
      return fixturePromise(() => {
        order.push(`prepare ${paths.join()}`);
        const name = `v${String(++snapshots)}`;
        const bytes = new Uint8Array([snapshots]);
        return {
          files: [{ name, mime: "text/plain", bytes }],
          download: { name, mime: "text/plain", bytes },
        };
      });
    });
    await tick();
    const dragExport = () => {
      const response = emit({ type: "file-drag-start", id: icon.id });
      emit({ type: "file-drag-end", id: icon.id });
      return response.type === "file-drag-start" ? response.export?.download.name : null;
    };
    prepareDrag();
    await tick();
    await tick();
    // The pending save lands before the bytes are read…
    expect(order).toEqual(["flush", "prepare /Home/Documents/Text/notes.txt"]);
    // …and that save is no reason to read them again: the export survives.
    prepareDrag();
    await tick();
    expect(order).toHaveLength(2);
    // A later save makes them old; the next press reads them afresh.
    files.save();
    await tick();
    await tick();
    prepareDrag();
    await tick();
    await tick();
    expect(order).toHaveLength(4);
    expect(dragExport()).toBe("v2");
    // A save while the icon is pressed waits for the press to end: the drag
    // that press starts keeps the export it prepared.
    prepareDrag();
    await tick();
    await tick();
    const down = (phase: "down" | "up") =>
      emit({
        type: "pointer",
        id: icon.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "down" ? 1 : 0,
        clientX: 118,
        clientY: 20,
        movementX: 0,
        movementY: 0,
        pressure: 0,
        bounds: iconBox,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
    down("down");
    files.save();
    await tick();
    await tick();
    expect(dragExport()).toBe("v3");
    down("up");
  } finally {
    host.environment.dispose();
  }
});
