// A test fixture: bind a filesystem that answers only the named-folder
// questions (`folder`, `appDataFolder`) the way the Yore VFS does, for
// headless tests of services that ask for their folders but never touch a
// file. Bind in `beforeAll` and call the returned release in `afterAll`:
// one filesystem is bound at a time, and a leaked bind breaks the next file.
import { bindFileSystem, type FileSystemHost } from "../../files/internal/files-binding.ts";
import { vfsAppDataFolder, vfsAppDataRoot, vfsFolder } from "../../files/internal/vfs-folders.ts";

/** Bind a folders-only filesystem; returns its release. `more`: what else of
 *  one the test needs. */
export function bindVfsFolders(more: Partial<FileSystemHost> = {}): () => void {
  const host = {
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
    appDataRoot: vfsAppDataRoot,
    invalidate() {},
    isEjectable: () => false,
    listMounts: () => [{ path: "/Neighbors", backend: "neighbors", writable: "partial" }],
    ...more,
  } as unknown as FileSystemHost;
  return bindFileSystem(host);
}
