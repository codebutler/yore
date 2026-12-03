// Writing a Blob through an OPFS synchronous access handle, for the writer
// worker (opfs-write-worker.ts). Kept apart from the worker so it can be
// tested with a fake handle: a real one exists only in a browser worker.
//
// The stream is written in pieces, and a piece can run out of quota after
// earlier ones landed (#2558). An append is all or nothing, as the ByteTree
// contract asks: on failure the file is cut back to its length before the
// append. If that also fails, the error says so (APPEND_NOT_UNDONE) instead
// of reporting the original failure as if nothing was left behind.

import { APPEND_NOT_UNDONE } from "./tree-store.ts";

/** The parts of `FileSystemSyncAccessHandle` the writer uses. */
export interface SyncAccessHandle {
  getSize(): number;
  truncate(size: number): void;
  write(buffer: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Writes `data` through `access` (replacing the file, or appending to it)
 *  and closes the handle, whatever happens. */
export async function writeThrough(
  access: SyncAccessHandle,
  data: Blob,
  append: boolean,
): Promise<void> {
  // Where an append began; unknown until the handle has answered.
  let start: number | null = null;
  try {
    start = append ? access.getSize() : 0;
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
    if (append && start !== null) {
      try {
        access.truncate(start);
        access.flush();
      } catch (undo) {
        const failed = new Error(
          `${describe(error)}; the part already appended could not be taken back (${describe(undo)}), so the file may end with it`,
        );
        failed.name = APPEND_NOT_UNDONE;
        throw failed;
      }
    }
    throw error;
  } finally {
    access.close();
  }
}
