// The Trash every Linux desktop shares, as the freedesktop.org Trash
// specification lays it out: an item is moved to `files/`, and `info/` keeps
// where it was and when it went. Items on another volume go to that volume's
// own trash (`.Trash-<uid>` at its top), so nothing is copied across disks.
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rm, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { YoreError } from "../../../std/errors.ts";
import type { RealMoving } from "../../real-files.ts";
import { anotherByNow, inFolderMade, withFolder } from "../open-folders.ts";
import { renameToNew } from "../real-file-move.ts";
import { bunRenameNew } from "../real-file-rename.ts";

export interface XdgTrash {
  /** Moves the item to the Trash; resolves with where it went (where it is, for
   *  one that is in the Trash). With `from`,
   *  the real path of the place it is recorded to be from, `path` is used as it
   *  is: a name through an open folder stays in that folder. */
  trash(path: string, from?: string): Promise<string>;
  /** Moves a trashed item back, by way of `moving`: a record is a file, and
   *  anybody may have written where it says the item was. Resolves with where
   *  it is. */
  restore(trashed: string, moving: RealMoving): Promise<string>;
  /** Where an item in the home Trash was, by its record; null when none says. */
  cameFrom(trashed: string): Promise<string | null>;
  /** Deletes everything in the home Trash and in the trash of each volume. */
  empty(): Promise<void>;
  /** The trashed items on other volumes. */
  elsewhere(): Promise<string[]>;
  /** The folders those are in, or would be once something is trashed there. */
  places(): Promise<string[]>;
  /** An item in the Trash was deleted: so is its record. */
  forget(trashed: string): Promise<void>;
}

export interface XdgTrashOptions {
  /** The home Trash (`$XDG_DATA_HOME/Trash`). */
  readonly home: string;
  readonly uid: number;
  /** The folders volumes are mounted at now (none: those trashed to). */
  readonly volumes?: () => Promise<readonly string[]>;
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

/** How long a volume may take to say what is in its trash: one whose server is
 *  gone never does. */
const ANSWER_MS = 1000;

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
  async function requireOwn(folder: string): Promise<Stats> {
    const info = await lstat(folder);
    if (!info.isDirectory() || info.uid !== options.uid)
      throw new YoreError(`${folder} is not this user's trash folder`, "EPERM");
    return info;
  }

  /** Runs `use` with the two folders of a trash, both this user's. They are
   *  held open meanwhile: what gets their names is not what is used. (The home
   *  Trash itself may be a link: only the user can have made that one.) */
  async function inTrash<T>(
    root: string,
    use: (files: string, info: string) => Promise<T>,
  ): Promise<T> {
    const own = async <R>(folder: string, then: (inside: string) => Promise<R>): Promise<R> =>
      withFolder(folder, await requireOwn(folder), then);
    return own(root === options.home ? await realpath(root) : root, (inside) =>
      own(join(inside, "files"), (files) => own(join(inside, "info"), (info) => use(files, info))),
    );
  }

  async function makeTrash(root: string): Promise<void> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (root !== options.home) await requireOwn(root);
    for (const part of ["files", "info"])
      await mkdir(join(root, part), { mode: 0o700 }).catch((error: unknown) => {
        if (code(error) !== "EEXIST") throw error;
      });
  }

  /** Where the record at `info` says that its item was. */
  async function recorded(info: string): Promise<string | null> {
    const written = /^Path=(.*)$/m.exec(await readFile(info, "utf8"))?.[1];
    return written ? decodeURIComponent(written) : null;
  }

  /** Volumes that were asked and have not answered yet. */
  const asked = new Set<string>();

  /** This user's trash on the volume of `root`, with the names in it, or null:
   *  there is none, it is not this user's, or the volume does not answer. */
  async function lookAt(root: string) {
    if (asked.has(root)) return null;
    asked.add(root);
    const answer = (async () => {
      const names = await inTrash(root, (files) => readdir(files));
      const { dev, ino } = await lstat(root);
      return { root, key: `${String(dev)}:${String(ino)}`, names };
    })()
      .catch((error: unknown) => {
        // A volume this user may not enter holds no trash of theirs.
        const closed = root !== options.home && code(error) === "EACCES";
        if (!missing(error) && !closed) console.warn("[trash]", error);
        return null;
      })
      .finally(() => asked.delete(root));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, ANSWER_MS);
    });
    return Promise.race([answer, late]).finally(() => {
      clearTimeout(timer);
    });
  }

  /** Where this user's trash on every other volume is, or would be. */
  async function otherRoots(): Promise<string[]> {
    const own = `.Trash-${String(options.uid)}`;
    const tops = await (options.volumes?.() ?? Promise.resolve([]));
    const roots = new Set([...used.keys(), ...tops.map((top) => join(top, own))]);
    roots.delete(options.home);
    return [...roots];
  }

  /** This user's trash on every other volume. */
  async function others(): Promise<{ root: string; names: string[] }[]> {
    const found = await Promise.all((await otherRoots()).map(lookAt));
    // (One volume may be mounted at two places.)
    return [...new Map(found.flatMap((one) => (one ? [[one.key, one] as const] : []))).values()];
  }

  async function trashFor(
    path: string,
    parent: string,
  ): Promise<{ root: string; top: string | null }> {
    await makeTrash(options.home);
    if ((await device(path)) === (await device(await realpath(options.home))))
      return { root: options.home, top: null };
    const top = await volumeTop(parent);
    const root = join(top, `.Trash-${String(options.uid)}`);
    await makeTrash(root);
    return { root, top };
  }

  return {
    async trash(given, from) {
      // The folder's real path, so a restore finds it; the item itself may
      // be a link, which is trashed rather than followed.
      const place = from ?? join(await realpath(dirname(given)), basename(given));
      const path = from === undefined ? place : given;
      const { root, top } = await trashFor(path, dirname(place));
      // It is there already: a link may lead to the Trash.
      if (within(await realpath(join(root, "files")), place)) return place;
      const name = basename(place);
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const extension = dot > 0 ? name.slice(dot) : "";
      const record =
        "[Trash Info]\n" +
        `Path=${encodePath(top === null ? place : relative(top, place))}\n` +
        `DeletionDate=${deletionDate(now())}\n`;
      const putAway = async (files: string, records: string): Promise<string> => {
        for (let n = 1; ; n++) {
          const as = n === 1 ? name : `${stem} ${String(n)}${extension}`;
          const info = join(records, `${as}.trashinfo`);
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
          try {
            await renameToNew(path, join(files, as), renameNew);
          } catch (error) {
            await unlink(info).catch(() => {});
            // A file with no record is not overwritten.
            if (code(error) === "EEXIST") continue;
            throw error;
          }
          return as;
        }
      };
      const as = await inTrash(root, putAway);
      // (Not before: one that was refused is not emptied either.)
      if (top !== null) used.set(root, top);
      return join(root, "files", as);
    },

    async restore(trashed, moving) {
      const files = dirname(trashed);
      const root = dirname(files);
      if (basename(files) !== "files") throw new Error(`${trashed} is not a trashed item`);
      const info = join(root, "info", `${basename(trashed)}.trashinfo`);
      /** The place its record names, as it is now. */
      const named = async (record: string): Promise<string> => {
        const from = await recorded(record);
        if (from === null) throw new Error(`${info} does not say where the item was`);
        if ((await realpath(root)) === (await realpath(options.home))) {
          if (!from.startsWith("/")) throw new Error(`${info} does not name an absolute place`);
          return from;
        }
        // A volume's record can come from any machine: it may only name a
        // place on that volume, and not through a link that leads off it.
        const top = await realpath(dirname(root));
        const path = join(top, from);
        if (from.startsWith("/") || !within(top, path) || !within(top, await landing(path)))
          throw new Error(`${info} names a place outside its volume`);
        return path;
      };
      const path = await inTrash(root, (_files, records) => named(join(records, basename(info))));
      // The user may be asked about the place: no folder is held open for as
      // long as that takes, and what was read is read again afterwards.
      await moving(trashed, path, (item, place) =>
        inTrash(root, async (_files, records) => {
          const record = join(records, basename(info));
          if ((await named(record)) !== path) throw anotherByNow(info);
          // Before any folder is made for it.
          if (await exists(place)) throw new YoreError(`“${path}” already exists`, "EEXIST");
          await inFolderMade(dirname(place), (folder) =>
            // In one step: what took its place meanwhile is not replaced either.
            renameToNew(item, join(folder, basename(place)), renameNew),
          );
          await unlink(record);
        }),
      );
      return path;
    },

    async cameFrom(trashed) {
      try {
        const files = await realpath(join(options.home, "files"));
        if ((await realpath(dirname(trashed))) !== files) return null;
        const info = `${basename(trashed)}.trashinfo`;
        const from = await recorded(join(dirname(files), "info", info));
        return from?.startsWith("/") ? from : null;
      } catch (error) {
        // (One another program put there may have none, or one that says nothing.)
        if (missing(error) || error instanceof URIError) return null;
        throw error;
      }
    },

    async empty() {
      const refused: unknown[] = [];
      const roots = new Set([...used.keys(), ...(await others()).map(({ root }) => root)]);
      for (const root of roots) {
        try {
          // (Whose it is, again: a drive may be another one by now.)
          await inTrash(root, async (...parts) => {
            for (const part of parts)
              for (const name of await readdir(part))
                // (`rm` deletes a link itself, never what it leads to.)
                await rm(join(part, name), { recursive: true, force: true });
          });
        } catch (error) {
          // The others are emptied all the same.
          if (!missing(error)) refused.push(error);
        }
      }
      if (refused.length) throw refused[0];
    },

    elsewhere: async () =>
      (await others()).flatMap(({ root, names }) => names.map((name) => join(root, "files", name))),

    places: async () => (await otherRoots()).map((root) => join(root, "files")),

    async forget(trashed) {
      const files = dirname(trashed);
      const root = dirname(files);
      const own = root === options.home || basename(root) === `.Trash-${String(options.uid)}`;
      if (!own || basename(files) !== "files" || (await exists(trashed))) return;
      await inTrash(root, (_files, info) =>
        unlink(join(info, `${basename(trashed)}.trashinfo`)).catch((error: unknown) => {
          // (One another program put there may have none.)
          if (!missing(error)) throw error;
        }),
      );
    },
  };
}
