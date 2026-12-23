// Symbolic links in a folder that is given to others: what one leads to was
// not given, and may be any file of the user's, or a folder the link is in.

import { stat } from "../files.ts";
import { isFileInside } from "./internal/files-binding.ts";

/** Whether the way from the folder `root` to `path` goes through a symbolic
 *  link, `path` being one included, or does not go there at all. */
export async function throughLink(path: string, root: string): Promise<boolean> {
  const top = root.replace(/\/+$/, "");
  if (path.replace(/\/+$/, "") === top) return false;
  if (!path.startsWith(`${top}/`)) return true;
  let at = top;
  for (const name of path.slice(top.length + 1).split("/")) {
    at += `/${name}`;
    const entry = await stat(at);
    // Nothing is there, or a link that leads nowhere: a file written by its
    // name would be made where it says.
    if (!entry) return !(await isFileInside(at, top));
    if (entry.linkTarget) return true;
  }
  return false;
}
