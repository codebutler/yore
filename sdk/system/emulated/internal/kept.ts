// What an old program deletes or saves over is the user's. It knows no Trash, and
// many save a file by deleting it, or renaming it, and writing a new one, or by
// writing a new one and renaming that over it. Over the desktop's own `remove`
// and `move` the file would be gone with its versions. So here:
//
// - A file goes to the Trash when it is deleted, or another file is moved onto it.
//   When it can't, it stays, and the program gets the error.
// - What the program made itself since it was started goes for good.
// - A new file that takes the name of one the program has deleted, or renamed and
//   then deleted, or is moved onto, is that file: it has its identity and versions.
//
// It is about files. Folders are as `removeOne` and `moveOne` leave them.

import { within, type DriveRecord } from "./folder.ts";

type MoveOver = { readonly overwrite: boolean };

/** The file operations this is about: the VFS's, or an emulator's own view of it. */
export interface KeptFiles {
  stat(path: string): Promise<object | null>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: object): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  /** Never onto a file that is there, unless `overwrite` says so. */
  move(from: string, to: string, opts?: MoveOver): Promise<unknown>;
  patch?(path: string, fields: object): Promise<unknown>;
}

/** The Trash of this computer. */
export interface Trash {
  /** Where it is, null when it is no folder a program can come to. What is deleted
   *  there is gone. */
  folder(): string | null;
  /** Moves an item there; its path in the Trash. */
  put(path: string): Promise<string>;
  /** Moves it back to where it was, or beside it; its path there. */
  restore(path: string): Promise<string>;
}

/** What the desktop shows of a file, which no program here knows of. */
const LOOKS = ["icon", "x", "y", "hidden"];
/** What a Mac keeps with a file, beside its bytes. */
const MAC = ["macType", "macCreator", "finderFlags", "forks"];

const pick = (it: DriveRecord, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(it).filter(([name, value]) => names.includes(name) && value != null),
  );
const isLink = (it: DriveRecord) => typeof it.linkTarget === "string" || it.type === "alias";
/** A file with bytes of its own. */
const isPlain = (it: DriveRecord | null): it is DriveRecord =>
  it !== null && it.type !== "folder" && !isLink(it);

/** `files` for one program, from its start to its end. */
export function keptFiles<F extends KeptFiles>(files: F, trash: Trash): F {
  /** The ids of the files the program has made. */
  const made = new Set<unknown>();
  /** What it has deleted, by the names it had. */
  const thrown = new Map<string, { readonly at: string; readonly id: unknown }>();
  /** By id, what a file of the user's was called before the program renamed it. */
  const calledBefore = new Map<unknown, string>();

  const stat = (path: string) => files.stat(path) as Promise<DriveRecord | null>;

  const isMade = (it: DriveRecord) => it.id !== undefined && !isLink(it) && made.has(it.id);

  /** The deleted file that had this name, back there. Null: there is none, or it
   *  is not in the Trash any more. */
  async function bringBack(path: string): Promise<DriveRecord | null> {
    const item = thrown.get(path);
    if (item?.id === undefined) return null;
    thrown.delete(path);
    try {
      if ((await stat(item.at))?.id !== item.id) return null;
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
      // The files of another computer have no Trash here, whoever deletes them.
      if ((error as { code?: unknown } | null)?.code !== "EXDEV") throw error;
      await files.remove(path);
      return;
    }
    const item = { at, id: it.id };
    thrown.set(path, item);
    const before = calledBefore.get(it.id);
    if (before !== undefined) thrown.set(before, item);
  }

  /** Gives the file `old` at `to` all that `it` at `from` holds. */
  async function fill(to: string, old: DriveRecord, from: string, it: DriveRecord) {
    const mac = pick(it, MAC);
    const fields = { ...pick(old, LOOKS), ...mac, ...pick(it, ["type", "mime", "origName"]) };
    const { body, blob: held } = it as { body?: unknown; blob?: unknown };
    if (typeof body === "string" && held == null) await files.write(to, { ...fields, body });
    else {
      const blob = await files.readBlob(from);
      await files.write(to, { ...fields, blob, size: blob.size });
    }
    // A disk of real files keeps these apart from the bytes.
    if (Object.keys(mac).length || Object.keys(pick(old, MAC)).length)
      await files.patch?.(to, {
        macType: undefined,
        macCreator: undefined,
        finderFlags: undefined,
        forks: null,
        ...mac,
      });
  }

  async function write(path: string, record: object, ...rest: unknown[]): Promise<unknown> {
    const put = files.write as (...args: unknown[]) => Promise<unknown>;
    const there = await stat(path);
    // The program gives bytes; what else is known of the file stays with it.
    if (isPlain(there))
      return put(path, { ...pick(there, [...LOOKS, ...MAC]), ...record }, ...rest);
    if (there) return put(path, record, ...rest);
    const back = await bringBack(path);
    const done = await put(path, { ...(back && pick(back, LOOKS)), ...record }, ...rest);
    const id = back ? undefined : (await stat(path))?.id;
    if (id !== undefined) made.add(id);
    return done;
  }

  async function remove(path: string): Promise<void> {
    const it = await stat(path);
    const bin = trash.folder();
    if (!it || it.type === "folder" || isMade(it) || (bin !== null && within(path, bin))) {
      await files.remove(path);
      return;
    }
    const before = calledBefore.get(it.id);
    const next = before !== undefined && before !== path ? await stat(before) : null;
    if (before === undefined || !isPlain(it) || !isPlain(next) || !isMade(next)) {
      await throwAway(path, it);
      return;
    }
    // It was a save: `next` is the new form of this file, under its name.
    await fill(path, it, before, next);
    await files.move(path, before, { overwrite: true });
    calledBefore.delete(it.id);
  }

  async function move(from: string, to: string, opts?: MoveOver): Promise<unknown> {
    const it = await stat(from);
    const there = await stat(to);
    const isItself = it?.id !== undefined && it.id === there?.id;
    if (!it || it.type === "folder" || from === to || isItself || there?.type === "folder")
      return files.move(from, to, opts);
    if (there && !opts?.overwrite) return files.move(from, to, opts); // refused there
    if (isPlain(it) && isMade(it)) {
      const old = there ?? (await bringBack(to));
      if (isPlain(old)) {
        await fill(to, old, from, it);
        return files.remove(from);
      }
    }
    if (there && !isMade(there)) await throwAway(to, there);
    const done = await files.move(from, to, opts);
    if (it.id !== undefined && !isMade(it)) {
      const before = calledBefore.get(it.id) ?? from;
      if (before === to) calledBefore.delete(it.id);
      else calledBefore.set(it.id, before);
    }
    return done;
  }

  return { ...files, write, remove, move };
}
