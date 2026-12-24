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
import type { CopyWatch } from "./copy-steps.ts";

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
  /** When the file was created (ms since 1970), where the host reports it
   *  reliably; absent elsewhere. With `device` and `inode` it tells a file
   *  from a later one given the same inode number. */
  readonly createdAt?: number;
  /** How many names the file has, when it has more than one. */
  readonly links?: number;
  /** The symbolic link this was reached by, when `path` itself is one:
   *  everything above says what it leads to. */
  readonly link?: RealLink;
}

/** A symbolic link: where it leads (absolute), and the link's own inode. */
export interface RealLink extends Pick<RealStat, "device" | "inode" | "createdAt"> {
  readonly target: string;
  /** Why it cannot be followed: nothing is there, or it leads round to itself
   *  (`gone`), or what is there may not or cannot be looked at (`closed`). The
   *  link is there all the same, and all else is said of the link itself. */
  readonly broken?: "gone" | "closed";
}

/** A volume's space, in bytes. */
export interface RealSpace {
  /** What this user may still write. */
  readonly free: number;
  readonly total: number;
}

/** A file kept open. While it is held no other file can have its inode
 *  number, and it says whether the file is still linked (a deleted or
 *  replaced file is not). */
export interface RealFileHold {
  /** The held file now, with its link count and when anything of it last
   *  changed: its links too, so of a file that has none, when it went. Null
   *  once closed. */
  stat(): (RealStat & { readonly links: number; readonly changedAt: number }) | null;
  /** Up to `count` of its bytes from `at`, though another file may have its
   *  name by now; fewer at its end. */
  read(at: number, count: number): Promise<Uint8Array>;
  close(): void;
}

/** Whether a volume keeps Yore attributes on its files. `unknown`: no probe
 *  file could be made there; the first real request's result decides. */
export type RealAttributeSupport = "supported" | "unsupported" | "unknown";

/**
 * Small named byte values kept on a file by the host filesystem (extended
 * attributes), in Yore's own namespace only: `computer.yore.<name>` on macOS,
 * `user.computer.yore.<name>` on Linux. Never the host's own or security
 * attributes. A rename keeps them; `RealFileOperations.write` carries them to
 * the replacement it installs; `copy` does not (a copy is a new file).
 *
 * Errors carry the errno name as `code`: `ENOTSUP` (the volume keeps none),
 * `EACCES`/`EPERM`, `ENOSPC`/`EDQUOT`, `E2BIG`/`ERANGE` (too large for the
 * volume), `ENOENT`, `EIO`. Nothing is reported stored unless it was.
 */
export interface RealFileAttributes {
  /** Probes `path`'s volume once (a disposable file beside `path`). */
  support(path: string): Promise<RealAttributeSupport>;
  /** The value, or null when the file has none by that name. */
  get(path: string, name: string): Promise<Uint8Array | null>;
  set(path: string, name: string, value: Uint8Array): Promise<void>;
  /** Removes the value; succeeds when there was none. */
  remove(path: string, name: string): Promise<void>;
  /** The Yore attribute names on the file (without the namespace). */
  list(path: string): Promise<string[]>;
}

/** How `RealFileOperations.move` moves. */
export interface RealMoveOptions extends CopyWatch {
  /** Replace the item that has the new name. */
  readonly overwrite?: boolean;
  /** Where the new name is on another volume, copy the item there, and then
   *  remove it here. (Rejects with `EXDEV` otherwise.) */
  readonly acrossVolumes?: boolean;
  /** Asked there of the item that was copied, before anything is removed: when
   *  it is not the one meant, nothing has moved (`EBUSY`). */
  readonly isMeant?: (item: RealStat) => boolean;
}

/** Whether a file that holds `content` holds what is known of it. */
export type IsContent = (content: Blob) => Promise<boolean>;

/** New content that is a file already, on the same volume: it is cloned where the
 *  volume can do that, and copied where not. */
export interface RealFileSource {
  readonly path: string;
  readonly size: number;
}

/** What a write made, told of the file itself and not of what has its name by
 *  then. */
export interface RealWritten {
  readonly stat: RealStat;
  /** The file held open, when that was asked for and can be. */
  readonly hold: RealFileHold | null;
}

/** One item's copy (`made`), and what the original was when it was copied: other
 *  programs may have changed it since it was looked at before. */
export interface RealCopy {
  readonly was: RealStat;
  readonly made: RealStat;
}

/** What was copied, told of the copies themselves: each by the way to it in the
 *  item, "" the item itself. Empty where nothing had to be. */
export type RealCopies = ReadonlyMap<string, RealCopy>;

/** Runs `run`, which moves the item at `from` to `to`, on the real places of
 *  both; rejects, and runs nothing, where that may not be. */
export type RealMoving = (
  from: string,
  to: string,
  run: (from: string, to: string) => Promise<void>,
) => Promise<void>;

/** A place that an operation works on. */
export interface RealUse {
  /** A real one (`placeOf`). */
  readonly place: string;
  /** The operation makes the folders around it that are missing. */
  readonly makes?: boolean | undefined;
}

/** An item as the folder it is in has it. */
export interface RealName {
  readonly name: string;
  /** `unknown` where the folder does not say. */
  readonly kind: RealStat["kind"] | "link" | "unknown";
  /** Where a link leads, whatever is there. */
  readonly target?: string;
}

/** The host's real files. Every operation rejects with a Node-style error
 *  whose `code` is the errno name (`ENOENT`, `EEXIST`, `EACCES`, …). */
export interface RealFileOperations {
  /** Yore attributes, where the host binding has them. */
  readonly attributes?: RealFileAttributes;
  /** Runs `run` on the places of `uses`, by paths that lead through the folders
   *  they are in: these are held open meanwhile, so what gets their names is
   *  not what is used. A link that has the place of such a folder is refused,
   *  and a folder that is missing rejects with `ENOENT` (see `makes`). The operations do not follow one that an item itself
   *  became, either, but for `stat` and the attributes that are only read.
   *  Where a host or a volume cannot do that, `run` gets the places. */
  within?<T>(uses: readonly RealUse[], run: (at: string[]) => Promise<T>): Promise<T>;
  /** The item at `path`, or null when there is none. */
  stat(path: string): Promise<RealStat | null>;
  /** The names in a folder, in no particular order, and what the folder itself
   *  says each is: no item is asked, so one that does not answer (a server
   *  that is gone) holds nothing up. */
  names(path: string): Promise<RealName[]>;
  /** A folder's items, in no particular order, its broken links with them.
   *  Rejects when an item that is there cannot be looked at. */
  list(path: string): Promise<{ name: string; stat: RealStat }[]>;
  read(path: string): Promise<Uint8Array>;
  /** Up to `length` bytes from `offset`, without reading the rest: fewer only
   *  at the file's end. */
  readAt(path: string, offset: number, length: number): Promise<Uint8Array>;
  /** The file at `path` as a Blob that reads its bytes when they are asked
   *  for, and still can when another file has taken its name: a large file
   *  need not be in memory to be read here and there. The file is held while
   *  this realm has the Blob or a part of it; whoever hands a copy to a worker
   *  keeps its own for as long as the worker reads. */
  openBlob?(path: string, type: string): Promise<Blob>;
  /** The space of the volume `path` is on, or will be on. Null where nobody
   *  says, as a file server may not. */
  space?(path: string): Promise<RealSpace | null>;
  /** Where `path` leads with every symbolic link followed, or null when it
   *  has no item. A link that leads nowhere rejects with `ENOENT`. */
  realPath?(path: string): Promise<string | null>;
  /** Replaces the file atomically: a temporary file in the same folder,
   *  renamed over it, with the original's permissions (and owner, where
   *  allowed). The file is usually a new inode afterwards. A symlink is
   *  written through (its target is replaced, the link stays); a file with
   *  several hard links is rewritten in place and keeps its inode. Yore
   *  attributes are carried to the replacement before it is renamed into
   *  place; other extended attributes and the creation date are not.
   *  `holds`: whether to hold the file it made. `isMeant` is asked of what has
   *  the name (null: nothing) when the bytes are on the disk and take its place:
   *  an item that is not the one meant stays, and nothing is written
   *  (`EBUSY`). A link is never the one. `isOld` is asked of what the item holds,
   *  read once more, before that is deleted: a size and a time do not always
   *  tell of a save (a server's are known late, FAT's times are to two seconds). */
  write(
    path: string,
    bytes: Uint8Array | RealFileSource,
    holds?: (stat: RealStat) => boolean,
    isMeant?: (item: RealStat | null) => boolean,
    isOld?: IsContent,
  ): Promise<RealWritten>;
  /** Appends to the file, creating it when missing; resolves with what it is. */
  append(path: string, bytes: Uint8Array): Promise<RealStat>;
  /** Cuts the file to its first `length` bytes, in place; the same. */
  truncate?(path: string, length: number): Promise<RealStat>;
  /** Writes over what the file has from `offset` on, in place, and past its end
   *  makes it longer; what lies between is zeros. The same. */
  writeAt?(path: string, offset: number, bytes: Uint8Array): Promise<RealStat>;
  /** Resolves when what was written to the file in place is on the disk itself:
   *  a computer that stops then has it. */
  sync?(path: string): Promise<void>;
  mkdir(path: string, recursive: boolean): Promise<void>;
  /** Gives the item at `from` the name `to`, in one step. Another item that
   *  has that name is never replaced (`EEXIST`) unless `overwrite` says so; a
   *  new spelling of the item's own name is no other item. */
  move(from: string, to: string, options?: RealMoveOptions): Promise<RealCopies>;
  /** Copies the item at `from`, a folder with all that is in it, to a new item
   *  at `to`: all of it, or nothing. A link is copied as a link: one that
   *  leads somewhere in the folder leads there in the copy. */
  copy(from: string, to: string, watch?: CopyWatch): Promise<RealCopies>;
  /** Removes a file, a folder whose listing is empty, or a link (never what
   *  it leads to). */
  remove(path: string): Promise<void>;
  /** Makes a symbolic link at `path`; rejects with `EEXIST` over an item. */
  link?(path: string, target: string): Promise<void>;
  /** Opens the regular file at `path` to hold it (see RealFileHold); null
   *  when it is not one or cannot be opened. */
  hold?(path: string): Promise<RealFileHold | null>;
  /** The one real path of what `path` leads to: every link followed, `..`
   *  and the host's other spellings of a path resolved, and names spelled as
   *  they are stored. Something not there yet, or a link to nothing, is where
   *  it would be made. With `itself`, a link at `path` is not followed: what a
   *  move or a removal takes is the link. */
  placeOf(path: string, itself?: boolean): Promise<string>;
  /** Where the inode is now, or null when it has no path. */
  pathOfInode(device: number, inode: number): Promise<string | null>;
  /** `pathOfInode` finds only the files this process holds (Linux names an
   *  open file's path, no other's), so an open document is held whatever its
   *  volume records. */
  readonly pathNeedsHold?: boolean;
  isWritable(path: string): Promise<boolean>;
  /** The user's home folder. */
  homeDirectory(): string;
  /** Reports every changed path under `path` — recursively, or with
   *  `recursive: false` only its direct items. Returns the stop. */
  watch(
    path: string,
    onChange: (path: string) => void,
    options?: {
      readonly recursive?: boolean;
      /** Not everything could be told: what is in `path` has to be looked at.
       *  A host that cannot say so never calls it. */
      readonly onLost?: () => void;
      /** The folder itself went, or another has its place: nothing more is told
       *  of what is there. */
      readonly onGone?: () => void;
    },
  ): () => void;
}

/** How the temporary file an atomic `write` renames into place is named
 *  begins: a watcher ignores these. */
export const REAL_WRITE_TEMP_PREFIX = ".yore-write-";
/** … and goes on for one that exchanges names with what it replaces. */
export const EXCHANGED = "exchanged-";
/** The longest name every volume takes, in bytes (an encrypted home's). A
 *  temporary one that would be longer has only the end of the file's own. */
export const LONGEST_NAME = 143;

/** Whether a file called `name` was exchanged for another, or was about to be. */
export const isExchanged = (name: string): boolean =>
  name.startsWith(REAL_WRITE_TEMP_PREFIX + EXCHANGED);

/** What a file called `name` is to its user: one that is just being saved says
 *  so at the end of its temporary name. */
export function nameToUser(name: string): string {
  if (!name.startsWith(REAL_WRITE_TEMP_PREFIX)) return name;
  const own = name.slice(REAL_WRITE_TEMP_PREFIX.length);
  return /^(?:exchanged-)?\d+-\d+-[a-z0-9]*-(.+)$/s.exec(own)?.[1] ?? name;
}

/** Whether a file called `own` can be the one that has the temporary `name` for
 *  now, by its name: of a long one only the end is in there. */
export function mayBeOf(name: string, own: string): boolean {
  const its = nameToUser(name);
  if (its === own) return true;
  // (What did not fit was a whole letter, of at most four bytes.)
  const isFull = new TextEncoder().encode(name).length > LONGEST_NAME - 4;
  return isFull && its !== name && own.endsWith(its);
}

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

/** Whether the user's files are the computer's own, not Yore's in a browser. */
export function hasRealFiles(): boolean {
  return current !== null;
}

/** The bound real file operations. */
export function realFileOperations(): RealFileOperations {
  if (!current) throw new Error("Real file operations are not bound");
  return current;
}
