// Writes OPFS files through synchronous access handles: in place, with no
// copy of the existing bytes (a main-thread `createWritable` with
// keepExistingData copies the whole file to append — 976 ms to add 4 KiB to
// a 300 MB file in Chrome 158). The byte tree serializes its writes, so one
// handle is open at a time.

import type { OpfsWriteReply, OpfsWriteRequest } from "./opfs-write-protocol.ts";
import { writeThrough, type SyncAccessHandle } from "./opfs-sync-write.ts";

type SyncFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>;
};

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<OpfsWriteRequest>) => unknown) | null;
  postMessage(message: OpfsWriteReply): void;
};

async function fileHandle(path: readonly string[], create: boolean): Promise<SyncFileHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const segment of path.slice(0, -1)) dir = await dir.getDirectoryHandle(segment);
  const name = path.at(-1);
  if (name === undefined) throw new TypeError("An OPFS write needs a file path");
  return dir.getFileHandle(name, { create });
}

async function open(path: readonly string[], create: boolean): Promise<SyncAccessHandle> {
  const handle = await fileHandle(path, create);
  if (!handle.createSyncAccessHandle) throw new TypeError("Sync access handles are unavailable");
  return handle.createSyncAccessHandle();
}

async function write(path: readonly string[], data: Blob, append: boolean) {
  await writeThrough(await open(path, true), data, append);
}

async function truncate(path: readonly string[], size: number) {
  const access = await open(path, false);
  try {
    access.truncate(size);
    access.flush();
  } finally {
    access.close();
  }
}

scope.onmessage = async ({ data }) => {
  try {
    if (data.op === "probe") {
      const proto = (globalThis as { FileSystemFileHandle?: { prototype: object } })
        .FileSystemFileHandle?.prototype;
      scope.postMessage({
        id: data.id,
        ok: true,
        syncHandles: !!proto && "createSyncAccessHandle" in proto,
      });
      return;
    }
    if (data.op === "write") await write(data.path, data.data, data.append);
    else await truncate(data.path, data.size);
    scope.postMessage({ id: data.id, ok: true });
  } catch (error) {
    scope.postMessage({
      id: data.id,
      ok: false,
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
