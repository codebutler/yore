// The home folder as a program in a sandbox finds it: one of its own, which
// Yore keeps and which starts out empty, with the user's folders for documents
// in their places. What the program makes beside those, and whatever it calls
// it, stays in its own: nothing reads a `.bash_profile` from there.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readlink, realpath, rename } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  SandboxCover,
  SandboxFolder,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { isFolder, isIn } from "./folders.ts";
import { holdAnyFolder } from "./held.ts";

/** A folder of the user's that is given, by where it really is, and the folders
 *  in it that stay empty for the program. */
export interface GivenFolder {
  readonly path: string;
  readonly empty: readonly string[];
}

/** Those of the folders `named` (`XdgFolders.user`) that a program is given:
 *  the ones that are there and really in the home folder, not the home folder
 *  itself, and nothing private.
 *
 *  Settings are kept in one of them now and then, with links to them from the
 *  home folder. The folder they are in is then empty for the program, whole: a
 *  single file would be back in sight once it is saved anew. If they lie right
 *  in the user's folder, that is not given. */
export async function documentFolders(
  home: string,
  named: readonly string[],
  hidden: readonly string[],
): Promise<GivenFolder[]> {
  const given: GivenFolder[] = [];
  const real = await Promise.all(named.map((path) => realpath(path).catch(() => null)));
  for (const path of new Set(real)) {
    if (path === null || path === home || !isIn(home, path) || !(await isFolder(path))) continue;
    if (hidden.some((it) => isIn(it, path))) continue;
    const empty = new Set<string>();
    for (const it of hidden.filter((other) => isIn(path, other)))
      empty.add(join(path, it.slice(path.length + 1).split("/")[0] ?? ""));
    const areFolders = await Promise.all([...empty].map(isFolder));
    if (!areFolders.includes(false)) given.push({ path, empty: [...empty] });
  }
  // What is in another comes with it.
  return given.filter(({ path }) => !given.some((it) => it.path !== path && isIn(it.path, path)));
}

/** Where `path` is, or would be once somebody makes it: a link may lead to what
 *  is not there. After `links` of them, as many as Linux follows, it is a circle. */
async function realPlace(path: string, links = 40): Promise<string> {
  const real = await realpath(path).catch(() => null);
  if (real !== null || path === "/") return real ?? path;
  const parent = await realPlace(dirname(path), links);
  const target = links > 0 ? await readlink(path).catch(() => null) : null;
  return target === null
    ? join(parent, basename(path))
    : realPlace(resolve(parent, target), links - 1);
}

/** What is hidden from a program that is to have no way out: `hidden`, and what
 *  goes to the neighbors, by where it really is, whatever else is called by it.
 *  That is the user's `open` folder (Public), but none if it is the home folder,
 *  as in `user-dirs.dirs`; and the folders that are `listed` as shared. One of
 *  those that is not there counts too, for the program could make it. */
export async function withShared(
  home: string,
  open: string,
  listed: readonly string[],
  hidden: readonly string[],
): Promise<string[]> {
  const real = await realpath(open).catch(() => null);
  return [
    ...hidden,
    ...(real === null || isIn(real, home) ? [] : [real]),
    ...(await Promise.all(listed.map((path) => realPlace(path)))),
  ];
}

/** Where the program finds `path` below its home folder, or null. */
export function inGiven(path: string, home: string, given: readonly GivenFolder[]): string | null {
  const isGiven = given.some(
    (it) => isIn(it.path, path) && !it.empty.some((folder) => isIn(folder, path)),
  );
  return isGiven ? path.slice(home.length + 1) : null;
}

/** Makes sure that `path`, in the folder `own`, is a folder and no part of it a
 *  link. What a program left in its place is moved aside. */
async function clearPlace(own: string, path: string): Promise<void> {
  let at = own;
  for (const name of path.split("/")) {
    at = join(at, name);
    const found = await lstat(at).catch(() => null);
    if (found?.isDirectory()) continue;
    if (found) await rename(at, `${at} (${randomBytes(3).toString("hex")})`);
    await mkdir(at);
  }
}

/** Gives a program its home folder at `to`: `own`, and in it what is `given` of
 *  the user's. No program may be running with it. */
export async function homeInSandbox(
  own: string,
  to: string,
  home: string,
  given: readonly GivenFolder[],
): Promise<{ folders: SandboxFolder[]; covers: SandboxCover[] }> {
  await mkdir(own, { recursive: true });
  const inside = (path: string) => path.slice(home.length + 1);
  for (const { path } of given) await clearPlace(own, inside(path));
  return {
    folders: [
      { from: own, to, writable: true },
      // Another program may write where these are.
      ...given.map(({ path }) => ({
        from: holdAnyFolder(path),
        to: `${to}/${inside(path)}`,
        writable: true,
      })),
    ],
    covers: given.flatMap(({ empty }) =>
      empty.map((path) => ({ at: `${to}/${inside(path)}`, isFolder: true })),
    ),
  };
}
