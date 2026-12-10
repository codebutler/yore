// Wire protocol for folder-sync. Per-share Trystero rooms; action names
// fit the 12-byte limit. Leaf-safe constants + types (no DOM / network).

export const APP_ID = "yore-fsync";
export const PROTOCOL_VERSION = 2;

export const ACT_HELLO = "hello";
export const ACT_MAN_GET = "manGet";
export const ACT_MAN_PUT = "manPut";
export const ACT_NEED = "need";
export const ACT_CHUNK = "chunk";
export const ACT_CHG = "chg";
export const ACT_ACK = "ack";

export const CHUNK_SIZE = 64 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const REQ_TIMEOUT_MS = 15_000;
export const HEARTBEAT_MS = 20_000;
export const LOCAL_DEBOUNCE_MS = 300;
export const UPLOAD_SLOTS = 2;
export const DOWNLOAD_SLOTS = 2;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const SCHEME = "sync";

export type SyncEntryType = "file" | "folder";

export interface SyncEntry {
  path: string;
  type: SyncEntryType;
  size: number;
  mtime: number;
  hash: string;
  deleted?: boolean;
  /** Wall-clock ms when the tombstone was created (used for tombstone TTL GC). */
  deletedAt?: number;
  peer: string;
  seq: number;
}

export type VectorClock = Record<string, number>;

// Payload shareId is the invite-derived roomId, shared by every member.
// ShareRecord.id is a local storage/session key and never goes on the wire.

export interface HelloPayload {
  v: number;
  pubkey: string;
  shareId: string;
  hostname: string;
  vectorClock: VectorClock;
  ts: number;
  sig: string;
}

export interface ManGetPayload {
  v: number;
  reqId: string;
  shareId: string;
  since?: VectorClock;
}

export interface ManPutPayload {
  v: number;
  reqId: string;
  shareId: string;
  entries: SyncEntry[];
}

export interface NeedPayload {
  v: number;
  reqId: string;
  shareId: string;
  path: string;
  hash: string;
  /** Optional chunk-aligned byte offset to resume an interrupted transfer. */
  offset?: number;
}

export interface ChunkMeta {
  v: number;
  reqId: string;
  shareId: string;
  path: string;
  hash: string;
  seq: number;
  total: number;
  done: boolean;
  size: number;
}

export interface ChgPayload {
  v: number;
  shareId: string;
  pubkey: string;
  entries: SyncEntry[];
  vectorClock: VectorClock;
  sig: string;
}

export interface AckPayload {
  v: number;
  shareId: string;
  pubkey: string;
  vectorClock: VectorClock;
}

export function roomNameForShare(roomId: string): string {
  // Trystero room ids can be long; keep a stable prefix + roomId.
  return `yore-fsync-${roomId}`;
}

export function newReqId(): string {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newShareId(): string {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
