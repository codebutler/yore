// Remote Neighbors identity/sharing transport installed inside an isolated app
// worker realm (#2703).

import type { NetFsIdentity } from "../identity.ts";

export interface NeighborsWorkerTransport {
  getIdentity(): Promise<NetFsIdentity>;
  setHostname(name: string): Promise<NetFsIdentity>;
  getSharedPaths(): Promise<string[]>;
  setSharedPaths(paths: string[] | null): Promise<string[]>;
  getSharingEnabled(): Promise<boolean>;
  setSharingEnabled(enabled: boolean): Promise<boolean>;
}

let transport: NeighborsWorkerTransport | null = null;

export function setNeighborsWorkerTransport(next: NeighborsWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function neighborsWorkerTransport(): NeighborsWorkerTransport | null {
  return transport;
}
