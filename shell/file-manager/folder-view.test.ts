import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import * as iconMenu from "./icon-menu.ts";
import * as operations from "./file-operations.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import * as files from "../../sdk/system/files.ts";
import * as binding from "../../sdk/system/files/internal/files-binding.ts";
import * as apps from "../../sdk/system/apps.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test, beforeAll, afterAll } from "bun:test";
import {
  Box,
  ColumnBrowser,
  DataTable,
  FileTile,
  IconGrid,
  Input,
  Text,
  Window,
} from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import {
  clearSyncedPaths,
  setSyncedPaths,
  setTransfers,
  syncStatusSubscriberCount,
} from "../../sdk/system/sync/internal/status.ts";
import {
  applySyncGlyph,
  createFolderView,
  columnPlainClick,
  columnSaveFolder,
  columnStripReusable,
  selectionShownInListing,
} from "./folder-view.ts";
import { bindStorageHost, type KeyValueStorage } from "../../sdk/platform/storage-host.ts";

let unbindStorage = () => {};
beforeAll(() => {
  const local: KeyValueStorage = {
    get: () => null,
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  };
  unbindStorage = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
});
afterAll(() => {
  unbindStorage();
});

/** The files these folders are of: what is dropped on a file goes by which
 *  folder the Trash is. */
const bindTrash = () =>
  bindFileSystem({
    folder: () => "/Home/.Trash",
    watch: () => ({ cancel() {} }),
  } as unknown as Parameters<typeof bindFileSystem>[0]);

function findGrid(node: WidgetNode): IconGrid | null {
  if (node instanceof IconGrid) return node;
  for (const child of node.childNodes) {
    const grid = findGrid(child);
    if (grid) return grid;
  }
  return null;
}

test("Filer sync listeners follow the visible icon window and clean up", async () => {
  const entries = Array.from({ length: 1_000 }, (_, index) => ({
    path: `/Home/Test/file-${String(index).padStart(4, "0")}.txt`,
    name: `file-${String(index).padStart(4, "0")}.txt`,
    type: "file",
    size: 10,
  }));
  const baseline = syncStatusSubscriberCount();
  const unbindRuntime = bindAppRuntime({
    APPS: {},
    iconForType: () => null,
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  const unbindFiles = bindTrash();
  const root = new Box().w(320).h(200);
  const view = createFolderView({ path: "/Home/Test", entries, readOnly: true });
  view.mountInto(root);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "filer-listeners");
  try {
    await Promise.resolve();
    const grid = requiredFixtureValue(
      findGrid(root),
      "Filer sync listeners follow the visible icon window and clean up requires findGrid(root)",
    );
    expect(grid).toBeInstanceOf(IconGrid);
    renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
    const initial = syncStatusSubscriberCount() - baseline;
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(40);
    expect(initial).toBe(grid.childNodes[0].childNodes.length);
    const firstPath = entries[0].path;
    const firstTile = requiredFixtureValue(
      grid.visibleTileWidget(firstPath),
      "Filer sync listeners follow the visible icon window and clean up requires grid.visibleTileWidget(firstPath)",
    ).childNodes[0];
    setTransfers([
      {
        id: "probe",
        shareId: "probe",
        path: firstPath,
        absPath: firstPath,
        direction: "upload",
        peerId: "peer",
        peerName: "Peer",
        bytesDone: 0,
        bytesTotal: 10,
        status: "running",
      },
    ]);
    expect(firstTile.childNodes[0].state.content.glyph).toMatchObject({ isSyncing: true });
    for (let step = 1; step <= 200; step++) {
      renderer.emit({
        type: "scroll",
        id: grid.id,
        left: 0,
        top: step * 32,
        width: 320,
        height: 32_000,
      });
      const listeners = syncStatusSubscriberCount() - baseline;
      expect(listeners).toBe(grid.childNodes[0].childNodes.length);
      expect(listeners).toBeLessThan(45);
    }
    expect(firstTile.lifecycle).toBe("disposed");
    renderer.emit({ type: "scroll", id: grid.id, left: 0, top: 0, width: 320, height: 32_000 });
    const returned = requiredFixtureValue(
      grid.visibleTileWidget(firstPath),
      "Filer sync listeners follow the visible icon window and clean up requires grid.visibleTileWidget(firstPath)",
    ).childNodes[0];
    expect(returned).not.toBe(firstTile);
    expect(returned.childNodes[0].state.content.glyph).toMatchObject({ isSyncing: true });
    expect(syncStatusSubscriberCount() - baseline).toBe(grid.childNodes[0].childNodes.length);
  } finally {
    setTransfers([]);
    clearSyncedPaths();
    mounted.dispose();
    view.destroy();
    unbindRuntime();
    unbindFiles();
    expect(syncStatusSubscriberCount()).toBe(baseline);
  }
});

test("idle synced badge renders px-check overlay on tiles and transitions cleanly with transfers", async () => {
  expect(applySyncGlyph("px-file", "synced")).toEqual({ base: "px-file", overlay: "px-check" });
  expect(applySyncGlyph("px-file", "idle")).toBe("px-file");
  expect(applySyncGlyph({ base: "px-folder", inside: "px-sync" }, "synced")).toEqual({
    base: "px-folder",
    inside: "px-sync",
    overlay: "px-check",
  });
  expect(applySyncGlyph({ base: "px-folder", overlay: "px-lock" }, "synced")).toEqual({
    base: "px-folder",
    overlay: "px-lock",
  });
  expect(applySyncGlyph({ fileImg: "data:image/png;base64,AA==" }, "synced")).toEqual({
    fileImg: "data:image/png;base64,AA==",
    overlay: "px-check",
  });

  const entries = [
    { path: "/Home/Sync/Docs/notes.txt", name: "notes.txt", type: "file", size: 10 },
    { path: "/Home/Sync/Docs/ignored.tmp", name: "ignored.tmp", type: "file", size: 10 },
  ];
  const unbindRuntime = bindAppRuntime({
    APPS: {},
    iconForType: () => "px-file",
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  const unbindFiles = bindTrash();
  const root = new Box().w(320).h(200);
  const view = createFolderView({ path: "/Home/Sync/Docs", entries, readOnly: true });
  view.mountInto(root);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "filer-synced-badge");
  try {
    await Promise.resolve();
    const grid = requiredFixtureValue(findGrid(root), "grid");
    renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
    const tile = requiredFixtureValue(grid.visibleTileWidget(entries[0].path), "notes tile")
      .childNodes[0];

    // Transition: idle -> synced -> syncing-up -> synced -> idle.
    setSyncedPaths("share-1", [entries[0].path]);
    expect(tile.childNodes[0].state.content.glyph).toMatchObject({
      spec: { base: "px-file", overlay: "px-check" },
      isSyncing: false,
    });

    setTransfers([
      {
        id: "t1",
        shareId: "share-1",
        path: "notes.txt",
        absPath: entries[0].path,
        direction: "upload",
        peerId: "p1",
        peerName: "Peer",
        bytesDone: 5,
        bytesTotal: 10,
        status: "active",
      },
    ]);
    expect(tile.childNodes[0].state.content.glyph).toMatchObject({
      spec: "px-file",
      isSyncing: true,
    });

    setTransfers([]);
    expect(tile.childNodes[0].state.content.glyph).toMatchObject({
      spec: { base: "px-file", overlay: "px-check" },
      isSyncing: false,
    });

    clearSyncedPaths("share-1");
    expect(tile.childNodes[0].state.content.glyph).toMatchObject({
      spec: "px-file",
      isSyncing: false,
    });
  } finally {
    setTransfers([]);
    clearSyncedPaths();
    mounted.dispose();
    view.destroy();
    unbindRuntime();
    unbindFiles();
  }
});

test("an unselectable file click does not clear a chosen folder", () => {
  const chosen = new Set(["/Home/Projects"]);
  expect(columnPlainClick({ type: "file" }, false, "/Home/Projects/notes.txt", chosen)).toBeNull();
});

test("an unselectable folder drills without dropping the current selection", () => {
  const chosen = new Set(["/Home/notes.txt"]);
  const next = columnPlainClick({ type: "folder" }, false, "/Home/Projects", chosen);
  expect(next).toEqual({ focus: "/Home/Projects", selection: chosen });
});

test("a selectable row becomes the selection", () => {
  const next = columnPlainClick({ type: "folder" }, true, "/Home/Projects", new Set(["/Home"]));
  expect(next?.focus).toBe("/Home/Projects");
  expect([...(next?.selection ?? [])]).toEqual(["/Home/Projects"]);
});

test("leaving columns drops a selection the current folder does not show", () => {
  const listing = ["/Home/Documents", "/Home/notes.txt"];
  const drilled = new Set(["/Home/Documents/draft.txt"]);
  expect(selectionShownInListing(drilled, listing)).toEqual([]);
  const mixed = new Set(["/Home/notes.txt", "/Home/Documents/draft.txt"]);
  expect(selectionShownInListing(mixed, listing)).toEqual(["/Home/notes.txt"]);
});

test("a column strip stays only while its root column is the current folder", () => {
  expect(columnStripReusable("/Home", "/Home")).toBe(true);
  expect(columnStripReusable("/Home", "/Home/Documents")).toBe(false);
  expect(columnStripReusable(null, "/Home")).toBe(false);
});

test("a save uses the focused folder before its column has listed", () => {
  expect(columnSaveFolder("/Home", "/Home/Projects", true)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", "/Home/Projects/notes.txt", false)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", null, false)).toBe("/Home");
  expect(columnSaveFolder("/Home", "/Other/place", true)).toBe("/Home");
});

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

for (const mode of ["icons", "list", "columns"] as const) {
  test(`${mode} open retains the original entry and native completion after reentrant disposal`, async () => {
    const host = recordingEnvironment();
    const unbindFiles = bindTrash();
    const win = new Window({ frame: { name: `folder-${mode}` } });
    const entry = {
      id: "report",
      path: "/Home/report.txt",
      name: "report.txt",
      type: "file",
      size: 3,
    };
    // Host ports supply one actual listing and a generic catalog glyph. The
    // real folder component, collection and renderer event path still run.
    const list = spyOn(binding, "listForView").mockResolvedValue([entry]);
    const writable = spyOn(files, "isWritablePath").mockReturnValue(false);
    const glyph = spyOn(apps, "iconForType").mockReturnValue("px-file");
    const pending = Promise.withResolvers<undefined>();
    const calls: unknown[] = [];
    host.environment.mount(win);
    const view = createFolderView({
      path: "/Home",
      viewMode: mode,
      readOnly: true,
      onOpen(this: undefined, opened) {
        expect(this).toBeUndefined();
        calls.push(opened);
        win.dispose();
        return pending.promise;
      },
    });
    view.mountInto(win);
    win.own(() => {
      view.destroy();
    });
    win.visible(true);
    const own = spyOn(host.environment.retirement, "own");
    try {
      let target: WidgetNode | null | undefined;
      for (let attempt = 0; attempt < 20 && !target; attempt++) {
        await Promise.resolve();
        const collection = descendants(win).find(
          (node): node is IconGrid | DataTable | ColumnBrowser =>
            node instanceof IconGrid || node instanceof DataTable || node instanceof ColumnBrowser,
        );
        if (!collection) continue;
        host.renderer.emit({ type: "resize", id: collection.id, width: 320, height: 200 });
        target =
          collection instanceof IconGrid
            ? collection.visibleTileWidget(entry.path)
            : collection instanceof DataTable
              ? collection.rowWidget(entry.path)
              : collection.itemWidget(entry.path);
      }
      const row = requiredFixtureValue(target, `${mode} report row`);
      host.renderer.emit({
        type: "press",
        id: row.id,
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 2,
        bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toBe(entry);
      expect(own).toHaveBeenCalledWith(pending.promise);
      let settled = false;
      const retirement = host.environment.retirement.settled();
      const observed = retirement.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      const failure = new Error("folder open failed");
      pending.reject(failure);
      try {
        await retirement;
        throw new Error("open failure must remain owned");
      } catch (error) {
        expect(error).toBe(failure);
      }
      await observed;
    } finally {
      pending.resolve();
      own.mockRestore();
      view.destroy();
      win.dispose();
      list.mockRestore();
      writable.mockRestore();
      glyph.mockRestore();
      unbindFiles();
    }
  });
}

for (const mode of ["icons", "list", "columns"] as const) {
  test(`${mode} edits the one selected file's name in place`, async () => {
    const host = recordingEnvironment();
    Object.defineProperty(host.environment.services, "textInput", { value: true });
    const unbind = installDesktopEnvironment(host.environment);
    const rootDirectory = await mkdtemp(join(tmpdir(), "yore-rename-"));
    const vfs = createNativeVfs({ rootDirectory, catalog: {} });
    await vfs.init();
    const unbindFiles = bindFileSystem(vfs);
    const win = new Window({ frame: { name: `rename-${mode}` } });
    const entry = (name: string, writable: boolean) => ({
      id: name,
      path: `/Home/${name}`,
      name,
      type: "file",
      size: 3,
      writable,
    });
    const own = entry("report.txt", true);
    const locked = entry("locked.txt", false);
    const list = spyOn(binding, "listForView").mockResolvedValue([own, locked]);
    const writable = spyOn(files, "isWritablePath").mockReturnValue(true);
    const glyph = spyOn(apps, "iconForType").mockReturnValue("px-file");
    host.environment.mount(win);
    const view = createFolderView({ path: "/Home", viewMode: mode });
    view.mountInto(win);
    win.visible(true);
    const names = () =>
      descendants(win).flatMap((node) => (node instanceof Input ? [node.getValue()] : []));
    // A selection made from outside draws the listing again.
    const drawn = async () => {
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      for (const node of descendants(win))
        if (node instanceof IconGrid || node instanceof DataTable)
          host.renderer.emit({ type: "resize", id: node.id, width: 320, height: 200 });
    };
    try {
      await drawn();
      for (const none of [[], [own.path, locked.path], [locked.path]]) {
        view.setSelection(none);
        await drawn();
        expect(view.canRename()).toBe(false);
        view.renameSelected();
        expect(names()).toEqual([]);
      }
      view.setSelection([own.path]);
      await drawn();
      expect(view.canRename()).toBe(true);
      view.renameSelected();
      expect(names()).toEqual(["report.txt"]);
    } finally {
      view.destroy();
      win.dispose();
      for (const spy of [list, writable, glyph]) spy.mockRestore();
      unbind();
      unbindFiles();
      await vfs.dispose();
      await rm(rootDirectory, { recursive: true, force: true });
      host.environment.dispose();
    }
  });
}

test("the picker's right-click menus hang on the picker's window", async () => {
  const picker = new Window({ frame: { name: "picker" } });
  const parents: unknown[] = [];
  const opened = [
    spyOn(iconMenu, "openIconMenu").mockImplementation((_x, _y, _entry, options) => {
      parents.push(options?.parent);
      return Promise.resolve();
    }),
    spyOn(iconMenu, "openFolderMenu").mockImplementation((_x, _y, _path, options) => {
      parents.push(options?.parent);
    }),
  ];
  const unbindRuntime = bindAppRuntime({
    APPS: {},
    iconForType: () => "px-file",
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  const unbindFiles = bindTrash();
  const path = "/Home/Test/Tidy.wren";
  const root = new Box().w(320).h(200);
  const view = createFolderView({
    path: "/Home/Test",
    entries: [{ path, name: "Tidy.wren", type: "wren", size: 10 }],
    dialogParent: () => picker,
  });
  view.mountInto(root);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "picker-menus");
  try {
    await Promise.resolve();
    const grid = requiredFixtureValue(findGrid(root), "grid");
    renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
    const tile = requiredFixtureValue(grid.visibleTileWidget(path), "tile");
    const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
    for (const { id } of [tile, grid])
      renderer.emit({ type: "context-press", id, clientX: 5, clientY: 5, modifiers });
    expect(parents).toEqual([picker, picker]);
  } finally {
    for (const spy of opened) spy.mockRestore();
    mounted.dispose();
    view.destroy();
    unbindRuntime();
    unbindFiles();
  }
});

/** A folder shown, whose files the test has others change. */
function followed(mode: "icons" | "list" | "columns") {
  const host = recordingEnvironment();
  Object.defineProperty(host.environment.services, "textInput", { value: true });
  const watched = new Map<string, () => void>();
  const undo = [
    installDesktopEnvironment(host.environment),
    bindFileSystem({
      folder: () => "/Home/.Trash",
      isEjectable: () => false,
      watch(path: string, changed: () => void, options?: { itemsOnly?: boolean }) {
        expect(options?.itemsOnly).toBe(true);
        expect(watched.has(path)).toBe(false);
        watched.set(path, changed);
        return { cancel: () => watched.delete(path) };
      },
    } as unknown as Parameters<typeof bindFileSystem>[0]),
  ];
  const entry = (name: string, size = 3) => ({
    id: name,
    path: `/Home/Docs/${name}`,
    name,
    type: "file",
    size,
    writable: true,
  });
  let listed = [entry("a.txt"), entry("b.txt")];
  const list = spyOn(binding, "listForView").mockImplementation(() => Promise.resolve(listed));
  const spies = [
    list,
    spyOn(files, "isWritablePath").mockReturnValue(true),
    spyOn(files, "isUserReadOnly").mockReturnValue(false),
    spyOn(files, "isSharedPath").mockReturnValue(false),
    spyOn(apps, "iconForType").mockReturnValue("px-file"),
  ];
  const win = new Window({ frame: { name: `followed-${mode}` } });
  host.environment.mount(win);
  const view = createFolderView({ path: "/Home/Docs", viewMode: mode });
  view.mountInto(win);
  win.visible(true);
  const collection = () =>
    descendants(win).find(
      (node): node is IconGrid | DataTable | ColumnBrowser =>
        node instanceof IconGrid || node instanceof DataTable || node instanceof ColumnBrowser,
    );
  const settle = async (ms = 0) => {
    if (ms) await Bun.sleep(ms);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    const node = collection();
    if (node && !(node instanceof ColumnBrowser))
      host.renderer.emit({ type: "resize", id: node.id, width: 320, height: 200 });
  };
  const tell = () => watched.get("/Home/Docs")?.();
  return {
    host,
    view,
    list,
    entry,
    tell,
    collection,
    settle,
    watched: () => [...watched.keys()],
    /** Others leave these files there, and the disk says so. */
    async change(next: ReturnType<typeof entry>[]) {
      listed = next;
      tell();
      await settle(500);
    },
    /** Another program leaves so many files there, one after another. */
    async unpack(count: number) {
      listed = [];
      for (let at = 0; at < count; at++) {
        listed = [...listed, entry(`${String(at)}.txt`)];
        tell();
        if (at % 100 === 0) await Bun.sleep(1);
      }
    },
    shown: () => listed.filter(({ path }) => view.getEntry(path)).map(({ name }) => name),
    texts: () =>
      descendants(win).flatMap((node) =>
        node instanceof Text
          ? [{ id: node.id, text: widgetKernel(node).state.content.text ?? "" }]
          : [],
      ),
    fields: () => descendants(win).filter((node): node is Input => node instanceof Input),
    close() {
      view.destroy();
      win.dispose();
      for (const spy of spies) spy.mockRestore();
      for (const one of undo.reverse()) one();
      host.environment.dispose();
    },
  };
}

for (const mode of ["icons", "list", "columns"] as const) {
  test(`${mode} show what others change in the folder, in the same place`, async () => {
    const folder = followed(mode);
    try {
      await folder.settle();
      expect(folder.watched()).toEqual(["/Home/Docs"]);
      folder.view.setSelection(["/Home/Docs/a.txt", "/Home/Docs/b.txt"]);
      await folder.settle();
      const drawn = folder.collection();
      expect(drawn).toBeDefined();
      await folder.change([folder.entry("b.txt"), folder.entry("c.txt")]);
      expect(folder.shown()).toEqual(["b.txt", "c.txt"]);
      expect(folder.view.getEntry("/Home/Docs/a.txt")).toBeUndefined();
      // Not drawn anew: it keeps its place, and the keys.
      expect(folder.collection()).toBe(drawn);
      if (mode !== "columns") expect([...folder.view.getSelection()]).toEqual(["/Home/Docs/b.txt"]);
    } finally {
      folder.close();
    }
    expect(folder.watched()).toEqual([]);
  });

  test(`${mode} wait with what others change while a name is edited`, async () => {
    const folder = followed(mode);
    try {
      await folder.settle();
      folder.view.setSelection(["/Home/Docs/a.txt"]);
      await folder.settle();
      folder.view.renameSelected();
      await folder.settle();
      const [field] = folder.fields();
      if (!field) throw new Error("no name is edited");
      await folder.change([folder.entry("a.txt"), folder.entry("b.txt"), folder.entry("c.txt")]);
      expect(folder.fields()).toEqual([field]);
      expect(folder.shown()).toEqual(["a.txt", "b.txt"]);
      folder.host.renderer.emit({
        type: "key",
        id: field.id,
        kind: "down",
        key: "Escape",
        code: "Escape",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      await folder.settle(700);
      expect(folder.fields()).toEqual([]);
      expect(folder.shown()).toEqual(["a.txt", "b.txt", "c.txt"]);
    } finally {
      folder.close();
    }
  });

  test(`${mode} keep a file selected that gets another name`, async () => {
    const folder = followed(mode);
    const rename = spyOn(operations, "renameItem").mockResolvedValue();
    try {
      await folder.settle();
      folder.view.setSelection(["/Home/Docs/a.txt"]);
      await folder.settle();
      folder.view.renameSelected();
      await folder.settle();
      const [field] = folder.fields();
      if (!field) throw new Error("no name is edited");
      field.editValue("z.txt", 5, 5);
      folder.host.renderer.emit({
        type: "key",
        id: field.id,
        kind: "down",
        key: "Enter",
        code: "Enter",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      await folder.settle();
      expect(rename.mock.calls.map(([, name]) => name)).toEqual(["z.txt"]);
      // Its folder is listed after that, and may be more than once.
      for (const size of [3, 4]) {
        await folder.change([folder.entry("b.txt", size), folder.entry("z.txt")]);
        expect(folder.shown()).toEqual(["b.txt", "z.txt"]);
        expect([...folder.view.getSelection()]).toEqual(["/Home/Docs/z.txt"]);
        expect(folder.view.canRename()).toBe(true);
      }
    } finally {
      rename.mockRestore();
      folder.close();
    }
  });
}

for (const mode of ["icons", "list"] as const) {
  test(`${mode} say why a folder does not open in place of its files`, async () => {
    const folder = followed(mode);
    const menu = spyOn(iconMenu, "openFolderMenu").mockImplementation(() => {});
    try {
      await folder.settle();
      expect(folder.collection()).toBeDefined();
      folder.list.mockRejectedValue(new Error("Choose another folder."));
      folder.tell();
      await folder.settle(500);
      // Not in a grid or a table, whose columns are narrow.
      expect(folder.collection()).toBeUndefined();
      const said = folder.texts().find(({ text }) => text.startsWith("Can’t open “Docs”"));
      if (!said) throw new Error("nothing is said");
      // Where it is, which the press is told with.
      const rect = { left: 0, top: 0, right: 300, bottom: 40, width: 300, height: 40 };
      folder.host.renderer.commandResults.push({ type: "rect", rect });
      folder.host.renderer.emit({
        type: "context-press",
        id: said.id,
        clientX: 5,
        clientY: 5,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(menu.mock.calls.map(([, , path]) => path)).toEqual(["/Home/Docs"]);
      folder.list.mockResolvedValue([folder.entry("a.txt")]);
      menu.mock.calls[0]?.[3]?.onRefresh?.();
      await folder.settle(500);
      expect(folder.collection()).toBeDefined();
    } finally {
      menu.mockRestore();
      folder.close();
    }
  });
}

test("many changes at once are few listings", async () => {
  const folder = followed("icons");
  try {
    await folder.settle();
    folder.list.mockClear();
    await folder.unpack(300);
    await folder.settle(900);
    expect(folder.shown()).toHaveLength(300);
    expect(folder.list.mock.calls.length).toBeLessThan(10);
  } finally {
    folder.close();
  }
});

test("a file that grows keeps its tile", async () => {
  const folder = followed("icons");
  try {
    await folder.settle();
    const tile = () => {
      const grid = folder.collection();
      return grid instanceof IconGrid ? grid.visibleTileWidget("/Home/Docs/b.txt") : undefined;
    };
    const before = tile();
    expect(before).toBeDefined();
    await folder.change([folder.entry("a.txt"), folder.entry("b.txt", 5000)]);
    expect(folder.view.getEntry("/Home/Docs/b.txt")?.size).toBe(5000);
    expect(tile()).toBe(before);
    // Nor does it lose its picture when it has been synced.
    const file = before && descendants(before).find((node) => node instanceof FileTile);
    expect(file?.getSpec()).toBeTruthy();
    setSyncedPaths("share", ["/Home/Docs/b.txt"]);
    expect(file?.getSpec()).toBeTruthy();
  } finally {
    clearSyncedPaths();
    folder.close();
  }
});

test("a link may be renamed whatever it leads to", async () => {
  const folder = followed("icons");
  try {
    for (const linkWritable of [true, false]) {
      const link = { ...folder.entry("a.txt"), writable: false, linkTarget: "/gone", linkWritable };
      folder.list.mockResolvedValue([link]);
      folder.view.setSelection([link.path]);
      await folder.settle();
      expect(folder.view.canRename()).toBe(linkWritable);
    }
  } finally {
    folder.close();
  }
});

test("columns keep the rows of files nobody changed", async () => {
  const folder = followed("columns");
  try {
    await folder.settle();
    const row = () => {
      const strip = folder.collection();
      return strip instanceof ColumnBrowser ? strip.itemWidget("/Home/Docs/b.txt") : null;
    };
    const before = row();
    expect(before).not.toBeNull();
    await folder.change([folder.entry("b.txt"), folder.entry("c.txt")]);
    expect(row()).toBe(before);
    await folder.change([folder.entry("b.txt", 5000), folder.entry("c.txt")]);
    expect(row()).not.toBeNull();
    expect(row()).not.toBe(before);
  } finally {
    folder.close();
  }
});

test("another size of the icons is not lost when others change the folder meanwhile", async () => {
  const folder = followed("icons");
  try {
    await folder.settle();
    const drawn = folder.collection();
    folder.view.setIconSize(64);
    folder.view.refresh();
    await folder.settle();
    expect(folder.collection()).not.toBe(drawn);
  } finally {
    folder.close();
  }
});

test("a slow folder that keeps changing is shown as far as it was listed", async () => {
  const folder = followed("icons");
  try {
    await folder.settle();
    const answers: ((names: string[]) => void)[] = [];
    folder.list.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push((names) => {
            resolve(names.map((name) => folder.entry(name)));
          });
        }),
    );
    folder.view.navigate("/Home/Docs");
    folder.tell();
    await folder.settle();
    expect(answers).toHaveLength(2);
    const has = (name: string) => folder.view.getEntry(`/Home/Docs/${name}`) !== undefined;
    answers[0]?.(["first.txt"]);
    await folder.settle();
    expect(has("first.txt")).toBe(true);
    answers[1]?.(["first.txt", "second.txt"]);
    await folder.settle();
    expect(has("second.txt")).toBe(true);
  } finally {
    folder.close();
  }
});

/** Columns that show Docs with its folders, whose own files come when the test
 *  says so: `answers` has one for each time they were asked for. */
async function drilled(...folders: readonly string[]) {
  const folder = followed("columns");
  const answers: { path: string; give: (...names: string[]) => Promise<void> }[] = [];
  const subfolder = (name: string) => ({ ...folder.entry(name), type: "folder" });
  let docs = folders.map(subfolder);
  folder.list.mockImplementation((path) => {
    if (path === "/Home/Docs") return Promise.resolve(docs);
    const asked = Promise.withResolvers<files.FileEntry[]>();
    answers.push({
      path,
      async give(...names) {
        asked.resolve(names.map((name) => ({ ...folder.entry(name), path: `${path}/${name}` })));
        await folder.settle();
      },
    });
    return asked.promise;
  });
  const [first] = folders;
  await folder.settle();
  folder.view.setSelection([`/Home/Docs/${String(first)}`]);
  await folder.settle();
  return {
    ...folder,
    answers,
    has: (path: string) => folder.view.getEntry(`/Home/Docs/${path}`) !== undefined,
    add(name: string) {
      docs = [...docs, subfolder(name)];
      folder.tell();
      return folder.settle();
    },
    click(name: string) {
      const strip = folder.collection();
      if (!(strip instanceof ColumnBrowser)) throw new Error("no columns are shown");
      folder.host.renderer.emit({ type: "resize", id: strip.id, width: 640, height: 200 });
      const row = requiredFixtureValue(strip.itemWidget(`/Home/Docs/${name}`), `${name}'s row`);
      folder.host.renderer.emit({
        type: "press",
        id: row.id,
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      return folder.settle();
    },
  };
}

test("a slow column shows what was listed although changes go on", async () => {
  const folder = await drilled("Slow");
  try {
    await folder.add("Other");
    expect(folder.answers.map(({ path }) => path)).toEqual(["/Home/Docs/Slow", "/Home/Docs/Slow"]);
    await folder.answers[0]?.give("first.txt");
    expect(folder.has("Slow/first.txt")).toBe(true);
    expect(folder.has("Other")).toBe(true);
    await folder.answers[1]?.give("first.txt", "second.txt");
    expect(folder.has("Slow/second.txt")).toBe(true);
  } finally {
    folder.close();
  }
});

test("what a column was before does not come after what it is", async () => {
  const folder = await drilled("Slow");
  try {
    await folder.add("Other");
    await folder.answers[1]?.give("new.txt");
    await folder.answers[0]?.give("old.txt");
    expect(folder.has("Slow/new.txt")).toBe(true);
    expect(folder.has("Slow/old.txt")).toBe(false);
  } finally {
    folder.close();
  }
});

test("a column that takes its time to be listed again stays as it is meanwhile", async () => {
  const folder = await drilled("Slow");
  try {
    await folder.answers[0]?.give("first.txt");
    await folder.add("Other");
    await folder.settle(1200);
    expect(folder.has("Other")).toBe(true);
    expect(folder.has("Slow/first.txt")).toBe(true);
  } finally {
    folder.close();
  }
});

test("a click while the columns are listed again shows its column, and the change", async () => {
  const folder = await drilled("Slow", "Quick");
  try {
    await folder.answers[0]?.give("first.txt");
    // Listed again, which waits for Slow.
    await folder.add("Added");
    expect(folder.answers).toHaveLength(2);
    await folder.click("Quick");
    expect(folder.answers[2]?.path).toBe("/Home/Docs/Quick");
    await folder.answers[2]?.give("quick.txt");
    expect(folder.has("Quick/quick.txt")).toBe(true);
    // The listing the click overtook shows nothing: Slow is no column any more.
    await folder.answers[1]?.give("first.txt", "late.txt");
    expect(folder.has("Slow/first.txt")).toBe(false);
    // So all is listed once more.
    await folder.settle(700);
    expect(folder.answers[3]?.path).toBe("/Home/Docs/Quick");
    await folder.answers[3]?.give("quick.txt", "more.txt");
    expect(folder.has("Quick/more.txt")).toBe(true);
    expect(folder.has("Added")).toBe(true);
    expect(folder.watched()).toEqual(["/Home/Docs", "/Home/Docs/Quick"]);
  } finally {
    folder.close();
  }
});

test("a folder that takes its time says so, and counts nothing until it is listed", async () => {
  const host = recordingEnvironment();
  const unbindFiles = bindTrash();
  const win = new Window({ frame: { name: "slow-folder" } });
  const listed = Promise.withResolvers<files.FileEntry[]>();
  const list = spyOn(binding, "listForView").mockReturnValue(listed.promise);
  const writable = spyOn(files, "isWritablePath").mockReturnValue(false);
  const glyph = spyOn(apps, "iconForType").mockReturnValue("px-file");
  const counts: number[] = [];
  host.environment.mount(win);
  const view = createFolderView({
    path: "/Home/dead",
    readOnly: true,
    onListChange: (entries) => void counts.push(entries.length),
  });
  view.mountInto(win);
  win.visible(true);
  const says = () =>
    descendants(win).some((node) => node instanceof Text && node.getText() === "Opening “dead”…");
  try {
    expect(says()).toBe(false);
    await Bun.sleep(1200);
    expect(says()).toBe(true);
    expect(counts).toEqual([]);
    listed.resolve([{ id: "a", path: "/Home/dead/a", name: "a", type: "file" }]);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    expect(says()).toBe(false);
    expect(counts).toEqual([1]);
  } finally {
    view.destroy();
    win.dispose();
    unbindFiles();
    for (const spy of [list, writable, glyph]) spy.mockRestore();
  }
});
