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
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  utimes,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { YoreError } from "../../std/errors.ts";
import {
  REAL_WRITE_TEMP_PREFIX,
  type RealFileAttributes,
  type RealMoveOptions,
} from "../real-files.ts";
import { copyYoreAttributes } from "./real-file-attribute-copy.ts";

/** Renames `from` to `to` in one step, only where `to` is no item yet. Answers
 *  the errno name of a failure (`EEXIST`), null once it is done. */
export type RenameNew = (from: string, to: string) => string | null;

export interface MoveTools {
  /** The host's one-step rename that replaces nothing, where it has one. */
  readonly renameNew?: RenameNew | null | undefined;
  readonly attributes?: RealFileAttributes | null | undefined;
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const taken = (path: string) => new YoreError(`EEXIST: ${path} already exists`, "EEXIST");

let sequence = 0;
/** A name of our own for what is not whole yet. It carries nothing of the
 *  real one, which may already be as long as a name can be. */
export function temporaryIn(folder: string): string {
  sequence += 1;
  const mark = Math.random().toString(36).slice(2, 8);
  return join(
    folder,
    `${REAL_WRITE_TEMP_PREFIX}${String(process.pid)}-${String(sequence)}-${mark}`,
  );
}

async function itemAt(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null;
    throw error;
  }
}

const sameInode = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

/** Whether `to` is `from` itself, found under another spelling of its name (a
 *  volume that does not tell capitals apart). Two hard links are two items. */
async function isRespelling(from: string, to: string): Promise<boolean> {
  const [a, b] = [await itemAt(from), await itemAt(to)];
  return (
    a !== null &&
    b !== null &&
    sameInode(a, b) &&
    !(await readdir(dirname(to))).includes(basename(to))
  );
}

/** What a volume says that has no such rename. */
const NOT_KNOWN = new Set(["EINVAL", "ENOSYS", "ENOTSUP"]);

/** Renames `from` to `to`, and rejects with `EEXIST` where that would replace
 *  another item. */
export async function renameToNew(
  from: string,
  to: string,
  renameNew: RenameNew | null | undefined,
): Promise<void> {
  const refused = renameNew ? renameNew(from, to) : "ENOSYS";
  if (refused === null) return;
  if (refused !== "EEXIST" && refused !== "ENOTEMPTY" && !NOT_KNOWN.has(refused))
    throw new YoreError(`${refused}: cannot move ${from} to ${to}`, refused);
  if (await isRespelling(from, to)) {
    await rename(from, to);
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

async function writeOver(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, "r+");
  try {
    let at = 0;
    while (at < bytes.length)
      at += (await file.write(bytes, at, bytes.length - at, at)).bytesWritten;
    // Cut last: until then the room the old bytes had is still the file's.
    await file.truncate(bytes.length);
    await handleOnDisk(file);
  } finally {
    await file.close();
  }
}

/** Gives the file at `path` new bytes and leaves it the same file (one with
 *  several names is one file under all of them). What it held is kept beside
 *  it until the new bytes are on the disk, and put back when they cannot be. */
export async function rewriteInPlace(path: string, bytes: Uint8Array): Promise<void> {
  const old = new Uint8Array(await readFile(path));
  const kept = temporaryIn(dirname(path));
  let beside = true;
  try {
    await copyFile(path, kept);
    await onDisk(kept);
    await folderOnDisk(dirname(path));
  } catch (error) {
    await rm(kept, { force: true }).catch(() => undefined);
    // A file may be the user's to write in a folder that is not.
    if (!["EACCES", "EPERM", "EROFS"].includes(String(codeOf(error)))) throw error;
    beside = false;
  }
  try {
    await writeOver(path, bytes);
  } catch (error) {
    try {
      await writeOver(path, old);
    } catch {
      if (!beside) throw error;
      throw new YoreError(
        `${path} could not be written (${messageOf(error)}); what it held is in ${kept}`,
        "EIO",
      );
    }
    await rm(kept, { force: true });
    throw error;
  }
  await rm(kept, { force: true });
}

/** What was copied, in the order it was: a folder before what is in it. */
interface Copied {
  readonly path: string;
  readonly was: Stats;
}

const unchanged = (was: Stats, now: Stats) =>
  sameInode(was, now) && was.size === now.size && was.mtimeMs === now.mtimeMs;

/** What a link in `folder` says once the folder `root`, which it is in, is
 *  copied: one that leads somewhere in it leads there in the copy, and one
 *  that leads out of it still leads to the same item. */
function copiedLink(text: string, folder: string, root: string): string {
  if (text.startsWith("/")) return text;
  const inside = (path: string) => path === root || path.startsWith(`${root}/`);
  const leads = resolve(folder, text);
  if (!inside(leads)) return leads;
  // (A way out and back in goes by the original's name.)
  let step = folder;
  const stays = text.split("/").every((part) => inside((step = resolve(step, part))));
  return stays ? text : relative(folder, leads) || ".";
}

/** Copies the item at `from` to `to`, a folder with all that is in it.
 *  `whole` carries owners, dates and Yore's attributes too, puts every byte on
 *  the disk, and refuses what changes meanwhile. A folder at `to` itself is
 *  the user's alone until `openUp`: one that may not be written to could not
 *  be given its name. */
async function copyItem(
  from: string,
  to: string,
  options: { readonly whole: boolean; readonly attributes: RealFileAttributes | null },
): Promise<Copied[]> {
  const copied: Copied[] = [];
  // Its real place: a relative link leads on from there.
  const root = join(await realpath(dirname(from)), basename(from));

  async function dress(was: Stats, path: string, at: string): Promise<void> {
    // (chown first: it may clear set-id bits the chmod restores.)
    await chown(at, was.uid, was.gid).catch(() => undefined);
    if (options.attributes)
      await copyYoreAttributes(options.attributes, path, at).catch((error: unknown) => {
        if (codeOf(error) !== "ENOTSUP") throw error;
      });
  }

  async function copy(path: string, real: string, at: string): Promise<void> {
    const was = await lstat(path);
    copied.push({ path, was });
    if (was.isSymbolicLink()) {
      await symlink(copiedLink(await readlink(path), dirname(real), root), at);
    } else if (was.isDirectory()) {
      await mkdir(at, 0o700);
      for (const name of await readdir(path))
        await copy(join(path, name), join(real, name), join(at, name));
      if (options.whole) {
        await folderOnDisk(at);
        await dress(was, path, at);
      }
      if (at !== to) await openUp(at, was, options.whole);
    } else if (was.isFile()) {
      await copyFile(path, at);
      if (options.whole) {
        // (Writable meanwhile: attributes are refused on a file that is not.)
        await chmod(at, 0o600).catch(() => undefined);
        await dress(was, path, at);
        await onDisk(at);
        await openUp(at, was, true);
        if (!unchanged(was, await lstat(path)))
          throw new YoreError(`EBUSY: ${path} changed while it was copied`, "EBUSY");
      }
    } else throw new YoreError(`${path} is a device or a pipe, not a file`, "ENOTSUP");
  }

  await copy(from, root, to);
  return copied;
}

/** Gives a copy the permissions (and the dates) of the original. */
async function openUp(at: string, was: Stats, dates: boolean): Promise<void> {
  await chmod(at, was.mode & 0o7777).catch(() => undefined);
  if (dates) await utimes(at, was.atime, was.mtime).catch(() => undefined);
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
 *  else may read and which is gone afterwards. */
async function staged<T>(to: string, make: (place: string) => Promise<T>): Promise<T> {
  const folder = temporaryIn(dirname(to));
  await mkdir(folder, 0o700);
  try {
    return await make(join(folder, "item"));
  } finally {
    // (Never through a link: `rm` takes a link by itself.)
    await rm(folder, { recursive: true, force: true }).catch((error: unknown) => {
      console.warn(`[real-files] ${folder} was left behind:`, error);
    });
  }
}

/** Copies the item at `from`, a folder with all that is in it, to a new item
 *  at `to`: all of it, or nothing. */
export async function copyRealItem(from: string, to: string, tools: MoveTools): Promise<void> {
  if (await itemAt(to)) throw taken(to);
  await requireOutside(from, to);
  await staged(to, async (place) => {
    const [top] = await copyItem(from, place, { whole: false, attributes: null });
    await renameToNew(place, to, tools.renameNew);
    if (top?.was.isDirectory()) await openUp(to, top.was, false);
  });
}

/** Moves the item at `from` to another volume: a whole copy is given the name
 *  `to` before anything is removed. */
async function moveAcross(
  from: string,
  to: string,
  overwrite: boolean,
  tools: MoveTools,
): Promise<void> {
  if (!overwrite && (await itemAt(to))) throw taken(to);
  await requireOutside(from, to);
  const failure = await staged(to, async (place) => {
    const copied = await copyItem(from, place, {
      whole: true,
      attributes: tools.attributes ?? null,
    });
    if (overwrite) await rename(place, to);
    else await renameToNew(place, to, tools.renameNew);
    await folderOnDisk(dirname(to));
    let removed = 0;
    try {
      // What is in a folder goes before the folder, and only what was
      // copied: anything new in it stays, and so does it.
      for (let i = copied.length - 1; i >= 0; i--) {
        const { path, was } = copied[i]!;
        if (was.isDirectory()) await rmdir(path);
        else {
          if (!unchanged(was, await lstat(path)))
            throw new YoreError(`EBUSY: ${path} changed while it was moved`, "EBUSY");
          await unlink(path);
        }
        removed += 1;
      }
    } catch (error) {
      // With the original still whole, it is as if nothing had happened.
      const undone = removed === 0 && !overwrite;
      if (undone) await rename(to, place);
      return { error, undone };
    } finally {
      const top = copied[0]?.was;
      if (top?.isDirectory()) await openUp(to, top, true);
    }
    return null;
  });
  if (!failure) return;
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
  options: RealMoveOptions,
  tools: MoveTools,
): Promise<void> {
  if (from === to) {
    await lstat(from);
    return;
  }
  try {
    if (options.overwrite) await rename(from, to);
    else await renameToNew(from, to, tools.renameNew);
  } catch (error) {
    if (codeOf(error) !== "EXDEV" || !options.acrossVolumes) throw error;
    await moveAcross(from, to, options.overwrite === true, tools);
  }
}
