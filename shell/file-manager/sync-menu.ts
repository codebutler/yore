// Folder Sync context-menu decision logic and item builder for Filer and Desktop.

import { Menu } from "../../sdk/gui/toolkit.ts";
import { isUnderRoot } from "../../sdk/system/sync/internal/paths.ts";
import type { ShareRole } from "../../sdk/system/sync/internal/protocol.ts";

export interface SyncMenuShare {
  readonly id: string;
  readonly localRoot: string;
  readonly role?: ShareRole;
}

export interface SyncMenuFolders {
  readonly home: string;
  readonly trash: string;
  readonly library: string;
  readonly sync: string;
}

export interface SyncMenuContext {
  readonly path: string;
  readonly isFolder: boolean;
  readonly writable: boolean;
  readonly inTrash: boolean;
  readonly isHost: boolean;
  readonly isVolumeRoot: boolean;
  readonly shares: readonly SyncMenuShare[];
  readonly folders: SyncMenuFolders;
}

export type SyncMenuAction =
  | { kind: "none" }
  | { kind: "sync-status"; share: SyncMenuShare }
  | { kind: "share-folder" };

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * Decides which Folder Sync context-menu action applies to a Filer/Desktop path:
 * - `"sync-status"` when the path is a synced folder root or any entry inside one
 * - `"share-folder"` when the path is a writable non-reserved folder under Home
 *   that neither belongs to nor contains an existing share
 * - `"none"` otherwise
 */
export function resolveSyncMenuAction(ctx: SyncMenuContext): SyncMenuAction {
  const path = trimSlash(ctx.path);
  if (!path || ctx.inTrash) return { kind: "none" };

  for (const share of ctx.shares) {
    if (isUnderRoot(share.localRoot, path)) {
      return { kind: "sync-status", share };
    }
  }

  if (!ctx.isFolder || !ctx.writable || ctx.isHost || ctx.isVolumeRoot) {
    return { kind: "none" };
  }

  const home = trimSlash(ctx.folders.home);
  const trash = trimSlash(ctx.folders.trash);
  const library = trimSlash(ctx.folders.library);
  const sync = trimSlash(ctx.folders.sync);

  if (!path.startsWith(home + "/")) return { kind: "none" };
  if (path === trash || path.startsWith(trash + "/")) return { kind: "none" };
  if (path === library || path.startsWith(library + "/")) return { kind: "none" };
  if (path === sync) return { kind: "none" };

  // Avoid creating a share that would wrap an existing share root.
  for (const share of ctx.shares) {
    if (isUnderRoot(path, share.localRoot)) {
      return { kind: "none" };
    }
  }

  return { kind: "share-folder" };
}

export interface SyncMenuHandlers {
  onShareFolder: () => unknown;
  onSyncStatus: () => unknown;
}

export function buildSyncMenuItems(ctx: SyncMenuContext, handlers: SyncMenuHandlers): Menu[] {
  const action = resolveSyncMenuAction(ctx);
  if (action.kind === "sync-status") {
    const label = action.share.role === "read-only" ? "Sync status (read-only)" : "Sync status";
    return [new Menu(label).icon("px-sync").onClick(() => handlers.onSyncStatus())];
  }
  if (action.kind === "share-folder") {
    return [new Menu("Share this folder…").icon("px-sync").onClick(() => handlers.onShareFolder())];
  }
  return [];
}
