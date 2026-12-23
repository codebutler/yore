// What ScummVM sees of the computer. Its own window looks for games in the
// user's folders, so they are there, under the names they have, and nobody can
// write to them: not a strange game's data either, should it get the better of
// the engine that reads it. Hidden folders, where programs keep passwords and
// settings, and Yore's own are not there.
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { SandboxFolder } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";

const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** What of the home folder is shown, as it is at this moment. `hidden`: Yore's
 *  folders. */
export async function shownOf(home: string, hidden: readonly string[]): Promise<SandboxFolder[]> {
  const secret = await Promise.all(hidden.map((path) => realpath(path).catch(() => path)));
  const own = await realpath(home);
  const shown = await Promise.all(
    (await readdir(home)).map(async (name): Promise<SandboxFolder[]> => {
      if (name.startsWith(".")) return [];
      const to = join(home, name);
      const from = await realpath(to).catch(() => null);
      // A link may lead to what is hidden, or to a folder with that in it.
      const isSecret =
        from === null ||
        isIn(own, from) ||
        (isIn(from, own) && from.slice(own.length).includes("/.")) ||
        secret.some((path) => isIn(from, path) || isIn(path, from));
      return isSecret ? [] : [{ from, to }];
    }),
  );
  return shown.flat();
}

/** Where games are that came with the system, or on a disk that was put in. */
const DISKS = ["/usr", "/opt", "/srv", "/mnt", "/media", "/run/media"];

/** The folder a game is in, for one that is nowhere in `shown`. Null: it is not
 *  there, or not to be shown. ScummVM writes these places itself, so one may
 *  name a folder that nobody chose. */
export async function besides(
  place: string,
  shown: readonly SandboxFolder[],
  disks: readonly string[] = DISKS,
): Promise<SandboxFolder[] | null> {
  if (shown.some(({ to }) => isIn(place, to))) return [];
  const from = await realpath(place).catch(() => null);
  return from !== null && disks.some((disk) => from !== disk && isIn(from, disk))
    ? [{ from, to: place }]
    : null;
}
