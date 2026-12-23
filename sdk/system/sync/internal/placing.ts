// Where a joined share is put, decided at the moment it is recorded. Two
// shares in one folder would hand each one's files to the other's members, so
// joins are recorded one at a time, and one whose folder another share has by
// then is refused.

import { YoreError } from "../../../std/errors.ts";

/** What placing reads of a share's record. */
interface Placed {
  readonly roomId: string;
  readonly localRoot: string;
}

/** The code of the refusal of a folder that another share has. */
export const FOLDER_TAKEN = "EEXIST";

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
    if (all.some(({ localRoot }) => localRoot === share.localRoot))
      throw new YoreError(`Another shared folder is already in ${share.localRoot}.`, FOLDER_TAKEN);
    await store.save(share);
    return share;
  });
  last = placed.catch(() => {});
  return placed;
}
