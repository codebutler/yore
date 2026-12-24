// What an old program deletes or saves over is the user's. It knows no Trash, and
// many save a file by deleting it, or renaming it, and writing a new one, or by
// writing a new one and renaming that over it. Over the desktop's own `remove`
// and `move` the file would be gone with its versions. So here:
//
// - A file goes to the Trash when it is deleted, or another file is moved onto it.
//   When it can't, it stays, and the program gets the error.
// - What the program made just before goes for good: it is what a save needs for a
//   moment. What it made earlier is the user's work by now.
// - A file it has just made that takes the name of one it has just deleted, or
//   renamed and then deletes, or that it moves onto one, is that file: it has its
//   identity and versions.
// - Only if a version of the old contents is kept, though: no history takes them all
//   (a very large file, a key, a disk that is nearly full). Without one the old file
//   goes to the Trash, and the new one is a new file.
//
// It is about files. Folders are as `removeOne` and `moveOne` leave them.

import { JUST_MADE_MS, NAME_BACK_MS } from "../../files/internal/save-times.ts";
import { within, type DriveRecord } from "./folder.ts";

type MoveOver = { readonly overwrite: boolean };

/** The file operations this is about: the VFS's, or an emulator's own view of it. */
export interface KeptFiles {
  stat(path: string): Promise<object | null>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: object, ...rest: unknown[]): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  /** Never onto a file that is there, unless `overwrite` says so. */
  move(from: string, to: string, opts?: MoveOver): Promise<unknown>;
  patch?(path: string, fields: object): Promise<unknown>;
}

/** The Trash of this computer, and the history of its files. */
export interface Trash {
  /** Where it is, null when it is no folder a program can come to. What is deleted
   *  there is gone. */
  folder(): string | null;
  /** Moves an item there; its path in the Trash. */
  put(path: string): Promise<string>;
  /** Moves it back to where it was, or beside it; its path there. */
  restore(path: string): Promise<string>;
  /** Keeps the file at `path` as it is now as a version; whether there is one. */
  keepVersion(path: string): Promise<boolean>;
}

/** What the desktop shows of a file, which no program here knows of. */
const LOOKS = ["icon", "x", "y", "hidden"];
/** What a Mac keeps with a file, beside its bytes. */
const MAC = ["macType", "macCreator", "finderFlags", "forks"];

const pick = (it: DriveRecord, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(it).filter(([name, value]) => names.includes(name) && value != null),
  );
/** What stays with the file `old` when it is `next` from now on: its looks, and what
 *  a Mac keeps, unless `next` has some of that. A program of another system knows
 *  of nothing of the kind. */
const staying = (old: DriveRecord, next: DriveRecord) => {
  const isMac = Object.keys(pick(next, MAC)).length > 0;
  return pick(old, isMac ? LOOKS : [...LOOKS, ...MAC]);
};
const isLink = (it: DriveRecord) => typeof it.linkTarget === "string" || it.type === "alias";
/** A file with bytes of its own. */
const isPlain = (it: DriveRecord | null): it is DriveRecord =>
  it !== null && it.type !== "folder" && !isLink(it);

/** For one that knows its files by their ids, not by their paths alone. */
export interface KeptIds {
  /** Whether a file the program has just made is its own still: not where the user
   *  has changed it meanwhile, nor while something has it open under its id. */
  isItsOwn(path: string, file: object): Promise<boolean>;
  /** The file with the id `old` is the one at `path` now, with what the program's
   *  new file `made` had, which is gone. No `made`: it is about to be written. */
  joined(path: string, old: unknown, made?: unknown): void;
}

/** `files` for one program, from its start to its end. */
export function keptFiles<F extends KeptFiles>(
  files: F,
  trash: Trash,
  now: () => number = () => performance.now(),
  ids: KeptIds = { isItsOwn: () => Promise.resolve(true), joined() {} },
): F {
  /** When the program made its files, by their ids. */
  const made = new Map<unknown, number>();
  /** What it has deleted, by the names it had. */
  const thrown = new Map<
    string,
    { readonly at: string; readonly id: unknown; readonly time: number }
  >();
  /** By id, what a file of the user's was called before the program renamed it. */
  const calledBefore = new Map<unknown, string>();

  const stat = (path: string) => files.stat(path) as Promise<DriveRecord | null>;

  /** Whether the program has just made it: it may go for good, and it may become
   *  another file, for its own history is that of a moment. */
  const isPassing = async (path: string, it: DriveRecord): Promise<boolean> => {
    const time = isLink(it) ? undefined : made.get(it.id);
    return time !== undefined && now() - time < JUST_MADE_MS && (await ids.isItsOwn(path, it));
  };

  /** Whether what the file at `path` holds is in its history: it may be written
   *  over. */
  const hasVersion = (path: string): Promise<boolean> =>
    trash.keepVersion(path).catch((error: unknown) => {
      console.warn("[files] no version is kept of", path, error);
      return false;
    });

  /** The file that had this name and was just deleted, back there to be written
   *  over. Null: there is none, or its place is in the Trash. */
  async function bringBack(path: string): Promise<DriveRecord | null> {
    const item = thrown.get(path);
    thrown.delete(path);
    if (item?.id === undefined || now() - item.time > NAME_BACK_MS) return null;
    try {
      if ((await stat(item.at))?.id !== item.id || !(await hasVersion(item.at))) return null;
      const back = await trash.restore(item.at);
      if (back !== path) await files.move(back, path, { overwrite: false });
      return await stat(path);
    } catch (error) {
      console.warn("[files] not brought back from the Trash:", path, error);
      return null;
    }
  }

  async function throwAway(path: string, it: DriveRecord): Promise<void> {
    let at: string;
    try {
      at = await trash.put(path);
    } catch (error) {
      // The Trash takes files of its own disk only: those of another computer, or of
      // another volume, have none here, whoever deletes them.
      if ((error as { code?: unknown } | null)?.code !== "EXDEV") throw error;
      await files.remove(path);
      return;
    }
    const item = { at, id: it.id, time: now() };
    thrown.set(path, item);
    const before = calledBefore.get(it.id);
    if (before !== undefined) thrown.set(before, item);
  }

  /** Gives the file `old` at `to` all that `it` at `from` holds. */
  async function fill(to: string, old: DriveRecord, from: string, it: DriveRecord) {
    const mac = pick(it, MAC);
    const fields = { ...staying(old, it), ...mac, ...pick(it, ["type", "mime", "origName"]) };
    const { body, blob: held } = it as { body?: unknown; blob?: unknown };
    if (typeof body === "string" && held == null) await files.write(to, { ...fields, body });
    else {
      const blob = await files.readBlob(from);
      await files.write(to, { ...fields, blob, size: blob.size });
    }
    // A disk of real files keeps these apart from the bytes.
    if (Object.keys(mac).length)
      await files.patch?.(to, {
        macType: undefined,
        macCreator: undefined,
        finderFlags: undefined,
        forks: null,
        ...mac,
      });
  }

  async function write(path: string, record: object, ...rest: unknown[]): Promise<unknown> {
    const there = await stat(path);
    // The program gives bytes; what else is known of the file stays with it.
    if (there) {
      const kept = isPlain(there) ? pick(there, [...LOOKS, ...MAC]) : {};
      return files.write(path, { ...kept, ...record }, ...rest);
    }
    const back = await bringBack(path);
    const done = await files.write(
      path,
      { ...(back && staying(back, record)), ...record },
      ...rest,
    );
    if (back) ids.joined(path, back.id);
    else {
      const id = (await stat(path))?.id;
      if (id !== undefined) made.set(id, now());
    }
    return done;
  }

  async function remove(path: string): Promise<void> {
    const it = await stat(path);
    const bin = trash.folder();
    if (
      !it ||
      it.type === "folder" ||
      (bin !== null && within(path, bin)) ||
      (await isPassing(path, it))
    ) {
      await files.remove(path);
      return;
    }
    const before = calledBefore.get(it.id);
    const next = before !== undefined && before !== path ? await stat(before) : null;
    const isSave =
      before !== undefined && isPlain(it) && isPlain(next) && (await isPassing(before, next));
    if (!isSave || !(await hasVersion(path))) {
      await throwAway(path, it);
      return;
    }
    // It was a save: `next` is the new form of this file, under its name.
    await fill(path, it, before, next);
    await files.move(path, before, { overwrite: true });
    calledBefore.delete(it.id);
    ids.joined(before, it.id, next.id);
  }

  async function move(from: string, to: string, opts?: MoveOver): Promise<unknown> {
    const it = await stat(from);
    const there = await stat(to);
    const isItself = it?.id !== undefined && it.id === there?.id;
    if (!it || it.type === "folder" || from === to || isItself || there?.type === "folder")
      return files.move(from, to, opts);
    if (there && !opts?.overwrite) return files.move(from, to, opts); // refused there
    const isNew = await isPassing(from, it);
    if (isPlain(it) && isNew) {
      const old = there ?? (await bringBack(to));
      if (isPlain(old) && (!there || (await hasVersion(to)))) {
        await fill(to, old, from, it);
        await files.remove(from);
        ids.joined(to, old.id, it.id);
        return undefined;
      }
    }
    if (there && !(await isPassing(to, there))) await throwAway(to, there);
    const done = await files.move(from, to, opts);
    if (it.id !== undefined && !isNew) {
      const before = calledBefore.get(it.id) ?? from;
      if (before === to) calledBefore.delete(it.id);
      else calledBefore.set(it.id, before);
    }
    return done;
  }

  return { ...files, write, remove, move };
}
