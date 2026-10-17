import { programDatabase } from "../../sdk/system/database.ts";

// Wire's partial-download state, in the `wire` program database (every
// host): one store, `partials`, keyed by `reqId`. Each row holds enough to
// resume an interrupted download from its byte offset: peer pubkey, source
// path, expected hash, file size, the bytes received so far, and the
// natural file name + intended save path. The bytes are stored as bytes (a
// Blob is not storable on every host) and handed back as a Blob.

export interface WirePartialRecord {
  reqId: string;
  peerPubkey: string;
  peerScreenName: string;
  sourcePath: string;
  name: string;
  hash: string;
  expectedSize: number;
  receivedBytes: number;
  blob: Blob;
  updatedAt: number;
}

/** A partial as stored: the received bytes rather than a Blob. */
type StoredPartial = Omit<WirePartialRecord, "blob"> & { blob: Uint8Array };

const db = programDatabase("wire");

function revive(stored: StoredPartial): WirePartialRecord {
  return { ...stored, blob: new Blob([stored.blob.slice()]) };
}

export async function put(record: WirePartialRecord): Promise<void> {
  const stored: StoredPartial = {
    ...record,
    blob: new Uint8Array(await record.blob.arrayBuffer()),
  };
  await db.put("partials", record.reqId, stored);
}

export async function get(reqId: string): Promise<WirePartialRecord | null> {
  const stored = await db.get<StoredPartial>("partials", reqId);
  return stored ? revive(stored) : null;
}

export async function remove(reqId: string): Promise<void> {
  await db.delete("partials", reqId);
}

export async function all(): Promise<WirePartialRecord[]> {
  return (await db.entries<StoredPartial>("partials")).map(([, stored]) => revive(stored));
}
