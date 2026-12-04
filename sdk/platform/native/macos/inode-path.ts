// Where an inode is now, on macOS: the volume's `/.vol/<device>/<inode>`
// names a file by its id, and resolving it gives the file's current path,
// however it was renamed or moved since. This is how a standalone app follows
// a document Finder moved while it was open.
import { realpath } from "node:fs/promises";

/** The inode's current path, or null when it has none (deleted). */
export async function macInodePath(device: number, inode: number): Promise<string | null> {
  try {
    return await realpath(`/.vol/${String(device)}/${String(inode)}`);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    // /.vol refuses a file the user cannot read: it has no path this way
    // (the same in ScriptC's route).
    if (code === "EACCES" || code === "EPERM") return null;
    throw error;
  }
}
