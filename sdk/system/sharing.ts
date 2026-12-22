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
 * them; reading is free.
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
import { isReservedIn } from "./sharing/internal/reserved.ts";
import {
  getIdentity,
  getSharedPaths,
  setHostname,
  setSharedPaths,
  setSharingEnabled,
  sharedPathsProp,
  sharingEnabledProp,
} from "./neighbors/identity.ts";
import {
  servingEnabledProp as webServingProp,
  setServingEnabled as setWebServingNow,
} from "./web/config.ts";
import {
  servingEnabledProp as shellServingProp,
  setServingEnabled as setShellServingNow,
} from "./shell-server/config.ts";
import { sharingWorkerTransport } from "./sharing/internal/transport.ts";

/** Whether neighbors see this desktop's shared folders under `/Neighbors`. */
export const fileSharing = sharingEnabledProp;
/** The folders this desktop shares with its neighbors. */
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

/** Whether `path` may never be shared (the Trash, the Desktop, the programs' data folders). */
export function isReserved(path: string): boolean {
  return isReservedIn(path, { folder, appDataFolder });
}

/** `path` as neighbors see it, below the home folder: `/Photos` for
 *  that folder's full path as for `/Photos` itself. */
function asShared(path: string): string {
  const home = folder("home");
  return path.startsWith(`${home}/`) ? path.slice(home.length) : path;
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
 * A program is asked once whether it may change what this desktop shares.
 */
export async function setFileSharing(on: boolean, options: SharingOptions = {}): Promise<void> {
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
 * Shares the folder `path` with neighbors: "added", "reserved" (one that may never be shared) or "duplicate".
 *
 * The folder is in the home folder: its full path, or the path below it that
 * `sharedFolders` lists (`/Shared`).
 *
 * A program is asked once whether it may change what this desktop shares.
 */
export async function shareFolder(
  path: string,
  options: SharingOptions = {},
): Promise<"added" | "reserved" | "duplicate"> {
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.shareFolder(path);
  }
  const shared = asShared(path);
  if (isReserved(folder("home") + shared) || isReserved(path) || path === folder("home"))
    return "reserved";
  const current = await getSharedPaths();
  if (current.includes(shared)) return "duplicate";
  await checkProgramMay(options.program, "network");
  await setSharedPaths([...current, shared]);
  await announce([folder("home"), folder("desktop"), "/Neighbors"]);
  return "added";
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
  const current = await getSharedPaths();
  await setSharedPaths(current.filter((p: string) => p !== path && p !== asShared(path)));
  await announce([folder("home"), folder("desktop"), "/Neighbors"]);
}

/**
 * Serves this desktop's web site to neighbors, or stops.
 *
 * A program is asked once whether it may change what this desktop shares.
 */
export async function setWebServing(on: boolean, options: SharingOptions = {}): Promise<void> {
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
 * A program is asked once whether it may change what this desktop shares.
 */
export async function setShellServing(on: boolean, options: SharingOptions = {}): Promise<void> {
  const remote = sharingWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "network");
    return remote.setShellServing(on);
  }
  await checkProgramMay(options.program, "network");
  setShellServingNow(on);
}
