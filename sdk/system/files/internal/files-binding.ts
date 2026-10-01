import type * as BrowserFiles from "./browser-file-operations.ts";
import type { FileChange } from "../../files.ts";
import type { AppVfs } from "./vfs-instance.ts";
import { YoreError } from "../../../std/errors.ts";

type FileOperations = {
  [K in keyof typeof BrowserFiles as (typeof BrowserFiles)[K] extends (...args: never[]) => unknown
    ? K
    : never]: (typeof BrowserFiles)[K];
};
/** Existing app operations are required. Extended history/mount capabilities
 * remain explicit and report ENOTSUP when the host does not supply them. */
export type FileSystemHost = AppVfs &
  Partial<FileOperations> & {
    invalidate(path: string, extra?: Omit<FileChange, "path">): void;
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
