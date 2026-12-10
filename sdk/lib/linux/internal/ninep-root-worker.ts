// Browser module worker hosting the 9P2000.L Linux root server directly next
// to OPFS (`yorefs/`) and the mirrored `yore-files` IndexedDB metadata store.

import { TREE_OPFS_ROOT } from "../../../platform/browser-home-paths.ts";
import { webWorkerScope } from "../../../platform/web-worker.ts";
import { createIdbMetaStore } from "../../../system/files/internal/backends/idb-meta-store.ts";
import { createMirroredMetaStore } from "../../../system/files/internal/backends/mirrored-meta-store.ts";
import {
  writeThrough,
  type SyncAccessHandle,
} from "../../../system/files/internal/backends/opfs-sync-write.ts";
import {
  createOpfsTree,
  type OpfsWriter,
} from "../../../system/files/internal/backends/opfs-tree.ts";
import { serveNinePRootWorker } from "./ninep-root-worker-runtime.ts";

type SyncFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>;
};

async function openOpfsHandle(path: readonly string[], create: boolean): Promise<SyncFileHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const seg of path.slice(0, -1)) {
    dir = await dir.getDirectoryHandle(seg, { create });
  }
  const name = path.at(-1);
  if (name === undefined) throw new TypeError("OPFS path is empty");
  return dir.getFileHandle(name, { create });
}

/** Direct in-worker OPFS writer using synchronous access handles when available,
 *  falling back to createWritable(). Avoids spawning a nested writer worker. */
function createInWorkerOpfsWriter(): OpfsWriter {
  const proto = (globalThis as { FileSystemFileHandle?: { prototype?: object } })
    .FileSystemFileHandle?.prototype;
  const hasSync = Boolean(proto && "createSyncAccessHandle" in proto);

  if (hasSync) {
    return {
      kind: "sync-handle",
      async write(path, data, append) {
        const handle = await openOpfsHandle(path, true);
        if (!handle.createSyncAccessHandle) {
          throw new TypeError("Sync access handles are unavailable");
        }
        await writeThrough(await handle.createSyncAccessHandle(), data, append);
      },
      async truncate(path, size) {
        const handle = await openOpfsHandle(path, false);
        if (!handle.createSyncAccessHandle) {
          throw new TypeError("Sync access handles are unavailable");
        }
        const access = await handle.createSyncAccessHandle();
        try {
          access.truncate(size);
          access.flush();
        } finally {
          access.close();
        }
      },
      dispose: () => Promise.resolve(),
    };
  }

  return {
    kind: "writable",
    async write(path, data, append) {
      const handle = await openOpfsHandle(path, true);
      const stream = await handle.createWritable({ keepExistingData: append });
      try {
        if (append) await stream.seek((await handle.getFile()).size);
        await stream.write(data);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => undefined);
        throw error;
      }
    },
    async truncate(path, size) {
      const handle = await openOpfsHandle(path, false);
      const stream = await handle.createWritable({ keepExistingData: true });
      await stream.truncate(size);
      await stream.close();
    },
    dispose: () => Promise.resolve(),
  };
}

serveNinePRootWorker(webWorkerScope(), async () => {
  const origin = await navigator.storage.getDirectory();
  const root = await origin.getDirectoryHandle(TREE_OPFS_ROOT, { create: true });
  const writer = createInWorkerOpfsWriter();
  const tree = createOpfsTree(root, [TREE_OPFS_ROOT], writer, {
    swapDir: ["private", "stage"],
  });
  const meta = createMirroredMetaStore(createIdbMetaStore());
  return {
    tree,
    meta,
    async dispose() {
      await meta.close();
      await writer.dispose();
    },
  };
});
