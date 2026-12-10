// Optional worker-side transport for sdk/system/presence.ts (#2703).
// When bound inside an app worker, synchronous roster reads answer from the
// bridged `buddies` BusProperty without touching main-only lobby state.

import type { RosterEntry } from "./roster.ts";

export interface PresenceWorkerTransport {
  getRoster(): RosterEntry[];
  getByPubkey(pubkey: string): RosterEntry | null;
  findPeerByPubkey(pubkey: string): string | null;
  getRecord(peerId: string): RosterEntry | null;
  recordsForPeer(peerId: string): RosterEntry[];
}

let transport: PresenceWorkerTransport | null = null;

export function setPresenceWorkerTransport(next: PresenceWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function presenceWorkerTransport(): PresenceWorkerTransport | null {
  return transport;
}
