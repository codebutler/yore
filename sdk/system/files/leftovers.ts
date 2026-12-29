// What an older Yore left behind when it deleted a folder: files that belong to
// no folder any more, are at no path, and still take their space. Only a
// browser that keeps Home as records can have them; a disk has nothing of the
// kind. Not a Wren service: what a program deletes here nobody gets back.

import { boundFileSystem } from "./internal/files-binding.ts";
import type { Leftover } from "./internal/leftovers.ts";

export type { Leftover };

/** What is left over, the largest first, or null where there can be nothing of
 *  the kind. It looks at every file's record, so ask when the user wants to
 *  know, not at the start. What is not certain, and Yore's own, is left out;
 *  what may be an app's has no name (`isApps`). */
export function leftovers(): Promise<readonly Leftover[] | null> {
  return boundFileSystem().leftovers();
}

/** Puts those with these ids into a new folder in the Trash, each with all that
 *  is in it. The folder's path, or null when none of them was left over. What may
 *  be an app's does not go there. */
export function trashLeftovers(ids: readonly string[]): Promise<string | null> {
  return boundFileSystem().trashLeftovers(ids);
}

/** Deletes those with these ids for good, each with all that is in it and their
 *  older versions. Anything that is not left over stays. */
export function deleteLeftovers(ids: readonly string[]): Promise<void> {
  return boundFileSystem().deleteLeftovers(ids);
}
