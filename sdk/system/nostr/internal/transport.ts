// Remote Nostr transport installed inside an isolated app worker realm (#2703).

import type { NostrAccount } from "../../nostr.ts";

export interface NostrWorkerTransport {
  account(): Promise<NostrAccount>;
}

let transport: NostrWorkerTransport | null = null;

export function setNostrWorkerTransport(next: NostrWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function nostrWorkerTransport(): NostrWorkerTransport | null {
  return transport;
}
