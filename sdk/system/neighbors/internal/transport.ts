// Remote Neighbors identity/sharing transport installed inside an isolated app
// worker realm (#2703).

import type { NetFsIdentity } from "../identity.ts";
import type { NeighborMountOutcome } from "./sources.ts";
import type { NeighborActionOptions } from "./service.ts";

export interface NeighborsWorkerTransport {
  getIdentity(): Promise<NetFsIdentity>;
  setHostname(name: string): Promise<NetFsIdentity>;
  getSharedPaths(): Promise<string[]>;
  setSharedPaths(paths: string[] | null): Promise<string[]>;
  getSharingEnabled(): Promise<boolean>;
  setSharingEnabled(enabled: boolean): Promise<boolean>;
  mountVolume(path: string, opts?: NeighborActionOptions): Promise<NeighborMountOutcome>;
  unmountVolume(path: string, opts?: { holder?: string }): Promise<void>;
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
