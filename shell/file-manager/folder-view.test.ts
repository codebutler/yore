import { expect, test } from "bun:test";
import { Box, IconGrid } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import { setTransfers, syncStatusSubscriberCount } from "../../sdk/system/sync/internal/status.ts";
import {
  createFolderView,
  columnPlainClick,
  columnSaveFolder,
  columnStripReusable,
  selectionShownInListing,
} from "./folder-view.ts";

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
  const root = new Box().w(320).h(200);
  const view = createFolderView({ path: "/Home/Test", entries, readOnly: true });
  view.mountInto(root);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "filer-listeners");
  try {
    await Promise.resolve();
    const grid = findGrid(root)!;
    expect(grid).toBeInstanceOf(IconGrid);
    renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
    const initial = syncStatusSubscriberCount() - baseline;
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(40);
    expect(initial).toBe(grid.childNodes[0]!.childNodes.length);
    const firstPath = entries[0]!.path;
    const firstTile = grid.visibleTileWidget(firstPath)!.childNodes[0]!;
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
    expect(firstTile.childNodes[0]!.state.content.glyph).toMatchObject({ isSyncing: true });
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
      expect(listeners).toBe(grid.childNodes[0]!.childNodes.length);
      expect(listeners).toBeLessThan(45);
    }
    expect(firstTile.lifecycle).toBe("disposed");
    renderer.emit({ type: "scroll", id: grid.id, left: 0, top: 0, width: 320, height: 32_000 });
    const returned = grid.visibleTileWidget(firstPath)!.childNodes[0]!;
    expect(returned).not.toBe(firstTile);
    expect(returned.childNodes[0]!.state.content.glyph).toMatchObject({ isSyncing: true });
    expect(syncStatusSubscriberCount() - baseline).toBe(grid.childNodes[0]!.childNodes.length);
  } finally {
    setTransfers([]);
    mounted.dispose();
    view.destroy();
    unbindRuntime();
    expect(syncStatusSubscriberCount()).toBe(baseline);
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
