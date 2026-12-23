// What an old Mac's save left when the power went, or the app, in the middle of
// it. The old file is then still beside the one that was written over, whole, in
// a folder of the server's own (`rewriteInPlace`).
//
// Where the file itself is missing or empty, the old one takes its place again.
// Any other may be what the Mac saved last, or a mixture of both: which of the
// two is wanted only its owner can tell, so both stay, and the log names them.
import type { Stats } from "node:fs";
import { lstat, opendir, readdir, readFile, rm } from "node:fs/promises";
import {
  folderOnDisk,
  renameToNew,
  rewriteInPlace,
  type RenameNew,
} from "../../../sdk/platform/native/real-file-move.ts";
import { REAL_WRITE_TEMP_PREFIX } from "../../../sdk/platform/real-files.ts";
import type { RealShare } from "./real-shares.ts";
import { folderOf, within } from "./within.ts";

const OWNER = "macs-";
/** Begins the names of what this run keeps: none of it is left over. */
export const OWN_KEPT = `${OWNER}${crypto.randomUUID().slice(0, 8)}-`;
const LEFT = REAL_WRITE_TEMP_PREFIX + OWNER;
const IN_USE = REAL_WRITE_TEMP_PREFIX + OWN_KEPT;
/** How long is looked: the Macs wait for the server meanwhile, and a folder on
 *  a disk that does not answer would keep them from it for good. */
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

interface Left {
  readonly root: string;
  readonly path: string;
}

/** The left-over folders in `shares`, those nearest to the top first. */
async function* leftIn(
  shares: readonly RealShare[],
  isOver: () => boolean,
): AsyncGenerator<Left, void> {
  for (const { path: root, change } of shares) {
    // Nothing was saved where they only look.
    if (!change) continue;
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
}

/** Puts the file kept in `path` back in its place, or says why it stays. */
const putBack = ({ root, path }: Left, renameNew: RenameNew | null): Promise<string | null> =>
  within(root, path, leadsOut, async (by) => {
    const info = await lstat(by);
    if (!info.isDirectory() || info.uid !== process.getuid?.()) return "it is somebody else's";
    const names = await readdir(by);
    const [name] = names;
    // Until all of it was on the disk it had no name but the folder's.
    if (name === undefined || names.length > 1 || name.startsWith(REAL_WRITE_TEMP_PREFIX))
      return "it is not whole, and the file was not written to yet";
    const kept = `${by}/${name}`;
    if (!(await lstat(kept)).isFile()) return "it is no file";
    const place = `${folderOf(by)}/${name}`;
    const now = await ifThere(place);
    if (now && (!now.isFile() || now.size)) return `"${name}" has something in it`;
    if (now) await rewriteInPlace(place, now, await readFile(kept));
    else {
      // What a Mac keeps beside a file is nothing without it.
      if (name.startsWith("._") && !(await ifThere(`${folderOf(by)}/${name.slice(2)}`)))
        return `"${name.slice(2)}" is gone`;
      await renameToNew(kept, place, renameNew);
      await folderOnDisk(folderOf(by));
    }
    await rm(by, { recursive: true, force: true });
    return null;
  });

/** Looks through `shares` for what an earlier run left, before a Mac may write. */
export async function putBackKept(
  shares: readonly RealShare[],
  renameNew: RenameNew | null,
  lookMs = LOOK_MS,
): Promise<void> {
  const found: Left[] = [];
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = async () => {
    for await (const left of leftIn(shares, () => isOver)) if (!isOver) found.push(left);
  };
  await Promise.race([
    look().then(() => {
      isOver = true;
    }),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, lookMs);
    }),
  ]);
  clearTimeout(timer);
  if (!isOver)
    console.warn("[old-macs] not every shared folder was looked through for what a save left");
  isOver = true;
  for (const left of found) {
    const why = await putBack(left, renameNew).catch(String);
    console.warn(
      why === null
        ? `[old-macs] a save was cut short: the old file is back in ${folderOf(left.path)}`
        : `[old-macs] a save was cut short: what the file held before is still in ${left.path} (${why})`,
    );
  }
}
