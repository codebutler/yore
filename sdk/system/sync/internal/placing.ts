// Which folder a share gets, decided at the moment it is recorded. Two shares
// in one folder, or one inside the other, would hand each one's files to the
// other's members, so shares are recorded one at a time, and one whose folder
// meets another's by then is refused.

import { YoreError } from "../../../std/errors.ts";
import { exists } from "../../files.ts";
import { defaultSyncRoot } from "./folders.ts";
import { foldersMeet, liesIn } from "./paths.ts";

/** The shares there are, for the folders they have. */
type Placed = readonly { readonly localRoot: string }[];

/** The code of the refusal of a folder that another share has. */
export const FOLDER_TAKEN = "EEXIST";

/** Whether a join was refused for its folder; the error may come from another thread. */
export function isFolderTaken(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === FOLDER_TAKEN;
}

/** Whether a share may not go in `folder`, for one of `shares` is there, in it or around it. */
function folderTaken(folder: string, shares: Placed): boolean {
  return shares.some(({ localRoot }) => foldersMeet(localRoot, folder));
}

/** Refuses `folder` when it lies in one of `shares`: no folder in it is free. */
function refuseInside(folder: string, shares: Placed): void {
  const around = shares.find(({ localRoot }) => liesIn(localRoot, folder));
  if (around)
    throw new YoreError(
      `${around.localRoot} is a shared folder itself, and another one cannot go inside it. Stop sharing it first: Settings ▸ Sync ▸ Leave.`,
      FOLDER_TAKEN,
    );
}

/** Refuses `folder` when it is, is in, or holds the folder of one of `shares`. */
export function requireOwnRoot(folder: string, shares: Placed): void {
  refuseInside(folder, shares);
  if (folderTaken(folder, shares))
    throw new YoreError(
      `There is a shared folder in ${folder}, and another one cannot go around it.`,
      FOLDER_TAKEN,
    );
}

/** A folder for a new share called `name`: `name` in the sync folder, numbered
 *  when there is something of that name (a folder the user already keeps things
 *  in would be shared too) or it meets one of `shares`. */
export async function newShareRoot(name: string, shares: Placed): Promise<string> {
  refuseInside(defaultSyncRoot(), shares);
  const first = `${defaultSyncRoot()}/${name.replace(/\//g, "-")}`;
  for (let n = 1; ; n++) {
    const path = n === 1 ? first : `${first} ${String(n)}`;
    if (!folderTaken(path, shares) && !(await exists(path))) return path;
  }
}

let last: Promise<unknown> = Promise.resolve();

/** Places a share once the one before it is recorded, or refused. */
export function inTurn<T>(place: () => Promise<T>): Promise<T> {
  const placed = last.then(place);
  last = placed.catch(() => {});
  return placed;
}
