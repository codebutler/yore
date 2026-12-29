// Remote Sync transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and sync.ts accesses the local
// sync store/engine directly; inside a worker it forwards sync operations to
// main over the worker RPC channel.

import type {
  SyncCaller,
  SyncDevice,
  SyncInviteOptions,
  SyncOptions,
  SyncShare,
} from "../../sync.ts";
import type { PathSyncState } from "./status.ts";

export interface SyncWorkerTransport {
  shares(): Promise<SyncShare[]>;
  createShare(name: string, options?: SyncOptions): Promise<SyncShare>;
  joinShare(invite: string, options?: SyncOptions): Promise<SyncShare>;
  invite(id: string, options?: SyncInviteOptions): Promise<string>;
  leaveShare(id: string, options?: SyncCaller): Promise<void>;
  setSharePaused(id: string, paused: boolean): Promise<void>;
  answer(id: string, question: string, answer: string): Promise<void>;
  moveShare(id: string, folder: string): Promise<void>;
  setShareOfflineRelay(id: string, enabled: boolean): Promise<void>;
  devices(): Promise<SyncDevice[]>;
  joinFromDevice(deviceId: string, roomId: string, options?: SyncOptions): Promise<SyncShare>;
  pathState(path: string): PathSyncState;
}

let transport: SyncWorkerTransport | null = null;

/** Install the remote sync transport for an app worker realm. */
export function setSyncWorkerTransport(next: SyncWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote sync transport, or null on the main thread. */
export function syncWorkerTransport(): SyncWorkerTransport | null {
  return transport;
}
