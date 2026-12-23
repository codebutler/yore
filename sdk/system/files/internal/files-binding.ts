import type { FileChange } from "../../files.ts";
import type { AppVfs, VfsInstance } from "./vfs-instance.ts";
import { YoreError } from "../../../std/errors.ts";

type FileOperations = Omit<VfsInstance, "dispose">;
/** App policy and history are shared. Mount admission belongs to the host composition. */
export type FileSystemHost = AppVfs &
  Pick<VfsInstance, "invalidate"> &
  Partial<Pick<VfsInstance, "init" | "mount">> & {
    /** Where the files are the computer's own (see RealFileOperations). */
    readonly realPath?: (path: string) => Promise<string | null>;
    /** Where Yore keeps its own things there, beside the app data. */
    readonly yoreFolders?: readonly string[];
  };
let current: FileSystemHost | null = null;
export function bindFileSystem(host: FileSystemHost): () => void {
  if (current) throw new Error("Desktop filesystem is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
/** Capture the selected filesystem for a policy operation, retaining its
 * identity across awaits and keeping per-filesystem state isolated. */
export function boundFileSystem(): AppVfs {
  if (!current) throw new Error("Desktop filesystem is not bound");
  return current;
}
/** Where `path` is once every symbolic link on the way is followed; null when
 *  nothing is there. */
export async function realPathOf(path: string): Promise<string | null> {
  return current?.realPath ? current.realPath(path) : path;
}
/** Folders with Yore's own things (settings, records) that are not in the app
 *  data. None in Yore's own files. */
export function yoreFolders(): readonly string[] {
  return current?.yoreFolders ?? [];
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
export function fileOperation<K extends keyof FileOperations>(name: K): FileOperations[K] {
  if (!current) throw new Error("Desktop filesystem is not bound");
  const operation = current[name];
  if (typeof operation !== "function")
    throw new YoreError(`Filesystem does not support ${name}`, "ENOTSUP");
  return operation as FileOperations[K];
}

/** Backend changes follow the same selected filesystem as public watch(). */
export function invalidateFileSystem(path: string, extra: Omit<FileChange, "path"> = {}): void {
  if (!current) throw new Error("Desktop filesystem is not bound");
  current.invalidate(path, extra);
}
