// Writes OPFS files through synchronous access handles: in place, with no
// copy of the existing bytes (a main-thread `createWritable` with
// keepExistingData copies the whole file to append — 976 ms to add 4 KiB to
// a 300 MB file in Chrome 158). The byte tree serializes its writes, so one
// handle is open at a time.

import type { OpfsWriteReply, OpfsWriteRequest } from "./opfs-write-protocol.ts";

interface SyncAccessHandle {
  getSize(): number;
  truncate(size: number): void;
  write(buffer: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
}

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
  const access = await open(path, true);
  const start = append ? access.getSize() : 0;
  try {
    let at = start;
    if (!append) access.truncate(0);
    const reader = data.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.length) {
        const written = access.write(value.subarray(offset), { at: at + offset });
        if (written <= 0) throw new Error("OPFS write made no progress");
        offset += written;
      }
      at += value.length;
    }
    access.flush();
  } catch (error) {
    // An append is all or nothing: the stream is written in pieces, and a
    // piece can run out of quota after earlier ones landed (#2558).
    if (append) {
      try {
        access.truncate(start);
        access.flush();
      } catch {
        // The original error says what went wrong.
      }
    }
    throw error;
  } finally {
    access.close();
  }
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
