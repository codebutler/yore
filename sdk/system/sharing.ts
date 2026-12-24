// What this desktop shares on YoreNet, as a program reads and changes it:
// its computer name, file sharing and the folders it shares under
// /Neighbors, and whether it serves its web site and shell. The records are
// neighbors/identity.ts, web/config.ts and shell-server/config.ts; Settings
// ▸ YoreNet (Sharing, Server) is the panel over the same calls. Wren's
// Sharing is generated from this file.

/**
 * What this desktop shares with its neighbors on YoreNet: its name, its folders, its site and its shell.
 *
 * Neighbors see this desktop under `/Neighbors` by its computer name, with
 * the folders it shares; they may also browse its web site (the site folder)
 * and open its shell when those are served. Each of these exposes the
 * user's files or machine, so a program is asked once whether it may change
 * them, and one that did not come with Yore cannot turn file sharing, the site
 * or the shell on; reading is free.
 *
 * @example
 * ```wren
 * import "system/sharing" for Sharing
 * System.print(Sharing.sharedFolders) //> [/Shared]
 * System.print(Sharing.fileSharing) //> true
 * ```
 *
 * @wren-service
 */

import type { Program } from "./program/internal/program.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import { appDataFolder, folder } from "./files.ts";
import { checkMayGive } from "./files/internal/files-binding.ts";
import { isHiddenIn, isReservedIn, overlapOf, sharedPathIn } from "./sharing/internal/reserved.ts";
import {
  addSharedPath,
  getIdentity,
  getSharedPaths,
  removeSharedPath,
  setHostname,
  setSharingEnabled,
  sharedPathsProp,
  sharingEnabledProp,
  silentPathsProp,
} from "./neighbors/identity.ts";
import {
  servingEnabledProp as webServingProp,
  setServingEnabled as setWebServingNow,
} from "./web/config.ts";
import {
  servingEnabledProp as shellServingProp,
  setServingEnabled as setShellServingNow,
} from "./shell-server/config.ts";
import { mustBeTurnedOnByUser } from "./sharing/internal/letting-in.ts";
import { sharingWorkerTransport } from "./sharing/internal/transport.ts";

/** Whether neighbors see this desktop's shared folders under `/Neighbors`. */
export const fileSharing = sharingEnabledProp;
/** The folders this desktop shares with its neighbors, each as a path from the home folder (`/Pictures`). */
export const sharedFolders = sharedPathsProp;
/** Whether neighbors can browse this desktop's web site (the site folder). */
export const webServing = webServingProp;
/** Whether neighbors can open this desktop's shell. */
export const shellServing = shellServingProp;

/** Who is asking (the caller supplies it). */
export interface SharingOptions {
  /** The program asking; it is asked once whether it may change what this desktop shares. */
  readonly program?: Program;
}

/** Whether the folder `path`, from the root or from the home folder, may never be shared (the Trash, the Desktop, a hidden folder, the programs' data folders, the home folder that holds them). */
export function isReserved(path: string): boolean {
  return isReservedIn(path, { folder, appDataFolder });
}

async function announce(paths: readonly string[]): Promise<void> {
  const [{ broadcastHello, isStarted }, { invalidate }] = await Promise.all([
    import("./neighbors/internal/lobby.ts"),
    import("./files/internal/changes.ts"),
  ]);
  const announcement = isStarted() ? broadcastHello() : undefined;
  for (const path of paths) invalidate(path);
  if (announcement) await announcement;
}

/** What became of a folder that was to be shared. */
export type ShareAnswer =
  | "added"
  | "reserved"
  | "hidden"
  | "inside"
  | "holds"
  | "duplicate"
  | "unshared";

const refusalOf = (path: string) => (isHiddenIn(path, { folder }) ? "hidden" : "reserved");

/** This desktop's name as its neighbors see it. */
export async function computerName(): Promise<string> {
  const remote = sharingWorkerTransport();
  if (remote) return remote.computerName();
  return (await getIdentity()).hostname;
}

/**
 * Renames this desktop for its neighbors; "empty" when `name` is blank.
 *
 * A program is asked once whether it may change what this desktop shares.
 */
export async function setComputerName(
  name: string,
  options: SharingOptions = {},
): Promise<"saved" | "empty"> {
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.setComputerName(name);
  }
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  await checkProgramMay(options.program, "network");
  const id = await getIdentity();
  if (trimmed !== id.hostname) {
    await setHostname(trimmed);
    await announce(["/Neighbors"]);
  }
  return "saved";
}

/**
 * Turns file sharing on or off: whether neighbors see this desktop's shared folders.
 *
 * A program is asked once whether it may change what this desktop shares. One
 * that did not come with Yore can only turn it off: letting others in is for
 * the user to turn on, in Settings.
 */
export async function setFileSharing(on: boolean, options: SharingOptions = {}): Promise<void> {
  if (on) mustBeTurnedOnByUser(options.program, "file sharing");
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.setFileSharing(on);
  }
  await checkProgramMay(options.program, "network");
  await setSharingEnabled(on);
}

/**
 * Shares the folder `path` with neighbors: "added", or why not.
 *
 * It is "reserved" (one that may never be shared), "hidden" (it is in a folder
 * whose name starts with a dot, where programs keep passwords and keys),
 * "inside" (in a folder that is shared already), "holds" (a folder in it is
 * shared already), "duplicate", or "unshared" (somebody stopped sharing it
 * before its disk had answered).
 *
 * `path` names a folder in the home folder, from the root (`Files.folder("pictures")`)
 * or from the home folder (`/Pictures`, as `sharedFolders` lists it).
 * A program is asked once whether it may change what this desktop shares.
 */
export async function shareFolder(
  path: string,
  options: SharingOptions = {},
): Promise<ShareAnswer> {
  const remote = sharingWorkerTransport();
  if (remote) {
    // Both are asked here: the program does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    const given = sharedPathIn(path, { folder, appDataFolder });
    if (given === null) return refusalOf(path);
    await checkMayGive(folder("home") + given);
    return remote.shareFolder(path);
  }
  const shared = sharedPathIn(path, { folder, appDataFolder });
  if (shared === null) return refusalOf(path);
  const listed = [...(await getSharedPaths()), ...silentPathsProp.get()];
  if (listed.includes(shared)) return "duplicate";
  const overlap = overlapOf(shared, listed);
  if (overlap) return overlap;
  await checkProgramMay(options.program, "network");
  const result = await addSharedPath(shared, () => checkMayGive(folder("home") + shared));
  if (result === "added") await announce([folder("home"), folder("desktop"), "/Neighbors"]);
  return result;
}

/**
 * Stops sharing the folder `path` (its files stay).
 *
 * A program is asked once whether it may change what this desktop shares.
 */
export async function unshareFolder(path: string, options: SharingOptions = {}): Promise<void> {
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.unshareFolder(path);
  }
  await checkProgramMay(options.program, "network");
  const shared = sharedPathIn(path, { folder, appDataFolder });
  if (shared === null) return;
  await removeSharedPath(shared);
  await announce([folder("home"), folder("desktop"), "/Neighbors"]);
}

/**
 * Serves this desktop's web site to neighbors, or stops.
 *
 * A program is asked once whether it may change what this desktop shares. One
 * that did not come with Yore can only turn it off: letting others in is for
 * the user to turn on, in Settings.
 */
export async function setWebServing(on: boolean, options: SharingOptions = {}): Promise<void> {
  if (on) mustBeTurnedOnByUser(options.program, "the web site");
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.setWebServing(on);
  }
  await checkProgramMay(options.program, "network");
  setWebServingNow(on);
}

/**
 * Lets neighbors open this desktop's shell, or stops.
 *
 * A program is asked once whether it may change what this desktop shares. One
 * that did not come with Yore can only turn it off: letting others in is for
 * the user to turn on, in Settings.
 */
export async function setShellServing(on: boolean, options: SharingOptions = {}): Promise<void> {
  if (on) mustBeTurnedOnByUser(options.program, "the shell for others");
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.setShellServing(on);
  }
  await checkProgramMay(options.program, "network");
  setShellServingNow(on);
}
