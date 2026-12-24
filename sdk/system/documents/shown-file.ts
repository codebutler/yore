// A window that only shows a file, and writes nothing to it: when another
// program has changed the file, it shows that.
import type { Window } from "../../gui/toolkit.ts";
import { statById, watch, type FileBase } from "../files.ts";
import { reloading, watchFile } from "./internal/file-watch.ts";

/** Calls `reload` when another program has changed the file `id`, until `win`
 *  closes. `read` is how the file was before `win` read it. A `reload` that
 *  cannot read the file (it may still be being written) rejects and leaves the
 *  window as it is: the next change calls it again. */
export function showChanges(
  win: Window,
  id: string,
  read: FileBase,
  reload: () => Promise<void>,
): void {
  const lookNow = watchFile(win, id, reloading(read, reload), { statById, watch });
  // (It may have changed while the window read it.)
  lookNow();
}
