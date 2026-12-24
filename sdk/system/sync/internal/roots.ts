// Which folders of this computer are kept in step with others, for a service
// that keeps something in its files that is for the user alone: what goes to
// somebody else's desktop too must be readable there. Only the records are
// read, so asking starts no sync.
import { appDataFolder } from "../../files.ts";
import { list, readBlob, stat } from "./own-files.ts";

export interface SyncedRoot {
  readonly path: string;
  /** What is changed in it here goes to nobody, and is undone. */
  readonly readOnly: boolean;
}

/** The synced folders, paused ones too. Rejects when a record cannot be read:
 *  then nobody knows. */
export async function syncedRoots(): Promise<readonly SyncedRoot[]> {
  const records = appDataFolder("sync");
  if (!(await stat(records))) return [];
  const roots: SyncedRoot[] = [];
  for (const { path, type } of await list(records)) {
    if (type !== "folder" || !path) continue;
    const record = `${path}/share.json`;
    // (A share that ended may leave its folder.)
    if (!(await stat(record))) continue;
    const share = JSON.parse(await (await readBlob(record)).text()) as {
      localRoot?: unknown;
      role?: unknown;
    } | null;
    if (typeof share?.localRoot === "string")
      roots.push({ path: share.localRoot, readOnly: share.role === "read-only" });
  }
  return roots;
}

/** The synced folder that `path` is, or is in; null when there is none. */
export async function syncedRootOf(path: string): Promise<SyncedRoot | null> {
  return (await syncedRoots()).find((root) => `${path}/`.startsWith(`${root.path}/`)) ?? null;
}
