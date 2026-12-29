// Where a shelf's games are on the disk.
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";

/** Whether `name` is one of something right in a folder. */
export const isName = (name: string) => !/^\.{0,2}$|\//.test(name);

/** A name for a folder of ours, of one that somebody else chose: it leads
 *  nowhere, and nothing is hidden by it. */
export const folderName = (name: string, otherwise = "Game"): string =>
  name
    .replaceAll("/", "-")
    .replace(/^[.\s]+/, "")
    .trim() || otherwise;

/** A folder for `name` in `parent` that is not there yet, made. */
export async function freshFolder(parent: string, name: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  const base = folderName(name);
  for (let n = 1; ; n++) {
    const path = join(parent, n === 1 ? base : `${base} ${String(n)}`);
    try {
      await mkdir(path);
      return path;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
  }
}

/** Copies what is in the folder `from`, or only the files `names` of it, into the
 *  new folder `to`. Links stay out, also one that somebody puts there meanwhile:
 *  what they lead to is not in the folder. */
export async function copyInto(from: string, to: string, names?: readonly string[]): Promise<void> {
  if (names) {
    for (const name of names) {
      if (!isName(name)) throw new Error(`${name} is not the name of a file.`);
      await cp(join(from, name), join(to, name));
    }
  } else
    await cp(from, to, {
      recursive: true,
      filter: async (path) => !(await lstat(path)).isSymbolicLink(),
    });
  await onlyFiles(to);
}

/** A copy of the folder `from` in `parent`, by where it really is. */
export async function copyFolder(from: string, parent: string): Promise<string> {
  const folder = await realpath(await freshFolder(parent, basename(from)));
  try {
    await copyInto(from, folder);
    return folder;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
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
export async function unpack(file: string, parent: string): Promise<string> {
  const name = basename(file).replace(/\.[^.]*$/, "");
  const folder = await freshFolder(parent, name);
  try {
    // libarchive's, which pacman stands on: it writes nothing outside.
    await promisify(execFile)("bsdtar", ["-x", "-f", file, "-C", folder], { maxBuffer: 1 << 24 });
    await onlyFiles(folder);
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    const { stderr, message } = error as { stderr?: unknown; message?: unknown };
    const said = [stderr, message].find((each) => typeof each === "string") ?? "";
    const [why = ""] = said.trim().split("\n");
    throw new Error(`${basename(file)} could not be unpacked${why ? `: ${why}` : "."}`, {
      cause: error,
    });
  }
  await singleFolder(folder);
  return folder;
}

/** Makes a folder that holds a single folder be that folder. */
export async function singleFolder(folder: string): Promise<void> {
  const [only, ...rest] = await readdir(folder, { withFileTypes: true });
  if (!only?.isDirectory() || rest.length) return;
  const inner = join(folder, only.name);
  const aside = `${folder}.unpacked`;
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
