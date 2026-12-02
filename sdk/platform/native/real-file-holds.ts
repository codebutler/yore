// Holding a real file on Bun (#2558): the same open as real-files.ts's
// `openHeld` (read-only, non-blocking, kept only when the descriptor is a
// regular file), but on Bun's thread pool, so a slow volume never stalls the
// JavaScript thread.
//
// Bun only: scriptc's `node:fs/promises` `open` takes no numeric flags, so a
// Bun host injects this into bunRealFileOperations rather than that module
// importing it.
import { constants, open } from "node:fs/promises";
import type { HeldDescriptor } from "./real-files.ts";

export async function bunOpenHeld(path: string): Promise<HeldDescriptor | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  const regular = await handle.stat().then(
    (info) => info.isFile(),
    () => false,
  );
  if (!regular) {
    await handle.close().catch(() => undefined);
    return null;
  }
  return {
    fd: handle.fd,
    close: () => {
      void handle.close().catch(() => undefined);
    },
  };
}
