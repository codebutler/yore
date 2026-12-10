// Optional worker-side transport for sdk/system/files/opener.ts (#2703).
// Routes `openEntry` / `openEntryWith` through main's file opener so worker
// apps can launch VFS entries without calling `loadAppModule` directly.

import type { DialogParent } from "../../dialog.ts";
import type { OpenableEntry } from "./file-opener.ts";

export interface FileOpenerWorkerTransport {
  openEntry(entry: OpenableEntry | null | undefined, parent?: DialogParent): Promise<unknown>;
  openEntryWith(
    appId: string,
    entry: OpenableEntry | null | undefined,
    parent?: DialogParent,
  ): Promise<unknown>;
}

let transport: FileOpenerWorkerTransport | null = null;

export function setFileOpenerWorkerTransport(next: FileOpenerWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function fileOpenerWorkerTransport(): FileOpenerWorkerTransport | null {
  return transport;
}
