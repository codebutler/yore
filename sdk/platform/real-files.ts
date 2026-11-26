/**
 * The host's real filesystem: what a standalone app's Files backend
 * (`sdk/system/files/internal/real-file-system.ts`) reads and writes through.
 *
 * Paths are real absolute paths on the host. The macOS root binds a Bun
 * implementation (`sdk/platform/native/real-files.ts`, with
 * `sdk/platform/native/macos/inode-path.ts` resolving an inode to its path);
 * YoreOS binds none: it keeps its own VFS. Asked for with nothing bound,
 * `realFileOperations()` throws "Real file operations are not bound".
 */

/** What a real file or folder is. */
export interface RealStat {
  readonly kind: "file" | "directory";
  /** Bytes; 0 for a directory. */
  readonly size: number;
  /** When it last changed, in milliseconds since 1970. */
  readonly modifiedAt: number;
  /** The device it is on. With `inode` it names the file across renames. */
  readonly device: number;
  readonly inode: number;
}

/** The host's real files. Every operation rejects with a Node-style error
 *  whose `code` is the errno name (`ENOENT`, `EEXIST`, `EACCES`, …). */
export interface RealFileOperations {
  /** The item at `path`, or null when there is none. */
  stat(path: string): Promise<RealStat | null>;
  /** A folder's items, in no particular order. */
  list(path: string): Promise<{ name: string; stat: RealStat }[]>;
  read(path: string): Promise<Uint8Array>;
  /** Replaces the file atomically: a temporary file in the same folder,
   *  renamed over it, with the original's permissions (and owner, where
   *  allowed). The file is usually a new inode afterwards. A symlink is
   *  written through (its target is replaced, the link stays); a file with
   *  several hard links is rewritten in place and keeps its inode. Extended
   *  attributes and the creation date are not carried over. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Appends to the file, creating it when missing. */
  append(path: string, bytes: Uint8Array): Promise<void>;
  mkdir(path: string, recursive: boolean): Promise<void>;
  move(from: string, to: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  /** Removes a file or an empty folder. */
  remove(path: string): Promise<void>;
  /** Where the inode is now, or null when it has no path. */
  pathOfInode(device: number, inode: number): Promise<string | null>;
  isWritable(path: string): Promise<boolean>;
  /** The user's home folder. */
  homeDirectory(): string;
  /** Reports every changed path under `path` — recursively, or with
   *  `recursive: false` only its direct items. Returns the stop. */
  watch(
    path: string,
    onChange: (path: string) => void,
    options?: { readonly recursive?: boolean },
  ): () => void;
}

/** How the temporary file an atomic `write` renames into place is named
 *  begins: a watcher ignores these. */
export const REAL_WRITE_TEMP_PREFIX = ".yore-write-";

let current: RealFileOperations | null = null;

export function bindRealFileOperations(ops: RealFileOperations): () => void {
  if (current) throw new Error("Real file operations are already bound");
  current = ops;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === ops) current = null;
  };
}

/** The bound real file operations. */
export function realFileOperations(): RealFileOperations {
  if (!current) throw new Error("Real file operations are not bound");
  return current;
}
