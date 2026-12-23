// Symbolic links in a folder that is given to others: what one leads to was
// not given, and may be any file of the user's, or a folder the link is in.

import { stat } from "../files.ts";

/** Whether the way from the folder `root` to `path` goes through a symbolic
 *  link, `path` being one included. One that is not there is not. */
export async function throughLink(path: string, root: string): Promise<boolean> {
  if (!path.startsWith(`${root}/`)) return false;
  let at = root;
  for (const name of path.slice(root.length + 1).split("/")) {
    at += `/${name}`;
    const entry = await stat(at);
    if (!entry) return false;
    if (entry.linkTarget) return true;
  }
  return false;
}
