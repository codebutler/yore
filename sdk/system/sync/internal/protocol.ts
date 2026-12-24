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

// Same-account device roster actions (private room derived from account private key).
export const ACT_DEV_HELLO = "devHello";
export const ACT_PAIR_REQ = "pairReq";
export const ACT_PAIR_PUT = "pairPut";

export const CHUNK_SIZE = 64 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const REQ_TIMEOUT_MS = 15_000;
export const HEARTBEAT_MS = 20_000;
export const LOCAL_DEBOUNCE_MS = 300;
/** A file that is not there is looked for again after this long, and only
 *  then taken for deleted. */
export const DELETION_CONFIRM_MS = 10_000;
/** How often it is looked whether a full disk has room again. */
export const ROOM_CHECK_MS = 60_000;
/** A share that stopped looks again by itself, first after this long. */
export const STOPPED_RETRY_MS = 15_000;
export const STOPPED_RETRY_MAX_MS = 5 * 60_000;
/** Deletions that are not told to anybody before the user was asked: this
 *  many files, when they are also this part of the folder. */
export const MANY_DELETIONS = 20;
export const MANY_DELETIONS_PART = 0.5;
/** Deletions by one computer whose Yore does not ask are counted together this
 *  long: little by little is many too. */
export const HASTY_COUNT_MS = 60 * 60_000;
/** A file such a computer made and deleted again within this time is no loss:
 *  programs make files for a moment. */
export const SHORT_LIVED_MS = 5 * 60_000;
/** How many versions `SyncEntry.past` names. */
export const PAST_MAX = 16;
export const UPLOAD_SLOTS = 2;
export const DOWNLOAD_SLOTS = 2;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const SCHEME = "sync";

export type SyncEntryType = "file" | "folder";
export type ShareRole = "read-write" | "read-only";

/** Pointer to an AES-GCM-encrypted blob stored on an offline Blossom relay. */
export interface BlobRef {
  /** Content-addressed HTTPS URL of the encrypted blob. */
  url: string;
  /** Hex SHA-256 of the encrypted blob bytes (Blossom content hash). */
  cipherHash: string;
  /** Encrypted byte length. */
  size: number;
}

export interface SyncEntry {
  path: string;
  type: SyncEntryType;
  size: number;
  mtime: number;
  hash: string;
  deleted?: boolean;
  /** Wall-clock ms when the tombstone was created (used for tombstone TTL GC). */
  deletedAt?: number;
  /** Optional encrypted offline relay pointer for Blossom fallback. */
  blobRef?: BlobRef;
  /** How often this path was changed, by anybody. Absent: a Yore that does
   *  not count made it. */
  rev?: number;
  /** The versions this one took the place of, the newest first (`versionOf`,
   *  merge.ts): how a desktop tells a newer file from one changed apart. */
  past?: string[];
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
  /** Per-device identifier distinguishing multiple devices under one account. */
  deviceId?: string;
  /** Peer's declared share role (enforced cryptographically via writeSig when writePubkey is present). */
  role?: ShareRole;
  /** Signature by the share's write capability key proving read-write authorization. */
  writeSig?: string;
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
  /** Per-device identifier distinguishing multiple devices under one account. */
  deviceId?: string;
  /** Signature by the share's write capability key proving read-write authorization. */
  writeSig?: string;
}

export interface AckPayload {
  v: number;
  shareId: string;
  pubkey: string;
  vectorClock: VectorClock;
  deviceId?: string;
}

export interface DeviceShareSummary {
  roomId: string;
  name: string;
  role: ShareRole;
}

export interface DeviceHelloPayload {
  v: number;
  pubkey: string;
  deviceId: string;
  hostname: string;
  shares: DeviceShareSummary[];
  ts: number;
  sig: string;
}

export interface PairReqPayload {
  v: number;
  reqId: string;
  pubkey: string;
  deviceId: string;
  targetDeviceId: string;
  roomId: string;
  ts: number;
  sig: string;
}

export interface PairPutPayload {
  v: number;
  reqId: string;
  pubkey: string;
  deviceId: string;
  roomId: string;
  name: string;
  inviteUrl: string;
  ts: number;
  sig: string;
}

export function roomNameForShare(roomId: string): string {
  // Trystero room ids can be long; keep a stable prefix + roomId.
  return `yore-fsync-${roomId}`;
}

export function roomNameForAccount(accountRoomId: string): string {
  return `yore-fsync-acct-${accountRoomId}`;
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
