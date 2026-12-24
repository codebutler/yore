// Map one VFS change event onto the script-public `vfs.*` topics. Pure and
// dependency-free so it runs under `bun test`; system-events.ts feeds it
// every event from `vfs.subscribe("/")` and emits what it returns.
//
// The VFS has no add/update distinction and reports a move twice (once at
// each end, same `kind: "move"` payload), so this owns the policy:
//
// - `kind: "remove"` → `vfs.itemRemoved` (a hard delete, e.g. emptying the
//   Trash).
// - A move INTO the Trash → `vfs.itemRemoved` for the path it left. Trash is
//   a move under the hood (the inode survives for Restore and version
//   history), but to a script watching a folder the item is gone.
// - A move OUT of the Trash (Restore) → `vfs.itemAdded` for its new path.
// - Any other move (rename, drag to another folder) → `vfs.itemChanged`,
//   once for each end, as before.
// - Anything else → `vfs.itemAdded` the first time an id is seen since
//   boot, `vfs.itemChanged` after that.
// - `bookkeeping` (the icon / originalPath stamp moveToTrash and
//   restoreFromTrash write after the move) → nothing. Forgetting it
//   turns a Trash into itemRemoved plus a spurious itemAdded inside
//   /Home/Trash, and a Restore into itemAdded plus an extra itemChanged.

export type FileChange = {
  path?: string;
  id?: unknown;
  kind?: string;
  from?: string;
  to?: string;
  bookkeeping?: boolean;
};

export type ScriptVfsEvent = {
  topic: "vfs.itemAdded" | "vfs.itemChanged" | "vfs.itemRemoved";
  payload: { path: string | undefined; id: string | null };
};

const scriptString: (value: unknown) => string = String;

function inside(path: string | undefined, folder: string) {
  return !!path && (path === folder || path.startsWith(folder + "/"));
}

/**
 * @param seenIds ids already reported; updated in place.
 * @param trashPath the Trash folder (`folder("trash")`).
 */
export function vfsScriptEvents(
  evt: FileChange | null | undefined,
  seenIds: Set<unknown>,
  trashPath: string,
): ScriptVfsEvent[] {
  const { path, kind, from, to, bookkeeping } = evt || {};
  const id = evt?.id;
  const idStr = id == null ? null : scriptString(id);

  // ("lost" names nothing that changed.)
  if (bookkeeping || kind === "lost") return [];

  if (kind === "remove") {
    if (id != null) seenIds.delete(id);
    return [{ topic: "vfs.itemRemoved", payload: { path, id: idStr } }];
  }

  if (kind === "move" && from != null && to != null) {
    const intoTrash = !inside(from, trashPath) && inside(to, trashPath);
    const outOfTrash = inside(from, trashPath) && !inside(to, trashPath);
    if (intoTrash || outOfTrash) {
      // The move is reported at both ends; answer it once, at the end that
      // matters to a script.
      if (path !== (intoTrash ? from : to)) return [];
      if (intoTrash) {
        if (id != null) seenIds.delete(id);
        return [{ topic: "vfs.itemRemoved", payload: { path: from, id: idStr } }];
      }
      if (id != null) seenIds.add(id);
      return [{ topic: "vfs.itemAdded", payload: { path: to, id: idStr } }];
    }
  }

  if (id != null && !seenIds.has(id)) {
    seenIds.add(id);
    return [{ topic: "vfs.itemAdded", payload: { path, id: idStr } }];
  }
  return [{ topic: "vfs.itemChanged", payload: { path, id: idStr } }];
}
