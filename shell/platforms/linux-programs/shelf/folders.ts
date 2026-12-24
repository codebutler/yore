// Where a shelf's games are on the disk.
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import { errorText } from "../../../../sdk/std/errors.ts";
import { isTaken, isThere, madeWhole } from "./unfinished.ts";

/** Whether `name` is one of something right in a folder. */
export const isName = (name: string) => !/^\.{0,2}$|\//.test(name);

/** A name for a folder of ours, of one that somebody else chose: it leads
 *  nowhere, and nothing is hidden by it. */
export const folderName = (name: string, otherwise = "Game"): string =>
  name
    .replaceAll("/", "-")
    .replace(/^[.\s]+/, "")
    .trim() || otherwise;

/** The name to try as the `n`th for what is `called` so. */
const numbered = (called: string, n: number) => (n === 1 ? called : `${called} ${String(n)}`);

/** A folder for `name` in `parent` that is not there yet, made. */
export async function freshFolder(parent: string, name: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  const base = folderName(name);
  for (let n = 1; ; n++) {
    const path = join(parent, numbered(base, n));
    try {
      await mkdir(path);
      return path;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
  }
}

/** A new folder for `name` in `parent`, once `fill` put into it what belongs
 *  there, by where it really is. When that fails, there is none. */
export const filledFolder = (
  parent: string,
  name: string,
  fill: (folder: string) => Promise<unknown>,
): Promise<string> =>
  madeWhole(parent, async (hidden) => {
    const called = folderName(name);
    const folder = join(await realpath(hidden), called);
    await mkdir(folder);
    await fill(folder);
    return realpath(await giveName(folder, parent, called));
  });

/** An archive may have made `folder` read-only: such a one cannot be moved, and
 *  no game could be saved in it. */
async function makeWritable(folder: string): Promise<void> {
  const { mode } = await stat(folder);
  // (On a network's disk it may be somebody else's, who has to say.)
  if ((mode & 0o700) !== 0o700) await chmod(folder, mode | 0o700);
}

/** Moves the whole `folder` into `parent` by the first name for `called` that
 *  nothing has there. */
async function giveName(folder: string, parent: string, called: string): Promise<string> {
  await makeWritable(folder);
  for (let n = 1; ; n++) {
    const path = join(parent, numbered(called, n));
    if (await isThere(path)) continue;
    try {
      await rename(folder, path);
      return path;
    } catch (error) {
      // Somebody else's came first.
      if (!isTaken(error)) throw error;
    }
  }
}

/** Whether `path` is `folder` or in it. */
export const isIn = (folder: string, path: string) =>
  path === folder || path.startsWith(folder === "/" ? folder : `${folder}/`);

/** Everything in `folder` and the folders in it; no link is followed. */
async function* allIn(folder: string): AsyncGenerator<string> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    yield path;
    if (entry.isDirectory()) yield* allIn(path);
  }
}

/** The first link in `folder` that leads out of it, or nowhere yet, by its
 *  path in there. Null: whatever follows the links stays in the folder. */
export async function wayOut(folder: string): Promise<string | null> {
  const top = await realpath(folder);
  for await (const path of allIn(top)) {
    if (!(await lstat(path)).isSymbolicLink()) continue;
    const leads = await realpath(path).catch(() => null);
    if (leads === null || !isIn(top, leads)) return relative(top, path);
  }
  return null;
}

/** Leaves only files and folders in `folder`, which came out of an archive and
 *  nothing uses yet: whoever made it chose where its links lead. A file that
 *  has a name elsewhere too would be changed there with it, so that is
 *  refused. */
export async function onlyFiles(folder: string): Promise<void> {
  const names = new Map<string, { path: string; more: number }>();
  for await (const path of allIn(folder)) {
    const info = await lstat(path);
    if (info.isDirectory()) continue;
    if (!info.isFile()) {
      await rm(path);
      continue;
    }
    if (info.nlink === 1) continue;
    const key = `${String(info.dev)}:${String(info.ino)}`;
    const known = names.get(key);
    if (known) known.more--;
    else names.set(key, { path, more: info.nlink - 1 });
  }
  for (const { path, more } of names.values())
    if (more) throw new Error(`${relative(folder, path)} in it is a file from elsewhere.`);
}

/** Unpacks the archive `file` to a folder of its own in `parent`. Nothing in
 *  there leads out of it (`onlyFiles`). */
export const unpack = (file: string, parent: string): Promise<string> =>
  filledFolder(parent, basename(file).replace(/\.[^.]*$/, ""), async (folder) => {
    try {
      // libarchive's, which pacman stands on: it writes nothing outside.
      await promisify(execFile)("bsdtar", ["-x", "-f", file, "-C", folder], { maxBuffer: 1 << 24 });
      await onlyFiles(folder);
    } catch (error) {
      const { stderr } = error as { stderr?: string };
      const [why = ""] = (stderr ?? errorText(error)).trim().split("\n");
      throw new Error(`${basename(file)} could not be unpacked${why ? `: ${why}` : "."}`, {
        cause: error,
      });
    }
    await singleFolder(folder);
  });

/** Makes a folder that holds a single folder be that folder. */
export async function singleFolder(folder: string): Promise<void> {
  const [only, ...rest] = await readdir(folder, { withFileTypes: true });
  if (!only?.isDirectory() || rest.length) return;
  const inner = join(folder, only.name);
  const aside = `${folder}.unpacked`;
  await makeWritable(inner);
  await rename(inner, aside);
  await rm(folder, { recursive: true });
  await rename(aside, folder);
}

/** Whether `folder` is there. */
export const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
