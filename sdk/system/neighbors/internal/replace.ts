// How a file is written on a computer that has no whole-file write (a Windows
// share, a classic Mac): beside its place, under a name of our own, until it is
// there whole. What has its name is not touched before that, whether it was
// there or came meanwhile, so whatever fails on the way leaves it as it was.
// Only in a folder where a file may be made and not renamed is a new one written
// at its place.

import { YoreError } from "../../../std/errors.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import type { PieceWriter } from "../../files/internal/piece-writer.ts";

/** A file open for writing there. */
export interface OpenedFile {
  /** Resolves when all of `bytes` is kept. */
  write(at: number, bytes: Uint8Array): Promise<void>;
  /** Cuts the file; absent where that cannot be done. */
  setLength?(size: number): Promise<void>;
  /** The errors of a close are heard: a server may say only then that it had
   *  no room. */
  close(): Promise<void>;
}

/** What is done there with files, by path. */
export interface FilesThere {
  /** How long the file is, or null when there is none. A folder is an error. */
  size(path: string): Promise<number | null>;
  /** Whether nothing at all is in a file whose `size` is 0; absent where that
   *  says it. A Mac's may have all of it in its resource fork. */
  isEmpty?(path: string): Promise<boolean>;
  /** Opens a file that is there, or makes one that must not be. */
  open(path: string, how: "there" | "new"): Promise<OpenedFile>;
  remove(path: string): Promise<void>;
  /** What a file gets when its bytes are there, before it takes its place: its
   *  type, say. Not asked for a file that is added to. */
  dress?(path: string): Promise<void>;
  /** Never takes another file's place. EACCES says that it is not allowed. */
  rename(from: string, to: string): Promise<void>;
  /** Puts `made`, which is whole, at the place of the file at `path`, in one
   *  step. Absent where that cannot be done: then the old file steps aside. */
  replace?(made: string, path: string): Promise<void>;
}

/** What `writeThere` calls the files it needs beside the one it writes. */
export interface NamesBeside {
  /** What all of them begin with: the folder they are in. */
  readonly folder: string;
  /** An empty file that shows whether files may be renamed there. */
  readonly tried: string;
  /** The new file until it is whole. */
  readonly made: string;
  /** The old file while the new one takes its place; the `count`th try, as
   *  there may be one of that name. */
  readonly old: (count: number) => string;
  /** The new file when another one has its place by then. */
  readonly fresh: (count: number) => string;
}

/** A name for a file that is not whole yet: short and plain, so that every
 *  computer can have it. */
export const passingName = (): string => `~yore-${crypto.randomUUID().slice(0, 8)}.tmp`;

/** A name for one of two files of a name, which says to whoever finds it which
 *  it is. `most` is how many letters a name may have there. */
export function besideName(name: string, which: "old" | "new", count = 1, most = 255): string {
  const ending = /[^.](\.[A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? "";
  const end = ` (${which} copy${count > 1 ? ` ${String(count)}` : ""})${ending}`;
  const stem = name.slice(0, name.length - ending.length);
  return stem.slice(0, most - end.length) + end;
}

/** Names in the folder of `path`; `mark` parts folders. */
export function namesBeside(path: string, mark = "\0", most?: number): NamesBeside {
  const at = path.lastIndexOf(mark) + 1;
  const folder = path.slice(0, at);
  const name = path.slice(at);
  return {
    folder,
    tried: folder + passingName(),
    made: folder + passingName(),
    old: (count) => folder + besideName(name, "old", count, most),
    fresh: (count) => folder + besideName(name, "new", count, most),
  };
}

// ── What is under way ────────────────────────────────────────────────

/** A file that is being written, kept on this computer until that is done or
 *  given up, so that a later visit can put right what a crash or a lost
 *  connection left behind (`restoreThere`). */
interface Note {
  /** The disk there, and the folder on it where paths are told from one. */
  readonly volume: string;
  readonly folder: string;
  readonly path: string;
  readonly made: string;
  /** How long the new file is, once it is known to be there whole. */
  whole: number | null;
  /** Where the old file is, once it may no longer be at its place, and its
   *  size. */
  aside: string | null;
  size: number;
}
/** Older notes than these are given up: their disk may never come again. */
const MOST_NOTES = 50;
const NOTES = "yore.neighbors.replacing";
/** Files that are being written now, by their passing names: they are nobody
 *  else's to clear away. */
const underWay = new Set<string>();

function readNotes(): Note[] {
  try {
    const notes: unknown = JSON.parse(readLocalStorage(NOTES) ?? "[]");
    return Array.isArray(notes) ? notes.filter(isNote) : [];
  } catch {
    return [];
  }
}
function isNote(note: unknown): note is Note {
  if (typeof note !== "object" || note === null) return false;
  const { volume, folder, path, made, whole, aside, size } = note as Record<string, unknown>;
  return (
    [volume, folder, path, made].every((word) => typeof word === "string") &&
    (whole === null || typeof whole === "number") &&
    (aside === null || typeof aside === "string") &&
    typeof size === "number"
  );
}
/** Keeps `note` as it is now, or no longer. */
function keepNote(note: Note, keep: boolean): void {
  const others = readNotes().filter(
    ({ volume, folder, made }) =>
      volume !== note.volume || folder !== note.folder || made !== note.made,
  );
  if (!keep && others.length === 0) removeLocalStorage(NOTES);
  else
    writeLocalStorage(NOTES, JSON.stringify(keep ? [...others, note].slice(-MOST_NOTES) : others));
}

/** What a visit made of a file that was half saved. */
export interface PutRight {
  readonly path: string;
  /** What `path` is now: as it was before, as it was saved, or neither, and
   *  what was saved is at `other`. */
  readonly is: "before" | "saved" | "neither";
  /** Where the other one of the two is, if it is there. */
  readonly other: string | null;
}

/** Puts right what was left half done on a disk that is visited again, and
 *  tells what became of each file. Only the unfinished part of a new file is
 *  ever removed: one that is whole gets the name if it is free, or else a name
 *  that says what it is, and so an old one that had stepped aside. */
export async function restoreThere(
  volume: string,
  filesIn: (folder: string) => Promise<Pick<FilesThere, "size" | "remove" | "rename">>,
  namesFor: (path: string) => NamesBeside,
): Promise<PutRight[]> {
  for (const key of mayRename.keys()) if (key.startsWith(`${volume}\0`)) mayRename.delete(key);
  const done: PutRight[] = [];
  for (const note of readNotes()) {
    if (note.volume !== volume || underWay.has(note.made)) continue;
    try {
      const { found, right } = await putRight(note, await filesIn(note.folder), namesFor);
      if (right) done.push(right);
      // Nothing of it is there: this may be another disk of that name.
      if (found) keepNote(note, false);
    } catch {
      // It may work at the next visit.
    }
  }
  return done;
}

async function putRight(
  { path, made, whole, aside, size }: Note,
  files: Pick<FilesThere, "size" | "remove" | "rename">,
  namesFor: (path: string) => NamesBeside,
): Promise<{ found: boolean; right: PutRight | null }> {
  const now = await sizeOrTaken(files, path);
  const there = now !== null;
  const long = await files.size(made);
  const isWhole = long !== null && long === whole;
  // Another file may have that name by now; the size tells most of them.
  const old = aside !== null && (await files.size(aside)) === size ? aside : null;
  // One of another size than it had is no longer known to be whole: it is only
  // taken when it is the last one of the two.
  if (!there && long !== null && whole !== null && (isWhole || old === null)) {
    await files.rename(made, path);
    return { found: true, right: { path, is: "saved", other: old } };
  }
  if (there && isWhole) {
    const other = await freeName(files, namesFor(path).fresh);
    await files.rename(made, other);
    return { found: true, right: { path, is: "neither", other } };
  }
  const isBack = !there && old !== null;
  if (isBack) await files.rename(old, path);
  if (long !== null) await files.remove(made);
  // Any disk may have a file of that name. Once the new one was whole, only that
  // one there, or either of the two, says that it is this disk.
  const isPlaced = there && (whole === null || now === whole);
  return {
    found: isPlaced || old !== null || long !== null,
    right: isBack ? { path, is: "before", other: null } : null,
  };
}

/** What the user is told of a file that was put right. `spell` makes a path
 *  there readable. */
export function putRightNotice(
  { path, is, other }: PutRight,
  spell: (path: string) => string = (it) => it,
): string {
  const name = `“${spell(path)}”`;
  if (is === "before")
    return `${name} is as it was before it was last saved here: that was cut short.`;
  if (is === "saved")
    return (
      `${name} is there now as it was last saved here, which had been cut short.` +
      (other === null ? "" : ` What it was before is “${spell(other)}”.`)
    );
  return `Saving ${name} was cut short here. What was saved is “${spell(other ?? "")}” now.`;
}

// ── Writing ──────────────────────────────────────────────────────────

/** `FilesThere.replace` where a rename never takes another file's place: the
 *  old file steps aside, and goes back when the new one does not get there. */
async function swapFiles(files: FilesThere, names: NamesBeside, note: Note): Promise<void> {
  const { path, made } = note;
  const size = await files.size(path);
  if (size === null) {
    await files.rename(made, path); // somebody removed the old one
    return;
  }
  const aside = await freeName(files, names.old);
  note.aside = aside;
  note.size = size; // it may have grown since
  keepNote(note, true);
  try {
    await files.rename(path, aside);
    await files.rename(made, path);
  } catch (error) {
    try {
      // An answer may have been lost, so what is there decides.
      if ((await files.size(path)) === null) {
        if ((await files.size(aside)) === null) throw error;
        await files.rename(aside, path);
      }
    } catch {
      throw new YoreError(
        `The file at ${path} could not be replaced, and may be at ${aside} now`,
        "EIO",
      );
    }
    note.aside = null;
    throw error;
  }
  note.aside = null;
  // The new one is there: an old one that cannot be removed is only left over.
  await files.remove(aside).catch(() => {});
}

/** How long the file at `path` is; 0 for a folder, which has the name too. */
const sizeOrTaken = (files: Pick<FilesThere, "size">, path: string): Promise<number | null> =>
  files.size(path).catch((error: unknown) => {
    if (error instanceof YoreError && error.code === "EISDIR") return 0;
    throw error;
  });

async function freeName(
  files: Pick<FilesThere, "size">,
  name: (count: number) => string,
): Promise<string> {
  for (let count = 1; count < 100; count++)
    if ((await sizeOrTaken(files, name(count))) === null) return name(count);
  throw new YoreError(`There are too many copies at ${name(1)}`, "EEXIST");
}

/** Removes the file at `path`; false when it may still be there. One that is not
 *  there cannot be removed, and is gone all the same. */
const isRemoved = (files: FilesThere, path: string): Promise<boolean> =>
  files.remove(path).then(
    () => true,
    () =>
      files.size(path).then(
        (size) => size === null,
        () => false,
      ),
  );

/** Whether files may be renamed in a folder, until its disk is visited again. */
const mayRename = new Map<string, boolean>();
const folderKey = ({ volume, folder }: Note, names: NamesBeside) =>
  [volume, folder, names.folder].join("\0");

/** Finds out whether files may be renamed in the folder of `path`, with an empty
 *  file that is `names.made` then. That has to be known before anything is
 *  written: a refusal at the end is one that Linux does not pass on. Says how
 *  `names.made` is to be opened; null when they may not. */
async function tryRename(
  files: FilesThere,
  note: Note,
  names: NamesBeside,
): Promise<"there" | "new" | null> {
  const key = folderKey(note, names);
  const known = mayRename.get(key);
  if (known !== undefined) return known ? "new" : null;
  const { tried } = names;
  const trial: Note = { ...note, made: tried };
  underWay.add(tried);
  keepNote(trial, true);
  let isLeft = true;
  try {
    await (await files.open(tried, "new")).close();
    try {
      await files.rename(tried, names.made);
      isLeft = false;
      mayRename.set(key, true);
      return "there";
    } catch (error) {
      if (!(error instanceof YoreError && error.code === "EACCES")) throw error;
      mayRename.set(key, false);
      return null;
    }
  } finally {
    if (isLeft) isLeft = !(await isRemoved(files, tried));
    underWay.delete(tried);
    keepNote(trial, isLeft);
  }
}

/** Writes the file at `path`, or adds to it. `place` is where `path` is, for a
 *  later `restoreThere`. */
export async function writeThere(
  files: FilesThere,
  path: string,
  append: boolean,
  names: NamesBeside,
  place: { readonly volume: string; readonly folder: string },
): Promise<PieceWriter> {
  const there = await files.size(path);
  // One that is added to stays itself. Any other is made beside its place, a new
  // one too: somebody else may save one of that name in the meantime.
  let adds = append && there !== null;
  const { made } = names;
  const note: Note = { ...place, path, made, whole: null, aside: null, size: there ?? 0 };
  if (!adds) {
    underWay.add(made);
    keepNote(note, true);
  }
  const settle = (keep: boolean) => {
    underWay.delete(made);
    keepNote(note, keep);
  };
  /** Takes what was made away again; when that fails, the next visit does. While
   *  the old file may be away from its place, it stays: it may be the only one. */
  const clear = async () => {
    settle(note.aside !== null || !(await isRemoved(files, made)));
  };
  /** The file is written at its place. */
  let inPlace = adds;
  let file: OpenedFile;
  try {
    const how = adds ? "there" : await tryRename(files, note, names);
    if (how === null) {
      inPlace = true;
      settle(false);
      // Nor is there anything to lose in an empty one: Linux makes a file first
      // and writes it then.
      adds = there === 0 && ((await files.isEmpty?.(path)) ?? true);
      if (there !== null && !adds)
        throw new YoreError(`The file at ${path} may not be replaced in that folder`, "EACCES");
    }
    // One of that name that came meanwhile is not touched: `new` makes one.
    file = await files.open(inPlace ? path : made, how ?? (adds ? "there" : "new"));
  } catch (error) {
    // Nobody else has this name: it may be there though the answer got lost.
    if (!inPlace) await clear();
    throw error;
  }
  const at = inPlace ? path : made;
  const from = adds ? (there ?? 0) : 0;
  /** How long the file may be there, with a piece that failed halfway. */
  let most = from;
  let size = from;
  let open = true;
  let done = false;
  const close = async () => {
    if (!open) return;
    open = false;
    await file.close();
  };
  return {
    get size() {
      return size;
    },
    async write(bytes) {
      most = Math.max(most, size + bytes.length);
      await file.write(size, bytes);
      size += bytes.length;
    },
    ...(file.setLength
      ? {
          async truncate(to: number) {
            await file.setLength?.(to);
            size = to;
          },
        }
      : {}),
    async finish() {
      await close();
      if (!adds || !append) await files.dress?.(at);
      const now = await files.size(at);
      if (now !== size)
        throw new YoreError(
          `Only ${String(now ?? 0)} of ${String(size)} bytes of ${path} arrived`,
          "EIO",
        );
      if (!inPlace) {
        note.whole = size;
        keepNote(note, true);
        try {
          if (there === null) await files.rename(made, path);
          else if (files.replace) await files.replace(made, path);
          else await swapFiles(files, names, note);
        } catch (error) {
          mayRename.delete(folderKey(note, names)); // it may be so no longer
          throw error;
        }
        settle(false);
      }
      done = true;
      return {};
    },
    async drop() {
      if (done) return;
      done = true;
      // What was added to a file goes again, where that can be done, unless its
      // length says that somebody else added to it too.
      if (adds && open && file.setLength) {
        const now = await files.size(path).catch(() => null);
        if (now !== null && now >= from && now <= most) await file.setLength(from).catch(() => {});
      }
      await close().catch(() => {});
      if (!inPlace) await clear();
      else if (!adds) {
        // A file of another length is not what was written here.
        const now = await files.size(path).catch(() => null);
        if (now === 0 || (now !== null && now >= size && now <= most))
          await files.remove(path).catch(() => {});
      }
    },
  };
}
