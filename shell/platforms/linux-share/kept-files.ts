// What an old Mac's save left when the power went, or the app, in the middle of
// it. The old file is then still beside the one that was written over, whole, in
// a folder of the server's own (`rewriteInPlace`).
//
// Where the file is empty, the old one takes its place again. One with something
// in it may be what the Mac saved last, or a mixture of both: which of the two is
// wanted only its owner can tell. One that is missing was deleted or moved since,
// for a save never removes it. There the old file goes in the Trash, under its
// name, and the log says so. (A disk that takes no Trash keeps it where it is, under
// a name that is not looked for, and the user is told where.) Either way it is
// settled at the first look: nothing comes back by itself later.
//
// The same folders hold what a file held before a Mac that still has it open
// wrote over it (mac-files.ts).
import type { Stats } from "node:fs";
import { lstat, opendir, readdir, rm, rmdir, unlink } from "node:fs/promises";
import type { XdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import {
  fillEmpty,
  openAsSeen,
  renameToNew,
  type RenameNew,
} from "../../../sdk/platform/native/real-file-move.ts";
import { REAL_WRITE_TEMP_PREFIX } from "../../../sdk/platform/real-files.ts";
import type { RealShare } from "./real-shares.ts";
import { folderOf, nameOf, within } from "./within.ts";

const OWNER = "macs-";
/** Begins the names of what this run keeps: none of it is left over. */
export const OWN_KEPT = `${OWNER}${crypto.randomUUID().slice(0, 8)}-`;
const LEFT = REAL_WRITE_TEMP_PREFIX + OWNER;
const IN_USE = REAL_WRITE_TEMP_PREFIX + OWN_KEPT;
/** Begins the names of what no Trash took. */
const STAYS = `${REAL_WRITE_TEMP_PREFIX}old-`;
/** How long is looked: the Macs wait for the folder meanwhile. */
const LOOK_MS = 20_000;

const leadsOut = () => Object.assign(new Error("a link is in the way"), { code: "EACCES" });
async function ifThere(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return null;
    throw error;
  }
}

/** A folder with what a file held, by its path in the shared folder `root`. */
export interface Left {
  readonly root: string;
  readonly path: string;
}

/** Where what is not put back goes. `renameNew` renames only where nothing has the
 *  name; null where the system cannot. */
export interface Aside {
  readonly trash: Pick<XdgTrash, "trash">;
  readonly renameNew: RenameNew | null;
  /** Tells the user what no Trash took: nothing looks for it again. */
  notify(text: string): void;
}

/** The left-over folders in one of `shares`, those nearest to the top first. */
async function* leftIn(
  { path: root }: RealShare,
  shares: readonly RealShare[],
  isOver: () => boolean,
): AsyncGenerator<Left, void> {
  const folders = [root];
  for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
    if (isOver()) return;
    const here = folder;
    try {
      const [left, inner] = await within(root, here, leadsOut, async (by) => {
        const [left, inner]: [string[], string[]] = [[], []];
        for await (const entry of await opendir(by)) {
          const { name } = entry;
          if (!entry.isDirectory() || name.startsWith(IN_USE)) continue;
          if (name.startsWith(LEFT)) left.push(name);
          // (Macs see no others.)
          else if (!name.startsWith(".")) inner.push(name);
        }
        return [left, inner] as const;
      });
      for (const name of left) yield { root, path: `${here}/${name}` };
      for (const name of inner) {
        const path = `${here}/${name}`;
        // One shared by itself is looked through by itself, as it may be.
        if (!shares.some((share) => share.path === path)) folders.push(path);
      }
    } catch {
      // Gone meanwhile, or not to be read: a Mac could not save there either.
    }
  }
}

/** Puts the file kept in the folder `path` back in its place, if there is an empty
 *  one and `mayPutBack`, or else in the Trash, and answers what the log is told;
 *  `stay` hears of what no Trash took.
 *  Both folders are held open: whoever may write there can give a folder's name to
 *  a link meanwhile, and what that leads to is not ours to move. */
const settleOne = (
  { root, path }: Left,
  aside: Aside,
  mayPutBack: boolean,
  stay: (file: string, folder: string) => void,
): Promise<string | null> =>
  within(root, path, leadsOut, (by) =>
    within(root, `${path}/.`, leadsOut, async (inside) => {
      // Another user's server looks for its own.
      if ((await lstat(inside)).uid !== process.getuid?.()) return null;
      const folder = folderOf(path);
      const said: string[] = [];
      const refused: string[] = [];
      for (const name of await readdir(inside)) {
        const kept = `${inside}/${name}`;
        const old = await lstat(kept);
        // (Until all of it was on the disk it had no name but the folder's.)
        const now =
          mayPutBack && old.isFile() && !name.startsWith(REAL_WRITE_TEMP_PREFIX)
            ? await ifThere(`${folderOf(by)}/${name}`)
            : null;
        if (now?.isFile() && !now.size) {
          const file = await openAsSeen(kept, old);
          try {
            await fillEmpty(`${folderOf(by)}/${name}`, now, file);
          } finally {
            await file.close();
          }
          await unlink(kept);
          said.push(`${folder}/${name} holds again what it held before`);
        } else {
          try {
            const went = await aside.trash.trash(kept, `${folder}/${name}`);
            said.push(`what ${folder}/${name} held before is in the Trash (${went})`);
          } catch (error) {
            refused.push(name);
            said.push(`the Trash does not take what ${folder}/${name} held: ${String(error)}`);
          }
        }
      }
      if (refused.length) {
        const stays = STAYS + nameOf(path).slice(LEFT.length);
        await renameToNew(by, `${folderOf(by)}/${stays}`, aside.renameNew);
        said.push(`it stays in ${folder}/${stays}`);
        // (A resource fork goes by its file's name.)
        for (const name of refused)
          stay(`${folder}/${name.replace(/^\._/, "")}`, `${folder}/${stays}`);
        return said.join("; ");
      }
      // (One that is not empty by now stays.)
      await rmdir(by).catch(() => undefined);
      return said.join("; ") || null;
    }),
  );

/** Settles what files held: `why` is for the log. The user hears once of a file
 *  that no Trash took, however many folders it is in. */
export async function settleKept(
  kept: readonly Left[],
  aside: Aside,
  why: string,
  mayPutBack = true,
): Promise<void> {
  const stays = new Map<string, string[]>();
  for (const left of kept) {
    // One that fails is looked at again at the next start.
    const said = await settleOne(left, aside, mayPutBack, (file, folder) => {
      stays.set(file, [...(stays.get(file) ?? []), folder]);
    }).catch((error: unknown) => `what is kept in ${left.path} stays there: ${String(error)}`);
    if (said !== null) console.warn(`[old-macs] ${why}: ${said}`);
  }
  for (const [file, folders] of stays)
    aside.notify(
      `The Trash did not take what ${nameOf(file)} held before. It is in ${folders.join(" and ")}`,
    );
}

async function putBackIn(
  share: RealShare,
  shares: readonly RealShare[],
  aside: Aside,
  lookMs: number,
): Promise<void> {
  // Nothing was saved where they only look.
  if (!share.change) return;
  let isOver = false as boolean;
  const timer = setTimeout(() => {
    isOver = true;
  }, lookMs);
  const found: Left[] = [];
  try {
    for await (const left of leftIn(share, shares, () => isOver)) found.push(left);
  } finally {
    clearTimeout(timer);
  }
  if (isOver)
    console.warn(`[old-macs] not all of ${share.path} was looked through for what a save left`);
  await settleKept(found, aside, "a save was cut short");
}

/** Looks through `shares`, which are some of `all`, for what an earlier run left.
 *  No Mac may write in one before `done` hears of it. Each is looked through by
 *  itself: one on a disk that does not answer keeps nobody from the others. */
export async function putBackKept(
  shares: readonly RealShare[],
  aside: Aside,
  done: (path: string) => void = () => {},
  lookMs = LOOK_MS,
  all = shares,
): Promise<void> {
  await Promise.all(
    shares.map(async (share) => {
      try {
        await putBackIn(share, all, aside, lookMs);
      } catch (error) {
        console.warn("[old-macs] looking for what was kept:", error);
      }
      done(share.path);
    }),
  );
}

/** Deletes a folder that is needed no more. */
export const letGoOfKept = ({ root, path }: Left): Promise<void> =>
  within(root, path, leadsOut, (by) => rm(by, { recursive: true, force: true }));
