// Sharing settings store — the reserved-path policy, the shared-folder
// mutations (dedup + reserved rejection + hello re-broadcast + VFS
// invalidation), and the script-permissions map read/mutation. Headless-clean
// at module load (the identity / net-fs / VFS modules it imports do their IDB
// work lazily); the view owns the dialogs, signals, and status copy.

import { getSharedPaths, setSharedPaths } from "../../net-fs/identity.ts";
import { loadOrCreate, setPref } from "../../identity.ts";
import { PERMISSIONS_PREF_KEY } from "../../scripting/permissions.ts";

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
    import("../../net-fs/lobby.ts"),
    import("../../vfs/index.ts"),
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

// ── script permissions (issue #66) ──
export type PermValue = "always" | "never";
export type PermMap = Record<string, PermValue>;

// Read the persisted permission map out of identity prefs, shaped as the
// sorted row list the view renders.
export async function loadPermissions(): Promise<Array<{ appId: string; value: PermValue }>> {
  const prefs = (await loadOrCreate()).prefs as Record<string, unknown>;
  const map = (prefs[PERMISSIONS_PREF_KEY] || {}) as PermMap;
  return Object.keys(map)
    .sort()
    .map((appId) => ({ appId, value: map[appId] }));
}

// Persist one app's permission choice; "ask" forgets the saved choice.
export async function setPermission(appId: string, value: string): Promise<void> {
  const cur = {
    ...(((await loadOrCreate()).prefs as Record<string, unknown>)[PERMISSIONS_PREF_KEY] as
      | PermMap
      | undefined),
  };
  if (value === "ask") delete cur[appId];
  else cur[appId] = value as PermValue;
  await setPref(PERMISSIONS_PREF_KEY, cur);
}
