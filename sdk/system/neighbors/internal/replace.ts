// How a file is written on a computer that has no whole-file write (a Windows
// share, a classic Mac): a new one at its place, and one that takes the place
// of another beside it, until it is there whole. The file that was there is
// not touched before that, so whatever fails on the way leaves it as it was.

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
  /** Opens a file that is there, or makes one that must not be. */
  open(path: string, how: "there" | "new"): Promise<OpenedFile>;
  remove(path: string): Promise<void>;
  /** What a file gets when its bytes are there, before it takes its place: its
   *  type, say. Not asked for a file that is added to. */
  dress?(path: string): Promise<void>;
  /** Never takes another file's place. */
  rename(from: string, to: string): Promise<void>;
  /** Puts `made`, which is whole, at the place of the file at `path`, in one
   *  step. Absent where that cannot be done: then the old file steps aside. */
  replace?(made: string, path: string): Promise<void>;
}

/** What `writeThere` calls the files it needs beside the one it writes. */
export interface NamesBeside {
  /** The new file until it is whole. */
  readonly made: string;
  /** The old file while the new one takes its place; the `count`th try, as
   *  there may be one of that name. */
  old(count: number): string;
}

/** A name for a file that is not whole yet: short and plain, so that every
 *  computer can have it. */
export const passingName = (): string => `~yore-${crypto.randomUUID().slice(0, 8)}.tmp`;

/** A name for the old one of two files, which says so to whoever finds it: it
 *  stays when this computer goes away at the wrong moment. `most` is how many
 *  letters a name may have there. */
export function oldCopyName(name: string, count = 1, most = 255): string {
  const ending = /[^.](\.[A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? "";
  const end = ` (old copy${count > 1 ? ` ${String(count)}` : ""})${ending}`;
  const stem = name.slice(0, name.length - ending.length);
  return stem.slice(0, most - end.length) + end;
}

/** `made` and `old` in the folder of `path`; `mark` parts folders. */
export function namesBeside(path: string, mark = "\0", most?: number): NamesBeside {
  const at = path.lastIndexOf(mark) + 1;
  const folder = path.slice(0, at);
  return {
    made: folder + passingName(),
    old: (count) => folder + oldCopyName(path.slice(at), count, most),
  };
}

// ── What is under way ────────────────────────────────────────────────

/** A file that is being replaced, kept on this computer until that is done or
 *  given up, so that a later visit can put right what a crash or a lost
 *  connection left behind (`restoreThere`). */
interface Note {
  /** The disk there, and the folder on it where paths are told from one. */
  readonly volume: string;
  readonly folder: string;
  readonly path: string;
  readonly made: string;
  /** Where the old file is, once it may no longer be at its place, and its
   *  size. */
  aside: string | null;
  size: number;
}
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
  const { volume, folder, path, made, aside, size } = note as Record<string, unknown>;
  return (
    [volume, folder, path, made].every((word) => typeof word === "string") &&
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
  else writeLocalStorage(NOTES, JSON.stringify(keep ? [...others, note] : others));
}

/** Puts right what was left half done on a disk that is visited again: an old
 *  file that stepped aside goes back to its place, if that is empty, and a new
 *  one that never got there goes. Tells the paths of files put back. */
export async function restoreThere(
  volume: string,
  filesIn: (folder: string) => Promise<Pick<FilesThere, "size" | "remove" | "rename">>,
): Promise<string[]> {
  const back: string[] = [];
  for (const note of readNotes()) {
    if (note.volume !== volume || underWay.has(note.made)) continue;
    const { path, made, aside, size } = note;
    try {
      const files = await filesIn(note.folder);
      // Another file may have that name by now; the size tells most of them.
      if (
        aside !== null &&
        (await files.size(path)) === null &&
        (await files.size(aside)) === size
      ) {
        await files.rename(aside, path);
        back.push(path);
      }
      if ((await files.size(made)) !== null) await files.remove(made);
      keepNote(note, false);
    } catch (error) {
      // A folder that is gone; anything else may work at the next visit.
      if (error instanceof YoreError && error.code === "ENOENT") keepNote(note, false);
    }
  }
  return back;
}

/** What the user is told of a file that was put back. */
export const putBackNotice = (path: string): string =>
  `“${path}” is as it was before it was last saved here: that was cut short.`;

// ── Writing ──────────────────────────────────────────────────────────

/** `FilesThere.replace` where a rename never takes another file's place: the
 *  old file steps aside, and goes back when the new one does not get there. */
async function swapFiles(files: FilesThere, names: NamesBeside, note: Note): Promise<void> {
  const { path, made } = note;
  const aside = await freeName(files, names);
  note.aside = aside;
  keepNote(note, true);
  try {
    await files.rename(path, aside);
    await files.rename(made, path);
  } catch (error) {
    try {
      // An answer may have been lost, so what is there decides.
      if ((await files.size(path)) === null && (await files.size(aside)) !== null)
        await files.rename(aside, path);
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

async function freeName(files: FilesThere, names: NamesBeside): Promise<string> {
  for (let count = 1; count < 100; count++) {
    const name = names.old(count);
    const taken = await files.size(name).catch((error: unknown) => {
      if (error instanceof YoreError && error.code === "EISDIR") return 0;
      throw error;
    });
    if (taken === null) return name;
  }
  throw new YoreError(`There are too many old copies at ${names.old(1)}`, "EEXIST");
}

/** Writes the file at `path`. One that takes another's place is at `names.made`
 *  until it is whole; `at` tells which. `place` is where `path` is, for a later
 *  `restoreThere`. */
export async function writeThere(
  files: FilesThere,
  path: string,
  append: boolean,
  names: NamesBeside,
  place: { readonly volume: string; readonly folder: string },
): Promise<PieceWriter & { readonly at: string }> {
  const there = await files.size(path);
  // An empty file has nothing to lose, and one that is added to stays itself.
  const replaces = there !== null && there !== 0 && !append;
  const { made } = names;
  const at = replaces ? made : path;
  const isNew = replaces || there === null;
  const note: Note = { ...place, path, made, aside: null, size: there ?? 0 };
  const settle = (keep: boolean) => {
    if (!replaces) return;
    underWay.delete(made);
    keepNote(note, keep);
  };
  if (replaces) {
    underWay.add(made);
    keepNote(note, true);
  }
  /** Takes what was made away again; when that fails, the next visit does. */
  const clear = async () => {
    const gone = await files.remove(at).then(
      () => true,
      () => false,
    );
    settle(!gone || note.aside !== null);
  };
  let file: OpenedFile;
  try {
    file = await files.open(at, isNew ? "new" : "there");
  } catch (error) {
    // Nobody else has this name: it may be there though the answer got lost.
    if (replaces) await clear();
    throw error;
  }
  const from = append ? (there ?? 0) : 0;
  let size = from;
  let open = true;
  let done = false;
  const close = async () => {
    if (!open) return;
    open = false;
    await file.close();
  };
  return {
    at,
    get size() {
      return size;
    },
    async write(bytes) {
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
      if (isNew || !append) await files.dress?.(at);
      const now = await files.size(at);
      if (now !== size)
        throw new YoreError(
          `Only ${String(now ?? 0)} of ${String(size)} bytes of ${path} arrived`,
          "EIO",
        );
      if (replaces && files.replace) await files.replace(made, path);
      else if (replaces) await swapFiles(files, names, note);
      done = true;
      settle(false);
      return {};
    },
    async drop() {
      if (done) return;
      done = true;
      // What was added to a file goes again, where that can be done.
      if (!isNew && open) await file.setLength?.(from).catch(() => {});
      await close().catch(() => {});
      if (isNew) await clear();
    },
  };
}
