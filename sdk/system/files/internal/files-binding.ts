import type { FileChange } from "../../files.ts";
import type { IsContent, RealSpace } from "../../../platform/real-files.ts";
import type { AppVfs, VfsInstance } from "./vfs-instance.ts";
import type { FileEntry } from "./entries.ts";
import { YoreError } from "../../../std/errors.ts";
import { callingProgram, forDesktop } from "../../program/internal/calling.ts";
import type { Program } from "../../program/internal/program.ts";
import { closeRecords } from "./closed-records.ts";
import type { Sight } from "./sight.ts";

/** The top of a disc, or a folder that holds other things than one program. */
export type FolderKind = "disc" | "wide";

type FileOperations = Omit<VfsInstance, "dispose">;
/** App policy and history are shared. Mount admission belongs to the host composition. */
export type FileSystemHost = AppVfs &
  Pick<VfsInstance, "invalidate"> &
  Partial<Pick<VfsInstance, "init" | "mount">> & {
    /** Where the files are the computer's own (see RealFileOperations). */
    readonly realPath?: (path: string) => Promise<string | null>;
    /** Where Yore keeps its own things there, beside the app data. */
    readonly yoreFolders?: () => readonly string[];
    /** See `folderKind`. */
    readonly folderKind?: (path: string) => FolderKind | null;
    /** Whether a real path is on another computer, as far as the mounts that are
     *  listed (`listMounts`) do not say it. */
    readonly isShared?: (path: string) => boolean;
    /** The space of the disk `path` is on. */
    readonly spaceAt?: (path: string) => Promise<RealSpace | null>;
    /** See `checkMayOpen`, `checkMayGive` and `userPicked`. */
    readonly mayOpen?: (path: string) => Promise<void>;
    readonly mayGive?: (path: string) => Promise<void>;
    readonly picked?: (program: Program, paths: readonly string[]) => Promise<void>;
    /** See `lastingId`. */
    readonly lastingId?: (path: string) => Promise<string | null>;
    /** See `sightOf`. */
    readonly sightOf?: (path: string, isOld?: IsContent) => Promise<Sight>;
  };
let current: FileSystemHost | null = null;
export function bindFileSystem(host: FileSystemHost): () => void {
  if (current) throw new Error("Desktop filesystem is already bound");
  const bound = closeRecords(host);
  current = bound;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === bound) current = null;
  };
}
/** Capture the selected filesystem for a policy operation, retaining its
 * identity across awaits and keeping per-filesystem state isolated. */
export function boundFileSystem(): AppVfs {
  if (!current) throw new Error("Desktop filesystem is not bound");
  return current;
}
/** Folders with Yore's own things (settings, records) that are not in the app
 *  data. None in Yore's own files. */
export function yoreFolders(): readonly string[] {
  return current?.yoreFolders?.() ?? [];
}
/** What the computer knows of a real folder, whatever it is called and however
 *  its path is spelled; null when that is nothing, or nobody can tell. */
export function folderKind(path: string): FolderKind | null {
  return current?.folderKind?.(path) ?? null;
}
/** The kinds of mounts (`MountInfo.backend`) with other computers' files: the
 *  neighbors' folders, all in one, and what a file server shares. */
export const mountsOf = (backend: string) =>
  (current?.listMounts() ?? []).filter((mount) => mount.backend === backend);
const isBelow = (path: string, top: string) => path === top || path.startsWith(`${top}/`);
/** Whether `path`, as it is spelled, is on another computer: a neighbor's, or a
 *  server's. */
export function isSharedPlace(path: string): boolean {
  const tops = [...mountsOf("neighbors"), ...mountsOf("server")];
  return tops.some((mount) => isBelow(path, mount.path)) || (current?.isShared?.(path) ?? false);
}
/** Whether the folder is all of what another computer shares, or holds that: a
 *  neighbor's share is at `<neighbor>/<share>`. */
export const isShareTop = (path: string): boolean =>
  mountsOf("server").some((mount) => mount.path === path) ||
  mountsOf("neighbors").some(
    (mount) =>
      isBelow(path, mount.path) && path.slice(mount.path.length).split("/").length - 1 <= 2,
  );
/** What judges `path`. A host over the computer's own files has to have it:
 *  nothing passes there because it was forgotten. */
function judgeOf(name: "mayOpen" | "mayGive", path: string) {
  const host = boundFileSystem() as FileSystemHost;
  if (!host[name] && host.realPath)
    throw new YoreError(`EACCES: ${path}: this computer's files are not judged`, "EACCES");
  return host[name];
}
/** Rejects when the program at work may not open the file at `path`: before the
 *  path goes to somebody who opens it later, for no program (the desktop, for
 *  its picture). With no filesystem to ask it rejects too. */
export async function checkMayOpen(path: string): Promise<void> {
  await judgeOf("mayOpen", path)?.(path);
}
/** Rejects when the folder at `path` may not leave this computer with all that
 *  is in it (it is shared, or synced): one of Yore's own, whoever asks, and one
 *  with hidden files the program at work may not open. Asked by who takes the
 *  request, before it goes to another process or thread, and again by who
 *  carries it out. With no filesystem to ask it rejects too. */
export async function checkMayGive(path: string): Promise<void> {
  await judgeOf("mayGive", path)?.(path);
}
/** Asks the user for files with `pick`, and lets the program at work open what
 *  they picked. The dialog's own look at the disk is theirs, not its. */
export async function userPicked<T extends readonly string[] | null>(
  pick: () => Promise<T>,
): Promise<T> {
  const program = callingProgram();
  const paths = await forDesktop(pick);
  if (program && paths?.length) await current?.picked?.(program, paths);
  return paths;
}
/** Whether `path` is in the folder `root` once every symbolic link on the way
 *  is followed. One that is not there yet is where its folder is. */
export async function isFileInside(path: string, root: string): Promise<boolean> {
  const realPath = current?.realPath;
  // Yore's own files have no links to follow on the way to one.
  if (!realPath) return path === root || path.startsWith(`${root}/`);
  try {
    const top = await realPath(root);
    const real = (await realPath(path)) ?? (await realPath(path.slice(0, path.lastIndexOf("/"))));
    return top !== null && real !== null && (real === top || real.startsWith(`${top}/`));
  } catch {
    return false;
  }
}
/** The space of the disk `path` is on; null where that is not known. */
export async function spaceAt(path: string): Promise<RealSpace | null> {
  return (await (boundFileSystem() as FileSystemHost).spaceAt?.(path)) ?? null;
}
/** What tells the folder at `path` from another in its place, today and after
 *  the computer started again; null when nothing is there. */
export async function lastingId(path: string): Promise<string | null> {
  const files = boundFileSystem() as FileSystemHost;
  if (files.lastingId) return files.lastingId(path);
  return (await files.stat(path))?.id ?? null;
}
/** What is at `path` now, to change it only while it is still that. `isOld`
 *  knows what a file there holds: storage that cannot be sure of a file by its
 *  size and its time asks it before the file is replaced or thrown away. */
export async function sightOf(path: string, isOld?: IsContent): Promise<Sight> {
  const files = boundFileSystem() as FileSystemHost;
  if (!files.sightOf) throw new YoreError("Filesystem does not support sightOf", "ENOTSUP");
  return files.sightOf(path, isOld);
}
/** Whether a path can lead elsewhere through a symbolic link: the files are the
 *  computer's own. */
export const hasLinks = (): boolean => current?.realPath !== undefined;
/** Where `path` is once every symbolic link on the way is followed; null when
 *  nothing is there. */
export async function realPathOf(path: string): Promise<string | null> {
  return current?.realPath ? current.realPath(path) : path;
}
export function fileOperation<K extends keyof FileOperations>(name: K): FileOperations[K] {
  if (!current) throw new Error("Desktop filesystem is not bound");
  const operation = current[name];
  if (typeof operation !== "function")
    throw new YoreError(`Filesystem does not support ${name}`, "ENOTSUP");
  return operation as FileOperations[K];
}

/** `list` for a view, which only shows what it gets: an item that does not
 *  answer (it is behind a server that is gone) comes as its folder has it, with
 *  `isLate`, and is told of like a change once it does. Everyone else lists
 *  with `list`, which waits for it: of a late one nothing certain is said. */
export const listForView = (path: string): Promise<FileEntry[]> =>
  fileOperation("list")(path, { late: true });

/** Backend changes follow the same selected filesystem as public watch(). */
export function invalidateFileSystem(path: string, extra: Omit<FileChange, "path"> = {}): void {
  if (!current) throw new Error("Desktop filesystem is not bound");
  current.invalidate(path, extra);
}
