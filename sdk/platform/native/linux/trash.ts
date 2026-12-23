// The Trash every Linux desktop shares, as the freedesktop.org Trash
// specification lays it out: an item is moved to `files/`, and `info/` keeps
// where it was and when it went. Items on another volume go to that volume's
// own trash (`.Trash-<uid>` at its top), so nothing is copied across disks.
import { lstat, mkdir, open, readdir, readFile, realpath, rm, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { YoreError } from "../../../std/errors.ts";
import { renameToNew } from "../real-file-move.ts";
import { bunRenameNew } from "../real-file-rename.ts";

export interface XdgTrash {
  /** Moves the item to the Trash; resolves with where it went. */
  trash(path: string): Promise<string>;
  /** Moves a trashed item back; resolves with where it is. */
  restore(trashed: string): Promise<string>;
  /** Deletes everything in the home Trash and in the trash of each volume
   *  this process trashed to. */
  empty(): Promise<void>;
}

export interface XdgTrashOptions {
  /** The home Trash (`$XDG_DATA_HOME/Trash`). */
  readonly home: string;
  readonly uid: number;
  readonly now?: () => Date;
  /** A path's device (a test's volumes). */
  readonly device?: (path: string) => Promise<number>;
}

const code = (error: unknown) => (error as { code?: unknown }).code;

/** `YYYY-MM-DDThh:mm:ss`, local time. */
function deletionDate(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}` +
    `T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
  );
}

/** A path as `.trashinfo` writes it: percent-encoded but for the slashes. */
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (code(error) === "ENOENT") return false;
    throw error;
  }
}

/** Whether `path` is inside the folder `top` (both without `..`). */
const within = (top: string, path: string) => path.startsWith(top === "/" ? top : `${top}/`);

/** The real path of the nearest folder above `path` that exists, with the
 *  rest of `path` under it: where an item moved there ends up. */
async function landing(path: string): Promise<string> {
  for (let folder = dirname(path); ; folder = dirname(folder))
    try {
      return join(await realpath(folder), relative(folder, path));
    } catch (error) {
      if (code(error) !== "ENOENT") throw error;
    }
}

/** Whether an error says that a path has no item. */
const missing = (error: unknown) => code(error) === "ENOENT" || code(error) === "ENOTDIR";

export function createXdgTrash(options: XdgTrashOptions): XdgTrash {
  const now = options.now ?? (() => new Date());
  const device = options.device ?? (async (path: string) => (await lstat(path)).dev);
  const renameNew = bunRenameNew();
  /** Every trash folder this process has used, with the top of its volume
   *  (null for the home Trash, whose paths are absolute). */
  const used = new Map<string, string | null>([[options.home, null]]);

  /** The top folder of the volume `path` is on. */
  async function volumeTop(path: string): Promise<string> {
    const on = await device(path);
    let top = path;
    for (;;) {
      const above = dirname(top);
      if (above === top || (await device(above)) !== on) return top;
      top = above;
    }
  }

  /** Refuses a folder that is someone else's, or a link leading elsewhere: a
   *  drive can come with either, and what is in it is moved and deleted. */
  async function requireOwn(folder: string): Promise<void> {
    const info = await lstat(folder);
    if (!info.isDirectory() || info.uid !== options.uid)
      throw new YoreError(`${folder} is not this user's trash folder`, "EPERM");
  }

  /** The same of a whole trash folder. (The home Trash itself may be a link:
   *  only the user can have made that one.) */
  async function requireOwnTrash(root: string): Promise<void> {
    await requireOwn(root === options.home ? await realpath(root) : root);
    for (const part of ["files", "info"]) await requireOwn(join(root, part));
  }

  async function makeTrash(root: string): Promise<void> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (root !== options.home) await requireOwn(root);
    for (const part of ["files", "info"])
      await mkdir(join(root, part), { mode: 0o700 }).catch((error: unknown) => {
        if (code(error) !== "EEXIST") throw error;
      });
    await requireOwnTrash(root);
  }

  async function trashFor(path: string): Promise<{ root: string; top: string | null }> {
    await makeTrash(options.home);
    const parent = dirname(path);
    if ((await device(path)) === (await device(await realpath(options.home))))
      return { root: options.home, top: null };
    const top = await volumeTop(parent);
    const root = join(top, `.Trash-${String(options.uid)}`);
    await makeTrash(root);
    used.set(root, top);
    return { root, top };
  }

  return {
    async trash(given) {
      // The folder's real path, so a restore finds it; the item itself may
      // be a link, which is trashed rather than followed.
      const path = join(await realpath(dirname(given)), basename(given));
      const { root, top } = await trashFor(path);
      const name = basename(path);
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const extension = dot > 0 ? name.slice(dot) : "";
      const record =
        "[Trash Info]\n" +
        `Path=${encodePath(top === null ? path : relative(top, path))}\n` +
        `DeletionDate=${deletionDate(now())}\n`;
      for (let n = 1; ; n++) {
        const as = n === 1 ? name : `${stem} ${String(n)}${extension}`;
        const info = join(root, "info", `${as}.trashinfo`);
        let file;
        try {
          // Creating the record is what claims the name.
          file = await open(info, "wx", 0o600);
        } catch (error) {
          if (code(error) === "EEXIST") continue;
          throw error;
        }
        try {
          await file.writeFile(record);
        } finally {
          await file.close();
        }
        const target = join(root, "files", as);
        try {
          await renameToNew(path, target, renameNew);
        } catch (error) {
          await unlink(info).catch(() => {});
          // A file with no record is not overwritten.
          if (code(error) === "EEXIST") continue;
          throw error;
        }
        return target;
      }
    },

    async restore(trashed) {
      const files = dirname(trashed);
      const root = dirname(files);
      if (basename(files) !== "files") throw new Error(`${trashed} is not a trashed item`);
      const info = join(root, "info", `${basename(trashed)}.trashinfo`);
      const text = await readFile(info, "utf8");
      const written = /^Path=(.*)$/m.exec(text)?.[1];
      if (!written) throw new Error(`${info} does not say where the item was`);
      const from = decodeURIComponent(written);
      let path: string;
      if ((await realpath(root)) === (await realpath(options.home))) {
        if (!from.startsWith("/")) throw new Error(`${info} does not name an absolute place`);
        path = from;
      } else {
        // A volume's record can come from any machine: it may only name a
        // place on that volume, and not through a link that leads off it.
        const top = await realpath(dirname(root));
        path = join(top, from);
        if (from.startsWith("/") || !within(top, path) || !within(top, await landing(path)))
          throw new Error(`${info} names a place outside its volume`);
      }
      // Before any folder is made for it.
      if (await exists(path)) throw new YoreError(`“${path}” already exists`, "EEXIST");
      await mkdir(dirname(path), { recursive: true });
      // In one step: what took its place meanwhile is not replaced either.
      await renameToNew(trashed, path, renameNew);
      await unlink(info);
      return path;
    },

    async empty() {
      const refused: unknown[] = [];
      for (const root of used.keys()) {
        try {
          // Again: a drive may be another one by now.
          await requireOwnTrash(root);
        } catch (error) {
          if (missing(error)) continue;
          // The others are emptied all the same.
          refused.push(error);
          continue;
        }
        for (const part of ["files", "info"])
          for (const name of await readdir(join(root, part)))
            // (`rm` deletes a link itself, never what it leads to.)
            await rm(join(root, part, name), { recursive: true, force: true });
      }
      if (refused.length) throw refused[0];
    },
  };
}
