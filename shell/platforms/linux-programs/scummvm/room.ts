// What ScummVM sees of the computer. Its own window looks for games in the
// user's folders, so they are there, under the names they have, and nobody can
// write to them: not a strange game's data either, should it get the better of
// the engine that reads it. Hidden folders, where programs keep passwords and
// settings, what they are links to, and Yore's own are not there; one deeper
// down, in a folder that is shown, is there with it. The user's portrait is a
// link to one of their pictures: that is empty, and the other pictures are shown.
import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { SandboxFolder } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { isIn } from "../shelf/folders.ts";

/** Where games are that came with the system, or on a disk that was put in. */
const DISKS = ["/usr", "/opt", "/srv", "/mnt", "/media", "/run/media"];

/** The user's portrait, in the home folder. */
const PORTRAITS = [".face", ".face.icon"];
const PICTURE = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;

export interface Room {
  /** The user's folders. */
  readonly shown: readonly SandboxFolder[];
  /** The folder a game is in, for one that is nowhere in `shown`. Null: it is
   *  not there, or not to be shown. ScummVM writes these places itself, so one
   *  may name a folder that nobody chose. */
  readonly besides: (place: string) => Promise<SandboxFolder[] | null>;
}

/** What is shown, as the home folder is at this moment. `hidden`: Yore's
 *  folders. `pictures`: the user's. */
export async function roomIn(
  home: string,
  hidden: readonly string[],
  pictures: string,
  disks: readonly string[] = DISKS,
): Promise<Room> {
  const own = await realpath(home);
  const names = await readdir(home);
  const album = await realpath(pictures).catch(() => null);
  /** Whether what the hidden `name` leads to is a portrait among the pictures. */
  const isPortrait = async (name: string, path: string) =>
    PORTRAITS.includes(name) &&
    PICTURE.test(path) &&
    // Pictures that are all of the home folder, or around it, are no album.
    album !== null &&
    !isIn(album, own) &&
    isIn(album, path) &&
    (await stat(path)).isFile();
  const portraits: string[] = [];
  const behind = await Promise.all(
    names
      .filter((name) => name.startsWith("."))
      .map(async (name) => {
        const path = await realpath(join(home, name)).catch(() => null);
        if (path === null || !(await isPortrait(name, path).catch(() => false))) return path;
        portraits.push(path);
        return null;
      }),
  );
  const secret = [
    ...(await Promise.all(hidden.map((path) => realpath(path).catch(() => path)))),
    // What a hidden file of the home folder is a link to is as private. A link to
    // all of that folder hides itself and no more.
    ...behind.flatMap((it) => (it === null || isIn(it, own) ? [] : [it])),
  ];

  /** Where `path` leads, if that may be shown: something in the home folder or
   *  on a disk, not hidden, and with nothing in it that is. */
  const leads = async (path: string): Promise<string | null> => {
    const from = await realpath(path).catch(() => null);
    if (from === null || isIn(from, own)) return null;
    const top = [own, ...disks].find((folder) => from !== folder && isIn(folder, from));
    if (top === undefined || from.slice(top.length).includes("/.")) return null;
    if (portraits.includes(from)) return null;
    return secret.some((it) => isIn(from, it) || isIn(it, from)) ? null : from;
  };

  /** `from` at `to`, with nothing in the place of a portrait. One that takes its
   *  place meanwhile is seen: a portrait, and nothing private. */
  const show = (from: string, to: string): SandboxFolder[] => [
    { from, to },
    ...[...new Set(portraits)]
      .filter((it) => isIn(from, it))
      .map((it) => ({ from: "/dev/null", to: join(to, relative(from, it)) })),
  ];

  const shown = await Promise.all(
    names.map(async (name): Promise<SandboxFolder[]> => {
      const to = join(home, name);
      const from = name.startsWith(".") ? null : await leads(to);
      return from === null ? [] : show(from, to);
    }),
  );
  const all = shown.flat();
  return {
    shown: all,
    async besides(place) {
      if (!isAbsolute(place)) return null;
      const to = resolve(place);
      if (all.some((folder) => isIn(folder.to, to))) return [];
      const from = await leads(to);
      return from === null ? null : show(from, to);
    },
  };
}
