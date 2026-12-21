// Where an inode is now, on Linux: a file this process holds open is named by
// `/proc/self/fd/<fd>`, whose link the kernel keeps at the file's current
// path however it was renamed or moved. RealFileSystem holds every open
// document (`openHeld`), so an open document another program moved is found.
// macOS's counterpart is `/.vol` (../macos/inode-path.ts).
import { readdir, readlink, stat } from "node:fs/promises";

/** What the kernel appends to the link of a file that has no name left. */
const DELETED = " (deleted)";

/** The inode's current path, or null when this process does not hold the
 *  file, or it was deleted. */
export async function linuxInodePath(device: number, inode: number): Promise<string | null> {
  for (const fd of await readdir("/proc/self/fd")) {
    const link = `/proc/self/fd/${fd}`;
    try {
      const held = await stat(link);
      if (held.dev !== device || held.ino !== inode) continue;
      const path = await readlink(link);
      if (!path.startsWith("/") || path.endsWith(DELETED)) continue;
      // The link names one of the file's paths: still this file's?
      const now = await stat(path);
      if (now.dev === device && now.ino === inode) return path;
    } catch {
      // Closed since the listing, or a path that is gone: not this one.
    }
  }
  return null;
}
