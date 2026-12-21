// Browser module worker hosting the 9P2000.L Linux root server directly next
// to OPFS (`yorefs/`) and the mirrored `yore-files` IndexedDB metadata store.

import { TREE_OPFS_ROOT } from "../../../platform/browser-home-paths.ts";
import { webWorkerScope } from "../../../platform/web-worker.ts";
import { createIdbMetaStore } from "../../../system/files/internal/backends/idb-meta-store.ts";
import { createMirroredMetaStore } from "../../../system/files/internal/backends/mirrored-meta-store.ts";
import type { SyncAccessHandle } from "../../../system/files/internal/backends/opfs-sync-write.ts";
import {
  createOpfsTree,
  type OpfsWriter,
} from "../../../system/files/internal/backends/opfs-tree.ts";
import { serveNinePRootWorker } from "./ninep-root-worker-runtime.ts";

type SyncFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>;
};

function isStaleHandleError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "NotFoundError" || name === "InvalidStateError";
}

function createOpfsHandleOpener(rootDir: FileSystemDirectoryHandle, rootPrefix: readonly string[]) {
  const dirCache = new Map<string, FileSystemDirectoryHandle>();

  function clearCache(): void {
    dirCache.clear();
  }

  async function resolveDir(
    dirSegs: readonly string[],
    create: boolean,
  ): Promise<FileSystemDirectoryHandle> {
    const key = dirSegs.join("/");
    const cached = dirCache.get(key);
    if (cached) return cached;

    let startIdx = 0;
    let cur: FileSystemDirectoryHandle;
    if (
      rootPrefix.length > 0 &&
      dirSegs.length >= rootPrefix.length &&
      rootPrefix.every((seg, i) => dirSegs[i] === seg)
    ) {
      cur = rootDir;
      startIdx = rootPrefix.length;
    } else {
      cur = await navigator.storage.getDirectory();
    }

    // Walk back from the deepest cached ancestor to avoid redundant IPCs.
    for (let i = dirSegs.length - 1; i >= startIdx; i--) {
      const ancestorKey = dirSegs.slice(0, i).join("/");
      const ancestor = dirCache.get(ancestorKey);
      if (ancestor) {
        cur = ancestor;
        startIdx = i;
        break;
      }
    }

    for (let i = startIdx; i < dirSegs.length; i++) {
      const seg = dirSegs[i];
      if (seg === undefined) continue;
      cur = await cur.getDirectoryHandle(seg, { create });
      dirCache.set(dirSegs.slice(0, i + 1).join("/"), cur);
    }
    dirCache.set(key, cur);
    return cur;
  }

  async function open(path: readonly string[], create: boolean): Promise<SyncFileHandle> {
    const name = path.at(-1);
    if (name === undefined) throw new TypeError("OPFS path is empty");
    const dirSegs = path.slice(0, -1);
    try {
      const dir = await resolveDir(dirSegs, create);
      return await dir.getFileHandle(name, { create });
    } catch (error) {
      if (!isStaleHandleError(error) || dirCache.size === 0) throw error;
      // A cached directory handle may have been unlinked/recreated (e.g. reset/rename).
      clearCache();
      const dir = await resolveDir(dirSegs, create);
      return await dir.getFileHandle(name, { create });
    }
  }

  return { open, clearCache };
}

async function writeSyncNoFsync(
  access: SyncAccessHandle,
  data: Blob,
  append: boolean,
): Promise<void> {
  let start: number | null = null;
  try {
    start = append ? access.getSize() : 0;
    let at = start;
    if (!append) access.truncate(0);
    if (data.size > 0) {
      const buf = new Uint8Array(await data.arrayBuffer());
      let offset = 0;
      while (offset < buf.byteLength) {
        const written = access.write(buf.subarray(offset), { at: at + offset });
        if (written <= 0) throw new Error("OPFS write made no progress");
        offset += written;
      }
    }
  } catch (error) {
    if (append && start !== null) {
      try {
        access.truncate(start);
      } catch {
        /* ignore rollback failure */
      }
    }
    throw error;
  } finally {
    access.close();
  }
}

/** Direct in-worker OPFS writer using synchronous access handles when available,
 *  falling back to createWritable(). Avoids spawning a nested writer worker,
 *  caches directory handles to eliminate repeated root-to-leaf IPC walks, and
 *  omits per-write F_FULLFSYNC barriers during ordinary POSIX writes. */
function createInWorkerOpfsWriter(
  rootDir: FileSystemDirectoryHandle,
  rootPrefix: readonly string[],
): OpfsWriter {
  const opener = createOpfsHandleOpener(rootDir, rootPrefix);
  const proto = (globalThis as { FileSystemFileHandle?: { prototype?: object } })
    .FileSystemFileHandle?.prototype;
  const hasSync = Boolean(proto && "createSyncAccessHandle" in proto);

  if (hasSync) {
    return {
      kind: "sync-handle",
      async write(path, data, append) {
        const handle = await opener.open(path, true);
        if (!append && data.size === 0) {
          // Newly created empty placeholders (createFile, symlink, mknod) are
          // already 0 bytes; skip opening an exclusive SyncAccessHandle.
          const existing = await handle.getFile();
          if (existing.size === 0) return;
        }
        if (!handle.createSyncAccessHandle) {
          throw new TypeError("Sync access handles are unavailable");
        }
        await writeSyncNoFsync(await handle.createSyncAccessHandle(), data, append);
      },
      async truncate(path, size) {
        const handle = await opener.open(path, false);
        if (!handle.createSyncAccessHandle) {
          throw new TypeError("Sync access handles are unavailable");
        }
        const access = await handle.createSyncAccessHandle();
        try {
          access.truncate(size);
        } finally {
          access.close();
        }
      },
      dispose: () => {
        opener.clearCache();
        return Promise.resolve();
      },
    };
  }

  return {
    kind: "writable",
    async write(path, data, append) {
      const handle = await opener.open(path, true);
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
      const handle = await opener.open(path, false);
      const stream = await handle.createWritable({ keepExistingData: true });
      await stream.truncate(size);
      await stream.close();
    },
    dispose: () => {
      opener.clearCache();
      return Promise.resolve();
    },
  };
}

serveNinePRootWorker(webWorkerScope(), async () => {
  const origin = await navigator.storage.getDirectory();
  const root = await origin.getDirectoryHandle(TREE_OPFS_ROOT, { create: true });
  const writer = createInWorkerOpfsWriter(root, [TREE_OPFS_ROOT]);
  const useDirectSync = writer.kind === "sync-handle";
  const tree = createOpfsTree(
    root,
    [TREE_OPFS_ROOT],
    writer,
    useDirectSync ? { supportsCreateWritable: false } : { swapDir: ["private", "stage"] as const },
  );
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
