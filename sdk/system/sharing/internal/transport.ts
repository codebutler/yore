// Remote Sharing transport installed inside an isolated app worker realm (#2703).

import type { ShareAnswer } from "../../sharing.ts";

export interface SharingWorkerTransport {
  computerName(): Promise<string>;
  setComputerName(name: string): Promise<"saved" | "empty">;
  setFileSharing(on: boolean): Promise<void>;
  shareFolder(path: string): Promise<ShareAnswer>;
  unshareFolder(path: string): Promise<void>;
  setWebServing(on: boolean): Promise<void>;
  setShellServing(on: boolean): Promise<void>;
}

let transport: SharingWorkerTransport | null = null;

export function setSharingWorkerTransport(next: SharingWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function sharingWorkerTransport(): SharingWorkerTransport | null {
  return transport;
}
