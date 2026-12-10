// The browser's tree-backed /Home (#2558): live files in OPFS under
// `yorefs/`, Yore metadata in the `yore-files` IndexedDB database.
// The tree backend opens the existing tree or creates an empty one.

import { TREE_OPFS_ROOT, TREE_SEED_MARKER } from "../../../../platform/browser-home-paths.ts";
import { inventoryUserFs } from "../user-fs-inventory.ts";
import { createIdbMetaStore } from "./idb-meta-store.ts";
import { createMirroredMetaStore } from "./mirrored-meta-store.ts";
import { createOpfsTree, createOpfsWriter } from "./opfs-tree.ts";
import { createTreeUserFs, createTreeUserFsStorage } from "./tree-user-fs.ts";

/** Probe the origin once per startup. Failures opening Yore's files or
 * metadata must stay with the selected Home. */
export async function openBrowserHome(storage: Pick<StorageManager, "getDirectory"> | undefined) {
  if (!storage?.getDirectory) return null;
  let origin: FileSystemDirectoryHandle;
  try {
    origin = await storage.getDirectory();
  } catch (error) {
    if (
      error instanceof DOMException &&
      [
        "SecurityError",
        "NotAllowedError",
        "InvalidStateError",
        "UnknownError",
        "NotSupportedError",
      ].includes(error.name)
    ) {
      console.warn("Private file storage unavailable. Using IndexedDB for this session.", error);
      return null;
    }
    throw error;
  }
  // Write provenance before creating the directory. A reload during its
  // first boot must still seed this tree independently of the legacy flags.
  let root: FileSystemDirectoryHandle;
  try {
    root = await origin.getDirectoryHandle(TREE_OPFS_ROOT);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    await origin.getFileHandle(TREE_SEED_MARKER, { create: true });
    root = await origin.getDirectoryHandle(TREE_OPFS_ROOT, { create: true });
    return { root, scope: "new-tree" as const };
  }
  try {
    await origin.getFileHandle(TREE_SEED_MARKER);
    return { root, scope: "new-tree" as const };
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    return { root, scope: "existing-tree" as const };
  }
}

export async function createBrowserTreeUserFs(root: FileSystemDirectoryHandle) {
  const ownerId = crypto.randomUUID();
  const writer = await createOpfsWriter();
  const tree = createOpfsTree(root, [TREE_OPFS_ROOT], writer, { swapDir: ["private", "stage"] });
  const storage = createTreeUserFsStorage({
    tree,
    meta: createMirroredMetaStore(createIdbMetaStore()),
    name: "opfs:yorefs",
    ownerId,
    // One tab owns a profile (#2568): any other session's owner is gone.
    aliveOwners: () => Promise.resolve(new Set([ownerId])),
  });
  const backend = createTreeUserFs(storage);
  return {
    ...backend,
    /** Read-only logical inventory of the active OPFS Home for profile export. */
    inventory() {
      return inventoryUserFs(storage);
    },
    async dispose() {
      try {
        await storage.dispose();
      } finally {
        await writer.dispose();
      }
    },
    /** Publishes a verified file from elsewhere in OPFS by moving it into
     *  /Home (see adoptVerifiedFile in browser-file-operations.ts). */
    adoptVerifiedHandle(
      subPath: string,
      handle: FileSystemFileHandle,
      options: Parameters<typeof backend.adoptVerified>[2],
    ) {
      return backend.adoptVerified(
        subPath,
        (stagePath) => tree.adoptFile(handle, stagePath),
        options,
      );
    },
  };
}
