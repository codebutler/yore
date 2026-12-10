import { describe, expect, test } from "bun:test";
import { Menu } from "../../sdk/gui/toolkit.ts";
import { menuRows } from "../../sdk/gui/internal/menu-tree.ts";
import {
  buildSyncMenuItems,
  resolveSyncMenuAction,
  type SyncMenuContext,
  type SyncMenuFolders,
} from "./sync-menu.ts";

const folders: SyncMenuFolders = {
  home: "/Home",
  trash: "/Home/Trash",
  library: "/Home/Library",
  sync: "/Home/Sync",
};

function ctx(overrides: Partial<SyncMenuContext> = {}): SyncMenuContext {
  return {
    path: "/Home/Documents/Projects",
    isFolder: true,
    writable: true,
    inTrash: false,
    isHost: false,
    isVolumeRoot: false,
    shares: [],
    folders,
    ...overrides,
  };
}

describe("Filer Folder Sync context-menu items", () => {
  test("offers 'Share this folder…' for an unshared writable folder under Home", async () => {
    let shared = 0;
    let status = 0;
    const items = buildSyncMenuItems(ctx(), {
      onShareFolder: () => {
        shared++;
      },
      onSyncStatus: () => {
        status++;
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.getIcon()).toBe("sync");
    const [row] = menuRows(new Menu().replaceItems(items));
    expect(row?.label).toBe("Share this folder…");
    expect(row?.iconName).toBe("sync");
    await row?.action?.();
    expect(shared).toBe(1);
    expect(status).toBe(0);
  });

  test("offers 'Sync status' for a sync root and any subfolder or file inside it", async () => {
    const shares = [{ id: "share-1", localRoot: "/Home/Sync/Docs" }];
    for (const target of [
      { path: "/Home/Sync/Docs", isFolder: true },
      { path: "/Home/Sync/Docs/", isFolder: true },
      { path: "/Home/Sync/Docs/sub", isFolder: true },
      { path: "/Home/Sync/Docs/sub/notes.txt", isFolder: false },
    ]) {
      let opened = 0;
      const items = buildSyncMenuItems(ctx({ ...target, shares }), {
        onShareFolder: () => {},
        onSyncStatus: () => {
          opened++;
        },
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.getIcon()).toBe("sync");
      const [row] = menuRows(new Menu().replaceItems(items));
      expect(row?.label).toBe("Sync status");
      expect(row?.iconName).toBe("sync");
      await row?.action?.();
      expect(opened).toBe(1);
    }
  });

  test("omits sync items for plain files outside shares", () => {
    expect(resolveSyncMenuAction(ctx({ path: "/Home/Documents/a.txt", isFolder: false }))).toEqual({
      kind: "none",
    });
  });

  test("omits 'Share this folder…' for reserved, system, read-only, host, trashed, or container folders", () => {
    const disallowed: Partial<SyncMenuContext>[] = [
      { path: "/Home" },
      { path: "/Home/Trash" },
      { path: "/Home/Trash/Old", inTrash: true },
      { path: "/Home/Library" },
      { path: "/Home/Library/sync" },
      { path: "/Home/Sync" },
      { path: "/Apps", writable: false },
      { path: "/Home/HostMount", isHost: true },
      { path: "/Home/IsoVol", isVolumeRoot: true },
      { path: "/Home/ReadOnly", writable: false },
    ];
    for (const entry of disallowed) {
      expect(resolveSyncMenuAction(ctx(entry))).toEqual({ kind: "none" });
    }
  });

  test("allows sharing a subfolder inside /Home/Sync when not already synced", () => {
    expect(resolveSyncMenuAction(ctx({ path: "/Home/Sync/Photos" }))).toEqual({
      kind: "share-folder",
    });
  });

  test("blocks sharing an ancestor folder that already contains an existing share", () => {
    const shares = [{ id: "share-1", localRoot: "/Home/Documents/Projects" }];
    expect(resolveSyncMenuAction(ctx({ path: "/Home/Documents", shares }))).toEqual({
      kind: "none",
    });
  });

  test("labels read-only synced folders as 'Sync status (read-only)'", () => {
    const shares = [{ id: "share-ro", localRoot: "/Home/Sync/Mirror", role: "read-only" as const }];
    const items = buildSyncMenuItems(
      ctx({ path: "/Home/Sync/Mirror/doc.txt", isFolder: false, shares }),
      {
        onShareFolder: () => {},
        onSyncStatus: () => {},
      },
    );
    const [row] = menuRows(new Menu().replaceItems(items));
    expect(row?.label).toBe("Sync status (read-only)");
  });
});
