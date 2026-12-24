// Moving and copying real files without losing any: a name that is taken is
// never written over unless the caller says so, an item that goes to another
// volume is whole there before the original is removed, and a link is moved
// or copied as a link, never followed.
import {
  chmod,
  chown,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { YoreError } from "../../std/errors.ts";
import { copyRangeHost } from "../copy-range.ts";
import { copySteps, type CopySteps, type CopyWatch } from "../copy-steps.ts";
import {
  EXCHANGED,
  LONGEST_NAME,
  REAL_WRITE_TEMP_PREFIX,
  type IsContent,
  type RealFileAttributes,
  type RealMoveOptions,
} from "../real-files.ts";
import { anotherByNow, placeOf, sameInode, withFolder, withNewFolder } from "./open-folders.ts";
import { asideOf } from "./aside-name.ts";
import type { FileBlobs } from "./real-file-blobs.ts";
import { copyYoreAttributes } from "./real-file-attribute-copy.ts";
import { areTwoEntries } from "./two-entries.ts";
import { volumeKind, type VolumeKind } from "./volume-kind.ts";
import { writeAll } from "./write-all.ts";

/** Renames `from` to `to` in one step, only where `to` is no item yet. Answers
 *  the errno name of a failure (`EEXIST`), null once it is done. */
export type RenameNew = (from: string, to: string) => string | null;

/** Has the items at two paths take each other's name, in one step. Answers as
 *  `RenameNew` does. */
export type Exchange = (one: string, other: string) => string | null;

export interface MoveTools {
  /** The host's one-step rename that replaces nothing, where it has one. */
  readonly renameNew?: RenameNew | null | undefined;
  readonly exchange?: Exchange | null | undefined;
  readonly attributes?: RealFileAttributes | null | undefined;
  /** What stands behind a folder (`volumeKind` when none). */
  readonly volumeKind?: (path: string) => Promise<VolumeKind>;
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** Makes a link. A disk that has none (FAT, some servers) says EPERM, which
 *  sounds as if the user may not. */
export async function makeLink(
  path: string,
  target: string,
  make: (target: string, path: string) => Promise<void> = symlink,
): Promise<void> {
  try {
    await make(target, path);
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(String(codeOf(error)))) throw error;
    throw new YoreError("This disk can’t hold links.", "ENOTSUP", { cause: error });
  }
}
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const taken = (path: string) => new YoreError(`EEXIST: ${path} already exists`, "EEXIST");

let sequence = 0;
/** A name of our own for what is not whole yet. `owner` begins what one program
 *  finds its own by. */
export function temporaryIn(folder: string, owner = ""): string {
  sequence += 1;
  const mark = Math.random().toString(36).slice(2, 8);
  return join(
    folder,
    `${REAL_WRITE_TEMP_PREFIX}${owner}${String(process.pid)}-${String(sequence)}-${mark}`,
  );
}

/** One beside `path` for its new bytes. It ends with the file's own name (see
 *  `nameToUser`), or with what there is room for of its end. */
export function temporaryFor(path: string, owner = ""): string {
  const temporary = temporaryIn(dirname(path), owner);
  const letters = Array.from(basename(path));
  const room = LONGEST_NAME - Buffer.byteLength(basename(temporary)) - 1;
  while (Buffer.byteLength(letters.join("")) > room) letters.shift();
  return `${temporary}-${letters.join("")}`;
}

async function itemAt(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null;
    throw error;
  }
}

/** What there is at `to`, seen from `from`: nothing or another item; `from`
 *  itself, which a disk gives the other spelling of its name; perhaps `from`
 *  itself, where a rename could lose it; or it can't be told. */
type Meant = "another" | "itself" | "perhaps" | "unknown";

async function whatIsAt(from: string, to: string, kindOf = volumeKind): Promise<Meant> {
  const [a, b] = [await itemAt(from), await itemAt(to)];
  if (a === null || b === null) return "another";
  const isDisk = (await kindOf(dirname(to))) === "disk";
  const isSame = sameInode(a, b);
  if (isDisk && !isSame) return "another";
  const [old, now] = [basename(from), basename(to)];
  try {
    // (The folders may be known by a way through them that says no names.)
    const [around, folder] = [await realpath(dirname(from)), await realpath(dirname(to))];
    // (A Mac's own rename is for a Mac's volumes to do right.)
    if (isSame && old !== now && around === folder && (isDisk || process.platform === "darwin"))
      // Two hard links are two items.
      return (await readdir(folder)).includes(now) ? "another" : "itself";
    // Their sizes and times would not do: the system keeps what a server said
    // of them for a while, of each name by itself.
    return (await areTwoEntries(join(around, old), join(folder, now), readdir))
      ? "another"
      : "perhaps";
  } catch {
    // The folder can't be listed. Two that look alike are taken for one.
    const looks = (item: Stats) => [item.isDirectory(), item.size, item.mtimeMs].join();
    return isSame || looks(a) === looks(b) ? "perhaps" : "unknown";
  }
}

// (Neither is EEXIST: that is another item, which may be replaced.)
const onlyRespelled = () =>
  new YoreError(
    "Only the spelling would change, which doesn’t work in this folder. Choose another name first.",
    "ENOTSUP",
  );
const cannotList = () =>
  new YoreError(
    "This folder can’t be read, so nothing in it was replaced. Choose another name.",
    "ENOTSUP",
  );

/** What a volume says that has no such rename. */
const NOT_KNOWN = new Set(["EINVAL", "ENOSYS", "ENOTSUP"]);

/** Renames `from` to `to`, and rejects with `EEXIST` where that would replace
 *  another item. */
export async function renameToNew(
  from: string,
  to: string,
  renameNew: RenameNew | null | undefined,
  kindOf?: MoveTools["volumeKind"],
): Promise<void> {
  const refused = renameNew ? renameNew(from, to) : "ENOSYS";
  if (refused === null) return;
  if (refused !== "EEXIST" && refused !== "ENOTEMPTY" && !NOT_KNOWN.has(refused))
    throw new YoreError(`${refused}: cannot move ${from} to ${to}`, refused);
  const there = await whatIsAt(from, to, kindOf);
  if (there === "perhaps") throw onlyRespelled();
  if (there === "itself") {
    await rename(from, to);
    // Linux takes the two spellings on a FAT volume for one name, and does
    // nothing: it goes by way of a name of our own.
    if ((await readdir(dirname(to))).includes(basename(to))) return;
    const between = temporaryIn(dirname(from));
    await rename(from, between);
    try {
      await rename(between, to);
    } catch (error) {
      await rename(between, from);
      throw error;
    }
    return;
  }
  if (!NOT_KNOWN.has(refused)) throw taken(to);
  // The name is claimed with an empty item, which cannot be made over
  // another, and that is what the rename replaces.
  const item = await lstat(from);
  try {
    if (item.isDirectory()) await mkdir(to);
    else await (await open(to, "wx", 0o600)).close();
  } catch (error) {
    throw codeOf(error) === "EEXIST" ? taken(to) : error;
  }
  const claim = await lstat(to);
  const stillOurs = async () => {
    const now = await itemAt(to);
    return now !== null && sameInode(now, claim) && now.mtimeMs === claim.mtimeMs;
  };
  try {
    if (!(await stillOurs())) throw taken(to);
    await rename(from, to);
  } catch (error) {
    // (A folder goes only while it is empty.)
    if (await stillOurs().catch(() => false))
      await (item.isDirectory() ? rmdir(to) : unlink(to)).catch(() => undefined);
    throw codeOf(error) === "ENOTEMPTY" ? taken(to) : error;
  }
}

/** Whether `now` is the file `was`, with nothing written into it since. */
const isUntouched = (was: Stats, now: Stats): boolean =>
  sameInode(was, now) && was.size === now.size && was.mtimeMs === now.mtimeMs;

/** Gives the item at `place` the name `to` back, which `own` was exchanged for:
 *  it was saved after the look. What somebody gave that name meanwhile, or wrote
 *  into `own` there, is newer: it has the name in the end, and the older one is
 *  left at `place`. */
async function putBack(
  place: string,
  to: string,
  own: Stats,
  exchange: Exchange,
  give: (item: string) => Promise<boolean>,
): Promise<void> {
  const seen = [own];
  for (;;) {
    seen.push(await lstat(place));
    const failed = exchange(place, to);
    if (failed === "ENOENT") {
      // Ours was deleted there. (Or it is taken again: once more.)
      if (await give(place)) return;
      seen.pop();
      continue;
    }
    if (failed !== null) throw new YoreError(`${to} could not be put back: ${failed}`, "EIO");
    const back = await lstat(place);
    if (seen.some((one) => isUntouched(one, back))) return;
  }
}

const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
/** What the item at `path` is, as a file server says when the file is opened,
 *  and not as it was heard to be a moment ago. */
async function lookAnew(path: string): Promise<Stats> {
  const file = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(() => null);
  if (!file) return lstat(path);
  try {
    return await file.stat();
  } finally {
    await file.close();
  }
}

/** What the file at `path` holds; not through a link. */
async function contentOf(path: string): Promise<Blob> {
  const file = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    return new Blob([new Uint8Array(await file.readFile())]);
  } finally {
    await file.close();
  }
}

/** Has the file at `from`, one of our own names, take the place of the item at
 *  `to` that `isMeant` knows (null: of none). Another item that is there keeps
 *  its name, and this rejects with `EBUSY`.
 *
 *  A look and a rename are two steps, and somebody may save between them. So
 *  the two items take each other's name, and what was there is looked at when
 *  nobody can put another in its place. Where that cannot be, what is there is
 *  set aside first, under a name that the user finds if it comes to that.
 *
 *  What was there is read before it is deleted, and `isOld` asked of that. */
export async function replaceMeant(
  from: string,
  to: string,
  isMeant: (item: Stats | null) => boolean,
  { renameNew, exchange, volumeKind: kindOf = volumeKind }: MoveTools,
  isOld?: IsContent,
): Promise<void> {
  /** Whether `item` is what was there, and holds what it held: not known of one
   *  that cannot be read. */
  const isStillOld = async (item: string): Promise<boolean> => {
    if (!isMeant(await lstat(item))) return false;
    if (!isOld) return true;
    const content = await contentOf(item).catch(() => null);
    return content !== null && (await isOld(content)) && isMeant(await lstat(item));
  };
  /** Gives `item` the name `to` if nothing has it. */
  const give = (item: string) =>
    renameToNew(item, to, renameNew, kindOf).then(
      () => true,
      async (error: unknown) => {
        if (codeOf(error) === "EEXIST") return false;
        // (No name of ours is another spelling of it: what is there is another.)
        if (codeOf(error) === "ENOTSUP" && (await itemAt(to))) return false;
        throw error;
      },
    );
  const there = await itemAt(to);
  if (!isMeant(there)) throw anotherByNow(to);
  if (!there) {
    if (!(await give(from))) throw anotherByNow(to);
    return;
  }

  /** Deletes what was replaced. With the new file in its place that is no
   *  failure of the write. */
  const letGo = (item: string) =>
    unlink(item).catch((error: unknown) => {
      console.warn(`[real-files] ${item}, which was replaced at ${to}, stays:`, error);
    });
  const beside = () => join(dirname(to), asideOf(basename(to), LONGEST_NAME));
  const own = await lstat(from);
  // A program behind a folder (FUSE) may not know that it was asked for more
  // than a rename.
  if (exchange && (await kindOf(dirname(to))) === "disk") {
    // What has this name when Yore is stopped is whole, and may be somebody's:
    // Sync looks for it when it starts.
    const place = temporaryFor(to, EXCHANGED);
    await rename(from, place);
    let isOver = false;
    try {
      const refused = exchange(place, to);
      if (refused === "ENOENT") throw anotherByNow(to);
      if (refused === null) {
        if (await isStillOld(place)) {
          isOver = true;
          await letGo(place);
          return;
        }
        await putBack(place, to, own, exchange, give);
        throw anotherByNow(to);
      }
      if (!NOT_KNOWN.has(refused)) throw new YoreError(`${refused}: cannot replace ${to}`, refused);
    } finally {
      // Only what was looked at is deleted. Anything else that could not have
      // its name again gets one that the user sees.
      const left = isOver ? null : await itemAt(place);
      if (left) await rename(place, isUntouched(own, left) ? from : beside());
    }
  }

  const aside = beside();
  await renameToNew(to, aside, renameNew, kindOf).catch((error: unknown) => {
    throw codeOf(error) === "ENOENT" ? anotherByNow(to) : error;
  });
  const had = await lookAnew(aside);
  const came =
    isMeant(had) &&
    (await give(from).catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    ));
  if (came === true) {
    // (Read now, when the name is not missing any more.)
    if (!isOld || (await isStillOld(aside))) return letGo(aside);
    console.warn(`[real-files] what was saved at ${to} meanwhile is at ${aside}`);
    return;
  }
  // With another file at its name by now it keeps the other one: nobody knows
  // whether who made that one had seen this one.
  const isBack = await give(aside).catch(() => false);
  if (!isBack) console.warn(`[real-files] what was at ${to} is at ${aside}`);
  throw came || anotherByNow(to);
}

/** Waits until what an open file holds is on the disk. A volume that has no
 *  such thing is as safe as it gets; one that could not store it says so. */
export async function handleOnDisk(file: { sync(): Promise<void> }): Promise<void> {
  try {
    await file.sync();
  } catch (error) {
    if (!NOT_KNOWN.has(String(codeOf(error)))) throw error;
  }
}

/** `handleOnDisk` of what is at `path`: a file's bytes, a folder's names. */
async function onDisk(path: string): Promise<void> {
  const file = await open(path, "r");
  try {
    await handleOnDisk(file);
  } finally {
    await file.close();
  }
}

/** The names in a folder, on the disk; a folder that cannot be opened for
 *  that (one that may only be written to) is left to the system. */
export async function folderOnDisk(path: string): Promise<void> {
  await onDisk(path).catch(() => undefined);
}

/** Opens the file at `path` that was looked at before (`was`): never one a
 *  link leads to, or another, that has its name by now. */
export async function openAsSeen(
  path: string,
  was: Stats,
  access = constants.O_RDONLY,
): Promise<FileHandle> {
  // (Non-blocking: a pipe put there must not keep us waiting.)
  const file = await open(path, access | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    (error: unknown) => {
      throw codeOf(error) === "ELOOP" ? anotherByNow(path) : error;
    },
  );
  try {
    const now = await file.stat();
    if (!now.isFile() || !sameInode(now, was)) throw anotherByNow(path);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** A path that is the open file itself, whatever its name leads to by now. */
function pathOfOpen(file: FileHandle, info: Stats): string | null {
  if (process.platform === "linux") return `/proc/self/fd/${String(file.fd)}`;
  // (No other file has its inode while it is open.)
  if (process.platform === "darwin") return `/.vol/${String(info.dev)}/${String(info.ino)}`;
  return null;
}

/** From this size on a file whose copy is watched is copied a piece at a time:
 *  the system says nothing of its own copy, and cannot be told to stop. */
const LONG = 8 << 20;
/** How much of a file may wait for a slow disk while its copy is watched. */
const WAITING = 64 << 20;
/** How much the system copies at a time of such a file, which it cannot be
 *  stopped in. */
const RANGE = 8 << 20;

/** Copies an open file to the new file `at`: as the system does it, which may
 *  share the bytes on the disk, and byte by byte where that cannot be had.
 *  `sure`: the bytes written here are asked to be on the disk. */
export async function copyOpenFile(
  file: FileHandle,
  at: string,
  source: string | null,
  sure = false,
  /** Of a copy that is watched. `size`: the file's. `asked`: whether a disk may
   *  be asked for the bytes so far (a server might send the file each time). */
  watched: { steps: CopySteps; size: number; asked: boolean } | null = null,
): Promise<void> {
  if (source) {
    // (A long one only where that takes no time, the bytes being shared.)
    const isLong = watched !== null && watched.size >= LONG;
    const isCopied = await copyFile(source, at, isLong ? constants.COPYFILE_FICLONE_FORCE : 0).then(
      () => true,
      () => false,
    );
    if (isCopied) return watched?.steps.copied(watched.size);
    await rm(at, { force: true });
  }
  const copy = await open(at, "wx", 0o600);
  try {
    const part = new Uint8Array(1 << 20);
    let ranges = source && watched && watched.size >= LONG ? copyRangeHost() : null;
    for (let done = 0, stored = 0; ; ) {
      watched?.steps.goOn();
      let copied = 0;
      if (ranges) {
        copied = await ranges.copy(file.fd, copy.fd, done, RANGE);
        // (The end, or a volume that copies nothing this way: what is wrong with
        // it is heard when the bytes are written.)
        if (!copied) ranges = null;
      }
      if (!copied) {
        const { bytesRead } = await file.read(part, 0, part.length, done);
        if (!bytesRead) break;
        await writeAll(copy, part.subarray(0, bytesRead), done);
        copied = bytesRead;
      }
      done += copied;
      if (sure && watched?.asked && done - stored >= WAITING) {
        await handleOnDisk(copy);
        stored = done;
      }
      watched?.steps.copied(copied);
    }
    if (sure) await handleOnDisk(copy);
  } catch (error) {
    // Before it is closed: `yore-mounts` keeps for the user what is closed and
    // was not taken, and this one's original is still there.
    await rm(at, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await copy.close();
  }
}

/** The permissions a copy of `was` gets, being `now`'s owner's and group's.
 *  What lets a program run as its owner or group is not carried to another's
 *  file: that would lend it the rights of whoever made the copy. */
export function modeOfCopy(
  was: Pick<Stats, "mode" | "uid" | "gid">,
  now: Pick<Stats, "uid" | "gid">,
): number {
  return was.mode & (was.uid === now.uid && was.gid === now.gid ? 0o7777 : 0o1777);
}

/** `modeOfCopy` of an item that was moved: its group's rights are not for
 *  another group, which gets what everyone had. */
export function modeOfMoved(
  was: Pick<Stats, "mode" | "uid" | "gid">,
  now: Pick<Stats, "uid" | "gid">,
): number {
  const mode = modeOfCopy(was, now);
  return was.gid === now.gid ? mode : mode & (((mode & 0o007) << 3) | 0o7707);
}

async function writeOver(file: FileHandle, bytes: Uint8Array): Promise<void> {
  await writeAll(file, bytes, 0);
  // Cut last: until then the room the old bytes had is still the file's.
  await file.truncate(bytes.length);
  await handleOnDisk(file);
}

/** What a file held, in a folder of its own beside it. */
interface Kept {
  /** Where that folder is. */
  readonly at: string;
  /** Deletes it, and nothing that has its name by now. */
  letGo(): Promise<void>;
}

/** Keeps `old`, what the file at `path` holds, in a new folder beside it, under
 *  the file's own name. It has that name only once all of it is on the disk: what
 *  is found there after a power cut is whole. */
async function keepBeside(path: string, was: Stats, old: Uint8Array, owner: string): Promise<Kept> {
  const at = temporaryIn(dirname(path), owner);
  const name = basename(path);
  return withNewFolder(at, async (inside, folder) => {
    const part = join(inside, basename(at));
    try {
      const copy = await open(part, "wx", 0o600);
      try {
        await writeAll(copy, old, 0);
        // As the file was, for it may have to take its place. Not every volume
        // has such things.
        await copy.chmod(modeOfCopy(was, await copy.stat())).catch(() => undefined);
        await copy.utimes(was.atime, was.mtime).catch(() => undefined);
        await handleOnDisk(copy);
      } finally {
        await copy.close();
      }
      await rename(part, join(inside, name));
    } catch (error) {
      await rm(part, { force: true }).catch(() => undefined);
      throw error;
    }
    await folderOnDisk(inside);
    await folderOnDisk(dirname(path));
    const own = await folder.stat();
    return {
      at,
      letGo: () =>
        withFolder(at, own, (its) => unlink(join(its, name)))
          .then(() => rmdir(at))
          .catch(async (error: unknown) => {
            // The file itself is as it should be.
            console.warn(`[real-files] ${await placeOf(at)} was left behind:`, error);
          }),
    };
  });
}

/** Keeps what the file at `path` holds in a new folder beside it, as a write over
 *  it does, and answers that folder. `owner`: see `temporaryIn`. */
export async function keepCopyBeside(path: string, was: Stats, owner = ""): Promise<string> {
  const file = await openAsSeen(path, was);
  try {
    const { at } = await keepBeside(path, was, new Uint8Array(await file.readFile()), owner);
    return at;
  } finally {
    await file.close();
  }
}

/** All that an open file holds, wherever it was read to. */
async function readAnew(file: FileHandle): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; ; ) {
    const part = new Uint8Array(1 << 20);
    const { bytesRead } = await file.read(part, 0, part.length, at);
    if (!bytesRead) return new Blob(parts);
    parts.push(part.subarray(0, bytesRead));
    at += bytesRead;
  }
}

export interface RewriteOptions {
  /** See `temporaryIn`. */
  readonly owner?: string;
  /** Asked of the file right before the first byte is written: `EBUSY` when it
   *  is not the one that was meant, for somebody else wrote into it. */
  readonly isMeant?: ((now: Stats) => boolean) | undefined;
  /** Asked before that of what the file holds, which is read once more for it. */
  readonly isOld?: IsContent | undefined;
  /** Waited for before both. It gets what the file holds, for those that read it
   *  still, and a file with a copy of it, or null where there is none. */
  readonly keepOld?: FileBlobs["keepOld"] | undefined;
}

/** Gives the file at `path`, which `was` is of, new bytes and leaves it the
 *  same file (one with several names is one file under all of them). What it
 *  held is kept beside it until the new bytes are on the disk, and put back
 *  when they cannot be. `after` gets the file once that is done, still open. */
export async function rewriteInPlace<T>(
  path: string,
  was: Stats,
  bytes: Uint8Array,
  after: (file: FileHandle) => Promise<T>,
  { owner = "", isMeant = () => true, isOld, keepOld }: RewriteOptions = {},
): Promise<T> {
  const file = await openAsSeen(path, was, constants.O_RDWR);
  try {
    const old = new Uint8Array(await file.readFile());
    let kept: Kept | null = null;
    // (An empty file has nothing to lose.)
    if (old.length)
      try {
        kept = await keepBeside(path, was, old, owner);
      } catch (error) {
        // A file may be the user's to write in a folder that is not.
        if (!["EACCES", "EPERM", "EROFS"].includes(String(codeOf(error)))) throw error;
      }
    try {
      await keepOld?.(was, old, kept && join(kept.at, basename(path)));
      if (isOld && !(await isOld(await readAnew(file)))) throw anotherByNow(path);
      // Last, for reading takes its time.
      if (!isMeant(await file.stat())) throw anotherByNow(path);
    } catch (error) {
      await kept?.letGo();
      throw error;
    }
    try {
      await writeOver(file, bytes);
    } catch (error) {
      try {
        await writeOver(file, old);
      } catch {
        if (kept === null) throw error;
        throw new YoreError(
          `${path} could not be written (${messageOf(error)}); what it held is in ${kept.at}`,
          "EIO",
        );
      }
      await kept?.letGo();
      throw error;
    }
    await kept?.letGo();
    return await after(file);
  } finally {
    await file.close();
  }
}

/** Writes what `from` holds into the empty file at `path` (`was`), a piece at a
 *  time. It is empty again when that fails. */
export async function fillEmpty(path: string, was: Stats, from: FileHandle): Promise<void> {
  const file = await openAsSeen(path, was, constants.O_RDWR);
  try {
    if ((await file.stat()).size) throw new YoreError(`EBUSY: ${path} is not empty`, "EBUSY");
    try {
      const piece = new Uint8Array(1024 * 1024);
      for (let at = 0; ; ) {
        const { bytesRead } = await from.read(piece, 0, piece.length, at);
        if (!bytesRead) break;
        await writeAll(file, piece.subarray(0, bytesRead), at);
        at += bytesRead;
      }
      await handleOnDisk(file);
    } catch (error) {
      await file.truncate(0).catch(() => undefined);
      throw error;
    }
  } finally {
    await file.close();
  }
}

/** An item that was copied, with those in it that were. */
interface Copied {
  readonly name: string;
  readonly was: Stats;
  readonly made: Stats;
  readonly items: readonly Copied[];
}

type Copy = Pick<Copied, "was" | "made">;
/** The copies, by the way to each in the item. */
export type Copies = ReadonlyMap<string, Copy>;
function copiesIn({ was, made, items }: Copied, way = "", all = new Map<string, Copy>()): Copies {
  all.set(way, { was, made });
  for (const item of items) copiesIn(item, `${way}/${item.name}`, all);
  return all;
}

const unchanged = (was: Stats, now: Stats) =>
  sameInode(was, now) && was.size === now.size && was.mtimeMs === now.mtimeMs;

/** What a link in `folder` says once `root`, the folder it is in or the link
 *  itself, is copied, and it is in `copyFolder` then: one that leads somewhere
 *  in `root` leads there in the copy, and one that leads out of it still leads to
 *  the same item, in its own words where they say that there too. */
function copiedLink(text: string, folder: string, root: string, copyFolder: string): string {
  if (text.startsWith("/")) return text;
  const inside = (path: string) => path === root || path.startsWith(`${root}/`);
  const leads = resolve(folder, text);
  if (!inside(leads)) return resolve(copyFolder, text) === leads ? text : leads;
  // (A way out and back in goes by the original's name.)
  let step = folder;
  const stays = text.split("/").every((part) => inside((step = resolve(step, part))));
  return stays ? text : relative(folder, leads) || ".";
}

/** Copies the item at `from` to `to`, a folder with all that is in it, which is
 *  given the name `named` then.
 *  Yore's attributes go with each, before it gets its own permissions: a file
 *  that may not be written to takes none. `whole` carries owners and dates too,
 *  puts every byte on the disk, and refuses what changes meanwhile. A server's bytes are asked to
 *  be on its disk in any case: it may say only then that it did not take them.
 *  (On a disk here that takes ten times as long as the copy of a small file.)
 *  A folder at `to` itself is the user's alone until `openUp`: one that may not
 *  be written to could not be given its name. */
async function copyItem(
  from: string,
  to: string,
  named: string,
  whole: boolean,
  tools: MoveTools,
  steps: CopySteps,
): Promise<Copied> {
  const kind = await (tools.volumeKind ?? volumeKind)(dirname(to));
  const sure = whole || kind !== "disk";
  // Its real place: a relative link leads on from there.
  const [root, copyRoot] = [
    join(await realpath(dirname(from)), basename(from)),
    join(await realpath(dirname(named)), basename(named)),
  ];

  async function dress(was: Stats, path: string, at: string): Promise<void> {
    // Someone else's owner is the system's to give; the group may be the user's.
    if (whole)
      await chown(at, was.uid, was.gid).catch(async () => {
        await chown(at, (await stat(at)).uid, was.gid).catch(() => undefined);
      });
    if (tools.attributes)
      await copyYoreAttributes(tools.attributes, path, at).catch((error: unknown) => {
        // (A copy is one without them, too. What is moved would lose them.)
        if (whole && codeOf(error) !== "ENOTSUP") throw error;
      });
  }

  async function copy(path: string, real: string, at: string): Promise<Copied> {
    steps.at(basename(real));
    const was = await lstat(path);
    const items: Copied[] = [];
    if (was.isSymbolicLink()) {
      const copyFolder = dirname(copyRoot + real.slice(root.length));
      await makeLink(at, copiedLink(await readlink(path), dirname(real), root, copyFolder));
    } else if (was.isDirectory()) {
      await mkdir(at, 0o700);
      // (Both stay the same two folders, whatever their names lead to later.)
      await withFolder(path, was, (inside) =>
        withFolder(at, null, async (into, made) => {
          for (const name of await readdir(inside))
            items.push(await copy(join(inside, name), join(real, name), join(into, name)));
          if (whole) await handleOnDisk(made).catch(() => undefined);
          await dress(was, inside, into);
          if (at !== to) await openUp(made, was, whole);
        }),
      );
    } else if (was.isFile()) {
      const file = await openAsSeen(path, was);
      try {
        // A program says it only to whoever wrote the bytes.
        const source = kind === "program" ? null : pathOfOpen(file, was);
        const watched = steps.isWatched
          ? { steps, size: was.size, asked: kind !== "program" }
          : null;
        await copyOpenFile(file, at, source, sure, watched);
      } finally {
        await file.close();
      }
      // (Writable meanwhile: attributes are refused on a file that is not.)
      await chmod(at, 0o600).catch(() => undefined);
      await dress(was, path, at);
      const copy = await open(at, "r");
      try {
        // Another computer's folder may say only when a file is closed that it
        // did not take it, and the runtime does not pass that on.
        const least = Math.min(was.size, (await lstat(path)).size);
        // The original of a move is removed then: one that could be read only in
        // part would be lost, so what it says of itself counts.
        const isShort = (await copy.stat()).size < least;
        if (isShort && (whole || !(await hasAll(copy, path, was))))
          throw new YoreError(`EIO: not all of ${path} arrived at ${to}`, "EIO");
        if (sure) await handleOnDisk(copy);
        await openUp(copy, was, whole);
      } finally {
        await copy.close();
      }
      if (whole && !unchanged(was, await lstat(path)))
        throw new YoreError(`EBUSY: ${path} changed while it was copied`, "EBUSY");
    } else throw new YoreError(`${path} is a device or a pipe, not a file`, "ENOTSUP");
    // (Once it is closed, which may be what sets its time. Its name in a folder
    // of ours is nobody else's.)
    return { name: basename(real), was, items, made: await lstat(at) };
  }

  return copy(from, root, to);
}

/** Removes the original at `path` of what was copied, and only that: anything
 *  new in a folder stays, and so does the folder. `gone` hears of each item. */
async function removeCopied(path: string, { was, items }: Copied, gone: () => void): Promise<void> {
  if (was.isDirectory()) {
    await withFolder(path, was, async (inside) => {
      for (const item of items) await removeCopied(join(inside, item.name), item, gone);
    });
    await rmdir(path);
  } else {
    if (!unchanged(was, await lstat(path)))
      throw new YoreError(`EBUSY: ${path} changed while it was moved`, "EBUSY");
    await unlink(path);
  }
  gone();
}

/** Whether `copy` has as many bytes as the file at `path`, by reading both: a
 *  file of the system says 4096 and has three, and some servers say no length. */
async function hasAll(copy: FileHandle, path: string, was: Stats): Promise<boolean> {
  const original = await openAsSeen(path, was);
  try {
    return (await bytesIn(copy)) >= (await bytesIn(original));
  } finally {
    await original.close();
  }
}

async function bytesIn(file: FileHandle): Promise<number> {
  const part = new Uint8Array(1 << 20);
  for (let length = 0; ; ) {
    const { bytesRead } = await file.read(part, 0, part.length, length);
    if (!bytesRead) return length;
    length += bytesRead;
  }
}

/** Gives a copy the permissions of the original, and its dates when it was
 *  `moved`. It goes by the open copy: its name may be another item's once
 *  others can reach it. */
async function openUp(copy: FileHandle, was: Stats, moved: boolean): Promise<void> {
  // (After its owner, which clears what is set here.)
  const mode = (moved ? modeOfMoved : modeOfCopy)(was, await copy.stat());
  await copy.chmod(mode).catch(() => undefined);
  if (moved) await copy.utimes(was.atime, was.mtime).catch(() => undefined);
}

/** Refuses to put a folder into itself, which has no end. */
async function requireOutside(from: string, to: string): Promise<void> {
  const item = await lstat(from);
  if (!item.isDirectory()) return;
  const [real, folder] = [await realpath(from), await realpath(dirname(to))];
  if (folder === real || folder.startsWith(`${real}/`))
    throw new YoreError(`EINVAL: ${from} cannot be put inside itself`, "EINVAL");
}

/** Runs `make` on a place in a folder of our own beside `to`, which nobody
 *  else may read and which is gone afterwards. The folder is held open: the place
 *  is in it, whatever has its name meanwhile. The `steps` hear of it. */
async function staged<T>(
  to: string,
  make: (place: string) => Promise<T>,
  steps: CopySteps,
): Promise<T> {
  const folder = temporaryIn(dirname(to));
  let isLeft = false as boolean;
  let isDone = false as boolean;
  const leftBehind = (error: unknown) => {
    console.warn(`[real-files] ${folder} was left behind:`, error);
    isLeft = true;
  };
  let isUsed = false as boolean;
  try {
    return await withNewFolder(folder, async (inside) => {
      isUsed = true;
      steps.made("part");
      steps.part(basename(folder), "there");
      // (By its own name: a server that does not take it says which file it was.)
      const place = join(inside, basename(to));
      try {
        const result = await make(place);
        isDone = true;
        return result;
      } finally {
        // (Never through a link: `rm` takes a link by itself.)
        await rm(place, { recursive: true, force: true }).catch(leftBehind);
      }
    });
  } finally {
    // (Only while it is empty, and closed: a server may not let go of an open one.)
    if (isUsed)
      await rmdir(folder).catch((error: unknown) => {
        if (codeOf(error) !== "ENOENT") leftBehind(error);
      });
    if (!isLeft && !isDone) steps.made("nothing");
    if (isUsed) steps.part(basename(folder), isLeft ? "stays" : "gone");
  }
}

/** Copies the item at `from`, a folder with all that is in it, to a new item
 *  at `to`: all of it, or nothing. */
export async function copyRealItem(
  from: string,
  to: string,
  tools: MoveTools,
  watch?: CopyWatch,
): Promise<Copies> {
  const steps = copySteps(watch);
  if (await itemAt(to)) throw taken(to);
  await requireOutside(from, to);
  const make = async (place: string) => {
    const copied = await copyItem(from, place, to, false, tools, steps);
    steps.goOn();
    steps.made("all");
    const { was } = copied;
    const name = () => renameToNew(place, to, tools.renameNew);
    if (!was.isDirectory()) await name();
    else
      await withFolder(place, null, async (_inside, folder) => {
        await name();
        await openUp(folder, was, false);
      });
    return copiesIn(copied);
  };
  return staged(to, make, steps);
}

/** Moves the item at `from` to another volume: a whole copy is given the name
 *  `to` before anything is removed. */
async function moveAcross(
  from: string,
  to: string,
  overwrite: boolean,
  tools: MoveTools,
  isMeant: (was: Stats) => boolean,
  steps: CopySteps,
): Promise<Copies> {
  if (!overwrite && (await itemAt(to))) throw taken(to);
  await requireOutside(from, to);
  const make = async (place: string) => {
    const copied = await copyItem(from, place, to, true, tools, steps);
    const { was, made: copy } = copied;
    if (!isMeant(was)) throw anotherByNow(from);
    // From here on it is not stopped: the original goes, one file at a time.
    steps.goOn();
    steps.made("all");
    const give = async () => {
      if (overwrite) await rename(place, to);
      else await renameToNew(place, to, tools.renameNew);
      await folderOnDisk(dirname(to));
      let removed = 0;
      try {
        await removeCopied(from, copied, () => {
          removed += 1;
        });
      } catch (error) {
        // With the original still whole, it is as if nothing had happened.
        // (What is there by now may be another's, and is not ours to undo.)
        const there = await itemAt(to);
        const undone = removed === 0 && !overwrite && there !== null && sameInode(there, copy);
        if (undone) await rename(to, place);
        return { error, undone };
      }
      return null;
    };
    const gave = was.isDirectory()
      ? await withFolder(place, null, async (_inside, folder) => {
          try {
            return await give();
          } finally {
            await openUp(folder, was, true);
          }
        })
      : await give();
    return { failure: gave, copies: copiesIn(copied) };
  };
  const { failure, copies } = await staged(to, make, steps);
  if (!failure) return copies;
  const { error, undone } = failure;
  if (undone) throw error;
  throw new YoreError(
    `${from} is now at ${to}, but not all of the original could be removed: ${messageOf(error)}`,
    "EBUSY",
  );
}

/** Moves the item at `from` to `to` (see RealFileOperations.move). */
export async function moveRealItem(
  from: string,
  to: string,
  options: Omit<RealMoveOptions, "isMeant">,
  tools: MoveTools,
  isMeant: (was: Stats) => boolean = () => true,
): Promise<Copies> {
  const none: Copies = new Map();
  const steps = copySteps(options);
  steps.goOn();
  if (from === to) {
    await lstat(from);
    return none;
  }
  // (A new name is given in one step, and is never half given.)
  steps.made("all");
  try {
    if (options.overwrite) {
      // (Before it is asked for: a server might replace the item with itself.)
      const there = await whatIsAt(from, to, tools.volumeKind);
      if (there === "perhaps") throw onlyRespelled();
      if (there === "unknown") throw cannotList();
      try {
        await rename(from, to);
      } catch (error) {
        // Told to replace a file, no system says that there is one: it is what
        // our own mounts say of two spellings.
        if (codeOf(error) !== "EEXIST" || (await itemAt(from))?.isDirectory()) throw error;
        throw onlyRespelled();
      }
    } else await renameToNew(from, to, tools.renameNew, tools.volumeKind);
  } catch (error) {
    if (codeOf(error) !== "EXDEV" || !options.acrossVolumes) throw error;
    steps.made("nothing");
    // (Whoever stopped it meanwhile was not let go of.)
    steps.goOn();
    return moveAcross(from, to, options.overwrite === true, tools, isMeant, steps);
  }
  return none;
}
