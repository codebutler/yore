// File Sharing store (folded in from settings-sharing) — the reserved-path
// policy, the shared-folder mutations (dedup + reserved rejection + hello
// re-broadcast + VFS invalidation). Headless-clean at module load (the
// identity / net-fs / VFS modules it imports do their IDB work lazily);
// sharing-view.ts owns the dialogs, signals, and status copy. (The
// script-permissions map moved to settings-security/store.ts.)

import {
  getIdentity,
  getSharedPaths,
  setHostname,
  setSharedPaths,
} from "../../../sdk/system/neighbors/identity.ts";

// Post-pick guard: the picker shows everything, so we refuse these
// system / owner-private slots after the user picks. Keep paths
// fully qualified so a deep-nested look-alike (e.g. /Work/Desktop)
// wouldn't accidentally match.
const RESERVED = new Set(["/Home/Trash", "/Home/Desktop"]);
// Prefix-blocked subtrees: any path inside these can't be shared
// either. /Home/Library holds Mail/Calendar/Cards data + the
// taskbar's Launcher pins — sharing those leaks private state and
// (for Launcher) confuses what "shared" even means.
const RESERVED_PREFIXES = ["/Home/Library"];

export function isReserved(path: string): boolean {
  if (RESERVED.has(path)) return true;
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

// After a shared-folder change: tell peers right away if the lobby is up
// (otherwise the new list goes out on the next hello when net-fs comes
// online), and bump the VFS paths whose views render share state. Desktop
// subscribers listen on /Home/Desktop; bump both so the shared-folder
// overlay glyph re-renders alongside Filer.
//
// net-fs/lobby.js and vfs/index.js are NOT load-clean headless (their import
// chains reach window-level UI modules), so they're dynamic-imported at call
// time — the packages/install.js pattern — keeping this store importable
// under bun.
async function announceFolderChange(): Promise<void> {
  const [{ broadcastHello, isStarted }, { invalidate }] = await Promise.all([
    import("../../../sdk/system/neighbors/internal/lobby.ts"),
    import("../../../sdk/system/files/internal/changes.ts"),
  ]);
  if (isStarted()) broadcastHello();
  invalidate("/Home");
  invalidate("/Home/Desktop");
  invalidate("/Neighbors");
}

export type AddFolderResult = "added" | "reserved" | "duplicate";

// Share one more folder. Rejects reserved paths and dedups against the
// current list; on success persists + announces. The caller maps the result
// to status copy.
export async function addSharedFolder(path: string): Promise<AddFolderResult> {
  if (isReserved(path)) return "reserved";
  const current = await getSharedPaths();
  if (current.includes(path)) return "duplicate";
  await setSharedPaths([...current, path]);
  await announceFolderChange();
  return "added";
}

// Stop sharing a folder: persist the filtered list + announce.
export async function removeSharedFolder(path: string): Promise<void> {
  const current = await getSharedPaths();
  await setSharedPaths(current.filter((p: string) => p !== path));
  await announceFolderChange();
}

export type SaveComputerNameResult = "saved" | "empty";

// Persist a new computer (hostname) name: no-ops if unchanged, tells peers
// right away if the lobby is up (otherwise the new name goes out on the next
// hello when net-fs comes online), and invalidates /Neighbors so Filer's
// share overlay + peer listings re-render. Mirrors announceFolderChange's
// dynamic-import posture (net-fs/lobby.js and vfs/index.js are NOT load-clean
// headless) — the caller keeps only validation copy, focus, and signal
// updates.
export async function saveComputerName(next: string): Promise<SaveComputerNameResult> {
  const trimmed = next.trim();
  if (!trimmed) return "empty";
  const id = await getIdentity();
  if (trimmed !== id.hostname) {
    await setHostname(trimmed);
    const [{ broadcastHello, isStarted }, { invalidate }] = await Promise.all([
      import("../../../sdk/system/neighbors/internal/lobby.ts"),
      import("../../../sdk/system/files/internal/changes.ts"),
    ]);
    if (isStarted()) broadcastHello();
    invalidate("/Neighbors");
  }
  return "saved";
}
