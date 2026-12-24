import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import * as iconMenu from "./icon-menu.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import * as files from "../../sdk/system/files.ts";
import * as apps from "../../sdk/system/apps.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test, beforeAll, afterAll } from "bun:test";
import { Box, ColumnBrowser, DataTable, IconGrid, Input, Window } from "../../sdk/gui/toolkit.ts";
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
  bindFileSystem({ folder: () => "/Home/.Trash" } as unknown as Parameters<
    typeof bindFileSystem
  >[0]);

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
    const list = spyOn(files, "list").mockResolvedValue([entry]);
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
    const list = spyOn(files, "list").mockResolvedValue([own, locked]);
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
