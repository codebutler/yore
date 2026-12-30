// Real folders held open, and paths that lead through them.
//
// A path is looked up anew each time it is used, and another program may put a
// link in the place of a folder in it between two uses. What is reached
// through an open folder is in that folder, whatever its name leads to by now.
//
// Both systems have a path for that which every file call takes:
// `/proc/self/fd/<n>` on Linux and `/.vol/<device>/<inode>` on macOS (no other
// folder has its inode while it is open). So a folder needs to be opened once
// and nothing else has to know of it, and all of it runs on the runtime's own
// threads: a call of ours to `openat2` or `renameat` would stop the program
// for as long as a server that is gone takes to answer.
import { constants, type Stats } from "node:fs";
import { mkdir, open, readdir, readlink, rmdir, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { YoreError } from "../../std/errors.ts";
import type { RealUse } from "../real-files.ts";

const isLinux = process.platform === "linux";
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;

/** To go through a folder, which takes no right to see what is in it: `O_PATH`
 *  on Linux, `O_SEARCH` on macOS. */
const PASS = isLinux ? 0x20_0000 : 0x4000_0000;
/** macOS' `O_NOFOLLOW_ANY`: no name in the path is a link. */
const NO_LINK_AT_ALL = 0x2000_0000;

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

export const sameInode = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

export const anotherByNow = (path: string) =>
  new YoreError(`EBUSY: ${path} is another item by now`, "EBUSY");

/** A path that is the open file or folder itself, whatever its name leads to by
 *  now. Null where the system has none (a volume of macOS that `/.vol` does
 *  not know). */
export async function wayOf(item: FileHandle): Promise<string | null> {
  if (isLinux) return `/proc/self/fd/${String(item.fd)}`;
  if (process.platform !== "darwin") return null;
  const own = await item.stat();
  const way = `/.vol/${String(own.dev)}/${String(own.ino)}`;
  const found = await stat(way).catch(() => null);
  return found && sameInode(found, own) ? way : null;
}

const WAY = /^(\/proc\/self\/fd\/\d+|\/\.vol\/\d+\/\d+)(?:\/(.+))?$/s;

/** Whether `path` leads through an open folder. */
export const leadsThroughOpen = (path: string): boolean => WAY.test(path);

/** Whether `path` is the name of an item in an open folder. */
export const isNameInOpen = (path: string): boolean => WAY.exec(path)?.[2] !== undefined;

/** `error` with the folders' own names in the place of the ways through them. */
export function named(
  error: unknown,
  ways: Iterable<readonly [way: string, folder: string]>,
): unknown {
  // (A signal's reason says nothing of a way, and its message cannot be written.)
  if (!(error instanceof Error) || error instanceof DOMException) return error;
  const said = error as { message: string; path?: unknown; dest?: unknown };
  for (const [way, folder] of ways) {
    const every = new RegExp(`${way.replace(".", "\\.")}(?!\\d)`, "g");
    const again = (text: string) => text.replace(every, () => (folder === "/" ? "" : folder));
    said.message = again(said.message);
    if (typeof said.path === "string") said.path = again(said.path);
    if (typeof said.dest === "string") said.dest = again(said.dest);
  }
  return error;
}

/** `path` for people: with the name an open folder has now in the place of a way
 *  through it, where the system tells it. */
export async function placeOf(path: string): Promise<string> {
  const [, way, rest] = WAY.exec(path) ?? [];
  if (way === undefined) return path;
  const folder = await readlink(way).catch(() => way);
  return rest === undefined ? folder : join(folder, rest);
}

/** Runs `use` with the folder at `path` open: with a path through it, and with
 *  the folder itself. A link at `path` is not followed. `was`: what was seen
 *  there before; another folder is refused. */
export async function withFolder<T>(
  path: string,
  was: Stats | null,
  use: (inside: string, folder: FileHandle) => Promise<T>,
  access = O_RDONLY,
): Promise<T> {
  const folder = await open(path, access | O_DIRECTORY | O_NOFOLLOW).catch((error: unknown) => {
    throw was && ["ELOOP", "ENOTDIR"].includes(String(codeOf(error))) ? anotherByNow(path) : error;
  });
  let way: string | null = null;
  try {
    if (was && !sameInode(await folder.stat(), was)) throw anotherByNow(path);
    way = await wayOf(folder);
    return await use(way ?? path, folder);
  } catch (error) {
    throw way === null ? error : named(error, [[way, path]]);
  } finally {
    await folder.close();
  }
}

/** Makes the folder `path`, which only the user may look into, and runs `use`
 *  with it open. It stays, unless this fails and it is empty. */
export async function withNewFolder<T>(
  path: string,
  use: (inside: string, folder: FileHandle) => Promise<T>,
): Promise<T> {
  await mkdir(path, 0o700);
  try {
    return await withFolder(path, null, async (inside, folder) => {
      // Another one may have its name since: nothing in that is written over.
      if ((await readdir(inside)).length) throw anotherByNow(path);
      return use(inside, folder);
    });
  } catch (error) {
    await rmdir(path).catch(() => undefined);
    throw error;
  }
}

/** Runs `use` with the folder at `path`, made with those around it that are
 *  missing. Where `path` leads through an open folder no link is followed on
 *  the way. */
export async function inFolderMade<T>(
  path: string,
  use: (folder: string) => Promise<T>,
): Promise<T> {
  const [, way, rest] = WAY.exec(path) ?? [];
  if (way === undefined) {
    await mkdir(path, { recursive: true });
    return use(path);
  }
  const into = async (folder: string, names: readonly string[]): Promise<T> => {
    const [name, ...more] = names;
    if (name === undefined) return use(folder);
    const next = join(folder, name);
    await mkdir(next).catch((error: unknown) => {
      if (codeOf(error) !== "EEXIST") throw error;
    });
    return withFolder(next, null, (inside) => into(inside, more), PASS);
  };
  return into(way, rest?.split("/") ?? []);
}

/** Opens each folder of `path` in the one before it. */
async function openStepwise(path: string): Promise<FileHandle> {
  let folder = await open("/", PASS | O_DIRECTORY);
  let at = "/";
  for (const name of path.split("/")) {
    if (!name) continue;
    const around = folder;
    const [way, place] = [`/proc/self/fd/${String(around.fd)}`, at];
    try {
      folder = await open(join(way, name), PASS | O_DIRECTORY | O_NOFOLLOW).catch(
        (error: unknown) => {
          throw named(error, [[way, place]]);
        },
      );
      at = join(at, name);
    } finally {
      await around.close();
    }
  }
  return folder;
}

/** Opens the folder at `path`, a real place: a link on the way is refused. */
async function openPlace(path: string): Promise<FileHandle> {
  if (!isLinux)
    return open(path, PASS | O_DIRECTORY | NO_LINK_AT_ALL).catch((error: unknown) => {
      throw codeOf(error) === "ELOOP" ? anotherByNow(path) : error;
    });
  const folder = await open(path, PASS | O_DIRECTORY | O_NOFOLLOW);
  // The system says where what it opened really is: there, no link led on.
  if ((await readlink(`/proc/self/fd/${String(folder.fd)}`).catch(() => null)) === path)
    return folder;
  await folder.close();
  // It is somewhere else by now, or its volume tells names otherwise.
  return openStepwise(path);
}

/** `RealFileOperations.within`, with the folders opened by `openFolder`.
 *  `byName`: where the system does not let the app at a folder (`EPERM`), the
 *  operation goes by the item's name, and the system says whether it may. An
 *  app on macOS or iOS may be let at a file that the user picked, and not at
 *  the folder it is in. Whoever may not go through a folder by its permissions
 *  (`EACCES`) reaches nothing in it by a name either. */
export const holdingFolders = (openFolder = openPlace, byName = !isLinux) =>
  async function within<T>(
    uses: readonly RealUse[],
    run: (at: string[]) => Promise<T>,
  ): Promise<T> {
    // Each once: two items in one folder stay that.
    const opened = new Map<string, { readonly folder: FileHandle; way: string | null }>();
    const reach = async ({ place, makes = false }: RealUse): Promise<string> => {
      let around = dirname(place);
      let rest = basename(place);
      if (!rest) return place; // (the root)
      for (;;) {
        let known = opened.get(around);
        if (!known)
          try {
            known = { folder: await openFolder(around), way: null };
            opened.set(around, known);
            known.way = await wayOf(known.folder);
          } catch (error) {
            if (byName && codeOf(error) === "EPERM") return place;
            // One that is missing now may be a link by the time it is used: only
            // who makes the folders, each in the one before it, goes on.
            if (!makes || codeOf(error) !== "ENOENT" || around === "/") throw error;
            rest = join(basename(around), rest);
            around = dirname(around);
            continue;
          }
        return known.way === null ? place : join(known.way, rest);
      }
    };
    try {
      const at: string[] = [];
      for (const use of uses) at.push(await reach(use));
      return await run(at);
    } catch (error) {
      throw named(
        error,
        [...opened].flatMap(([path, { way }]) => (way === null ? [] : [[way, path] as const])),
      );
    } finally {
      await Promise.all([...opened.values()].map(({ folder }) => folder.close()));
    }
  };

export const withinFolders = holdingFolders();
