// The files of the Mac disk and of the folders programs have. A Mac in its
// sandbox writes there, and an engine that was broken into could leave a link
// anywhere. Reading through one tells the Mac nothing, but what is copied,
// written or thrown away has to be what the path says: no part of it is a link.
// What comes is made whole in a folder no Mac sees, and moved.
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { within } from "../../linux-share/within.ts";
import { runApart } from "../shelf/apart.ts";
import { holdAnyFolder, isItself, led } from "../shelf/held.ts";

/** Does `work` in a new folder in `coming`, which goes afterwards. */
export async function inComing<T>(
  coming: string,
  work: (folder: string) => Promise<T>,
): Promise<T> {
  await mkdir(coming, { recursive: true });
  const folder = await mkdtemp(join(coming, "new-"));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Makes the folder `path`, and those it is in. */
export async function makeFolder(path: string): Promise<void> {
  const make = () => within("", path, led(path), (by) => mkdir(by));
  try {
    await make();
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === "ENOENT" && dirname(path) !== path) {
      await makeFolder(dirname(path));
      await make();
    } else if (code !== "EEXIST" || !(await isItself(path))) throw error;
  }
}

/** Copies a file or a folder, links as the links they are: with the folder it
 *  is in and no more, so that none is followed out of there. */
export async function copyHeld(from: string, to: string, coming: string): Promise<void> {
  const name = basename(from);
  await inComing(coming, async (folder) => {
    await runApart(
      [
        { from: holdAnyFolder(dirname(from)), to: "/in" },
        { from: folder, to: "/out", writable: true },
      ],
      ["cp", "-a", "--", `/in/${name}`, "/out/"],
    );
    await within("", to, led(to), (by) => rename(join(folder, name), by));
  });
}

/** `files`, where these three go through no link. */
export function heldFiles<
  F extends { moveToTrash(path: string): Promise<unknown>; copy: unknown; mkdir: unknown },
>(files: F, coming: string) {
  return {
    ...files,
    mkdir: makeFolder,
    copy: (from: string, to: string) => copyHeld(from, to, coming),
    async moveToTrash(path: string) {
      if (!(await isItself(dirname(path)))) throw led(path)();
      return files.moveToTrash(path);
    },
  };
}
