// The files of an old program that runs in an emulator, with what it deletes and
// saves over kept (`keptFiles`): the desktop's own Trash and disk under it.

import { folder } from "../files.ts";
import { fileOperation } from "../files/internal/files-binding.ts";
import { keptFiles, type KeptFiles, type KeptIds } from "./internal/kept.ts";

export type { KeptFiles, KeptIds } from "./internal/kept.ts";

/**
 * `files` for one run of a program that knows no Trash: a file it deletes, or
 * moves another onto, goes to the Trash, and a file it saves keeps its versions,
 * however the program saves; of one that can have no versions, the old goes to the
 * Trash. Make one for each run, for all the program's drives.
 */
export function keepFiles<F extends KeptFiles>(files: F, ids?: KeptIds): F {
  return keptFiles(
    files,
    {
      folder() {
        try {
          return folder("trash");
        } catch {
          return null; // not every platform has it among its folders
        }
      },
      put: (path) => fileOperation("moveToTrash")(path),
      restore: (path) => fileOperation("restoreFromTrash")(path),
      keepVersion: async (path) => (await fileOperation("checkpoint")(path)) !== null,
    },
    undefined,
    ids,
  );
}
