// Which folder a share gets. Each share has one of its own: a folder in two
// shares would send the files of each one's owner to the other's.

import { exists } from "../files.ts";
import { YoreError } from "../../std/errors.ts";
import { defaultSyncRoot } from "./internal/folders.ts";
import { isUnderRoot } from "./internal/paths.ts";

/** What a share joined by its link is called here: the invite does not say. */
export const JOINED_SHARE_NAME = "Shared Sync";

/** As a filesystem that ignores case and composition compares paths. */
const folded = (path: string) => path.normalize("NFC").toLowerCase();

function overlapping(path: string, roots: readonly string[]): string | undefined {
  const own = folded(path);
  return roots.find((root) => isUnderRoot(folded(root), own) || isUnderRoot(own, folded(root)));
}

/** A folder for a new share called `name`: one that is not there yet, and not
 *  in, or around, any of `roots`, the folders of the shares there are. */
export async function newShareRoot(name: string, roots: readonly string[]): Promise<string> {
  const first = `${defaultSyncRoot()}/${name.replace(/\//g, "-")}`;
  for (let n = 1; ; n++) {
    const path = n === 1 ? first : `${first} ${String(n)}`;
    if (!overlapping(path, roots) && !(await exists(path))) return path;
  }
}

/** Throws where `path` is, is in, or holds the folder of a share there is. */
export function requireOwnRoot(path: string, roots: readonly string[]): void {
  const other = overlapping(path, roots);
  if (other !== undefined)
    throw new YoreError(`${path} overlaps ${other}, which is synced already`, "EEXIST");
}
