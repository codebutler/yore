// Where a joined share is put, decided at the moment it is recorded. Two
// shares in one folder, or one inside the other, would hand each one's files to
// the other's members, so joins are recorded one at a time, and one whose
// folder meets another share's by then is refused.

import { YoreError } from "../../../std/errors.ts";
import { foldersMeet, liesIn } from "./paths.ts";

/** What placing reads of a share's record. */
interface Placed {
  readonly roomId: string;
  readonly localRoot: string;
}

/** The code of the refusal of a folder that another share has. */
export const FOLDER_TAKEN = "EEXIST";

/** Whether a join was refused for its folder; the error may come from another thread. */
export function isFolderTaken(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === FOLDER_TAKEN;
}

/** Whether a share may not go in `folder`, for one of `shares` is there, in it or around it. */
export function folderTaken(folder: string, shares: readonly Pick<Placed, "localRoot">[]): boolean {
  return shares.some(({ localRoot }) => foldersMeet(localRoot, folder));
}

/** Refuses `folder` when it lies in one of `shares`: no folder in it is free. */
export function refuseInside(folder: string, shares: readonly Pick<Placed, "localRoot">[]): void {
  const around = shares.find(({ localRoot }) => liesIn(localRoot, folder));
  if (around)
    throw new YoreError(
      `${around.localRoot} is a shared folder itself, and another one cannot go inside it. Stop sharing it first: Settings ▸ Sync ▸ Leave.`,
      FOLDER_TAKEN,
    );
}

let last: Promise<unknown> = Promise.resolve();

/** Records `share` and answers it, or the share of the same room that is here already. */
export function placeShare<S extends Placed>(
  share: S,
  store: { list(): Promise<readonly S[]>; save(share: S): Promise<unknown> },
): Promise<S> {
  const placed = last.then(async () => {
    const all = await store.list();
    const same = all.find(({ roomId }) => roomId === share.roomId);
    if (same) return same;
    refuseInside(share.localRoot, all);
    if (folderTaken(share.localRoot, all))
      throw new YoreError(
        `There is a shared folder in ${share.localRoot}, and another one cannot go around it.`,
        FOLDER_TAKEN,
      );
    await store.save(share);
    return share;
  });
  last = placed.catch(() => {});
  return placed;
}
