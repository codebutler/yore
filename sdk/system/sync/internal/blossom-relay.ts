// Encrypted Blossom offline blob & manifest relay for folder-sync.
// Blobs and manifest snapshots are encrypted client-side with an AES-GCM-256
// key derived from the share's invite secret before leaving this desktop, so
// public Blossom servers and Nostr relays see only opaque ciphertext.
//
// Pure crypto helpers and the in-memory mock relay load cleanly headless under
// `bun test`; the live Blossom/Nostr adapter imports `sdk/system/nostr` lazily.

import { webFetch } from "../../../platform/web-fetch.ts";
import { sha256Hex } from "./hash.ts";
import { MAX_FILE_BYTES, type BlobRef, type SyncEntry, type VectorClock } from "./protocol.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Wire header for encrypted share payloads ("YSB1"). */
const MAGIC = new Uint8Array([0x59, 0x53, 0x42, 0x31]);
const IV_LEN = 12;
const MIN_CIPHERTEXT_LEN = MAGIC.byteLength + IV_LEN + 16; // magic + iv + 128-bit GCM tag
const MANIFEST_EVENT_KIND = 30078; // NIP-78 application-specific replaceable data

export interface RelayManifestSnapshot {
  v: number;
  shareId: string;
  pubkey: string;
  deviceId?: string;
  hostname: string;
  entries: SyncEntry[];
  vectorClock: VectorClock;
  ts: number;
  writeSig?: string;
  sig: string;
}

export interface BlobRelayAdapter {
  /** Upload encrypted blob bytes; returns content-addressed BlobRef. */
  uploadBlob(bytes: Uint8Array, opts: { shareId: string; roomId: string }): Promise<BlobRef>;
  /** Fetch encrypted blob bytes and verify their SHA-256 matches `ref.cipherHash`. */
  downloadBlob(ref: BlobRef): Promise<Uint8Array>;
  /** Publish an encrypted manifest snapshot for offline peers. */
  publishManifest?(roomId: string, encryptedManifest: Uint8Array): Promise<void>;
  /** Fetch encrypted manifest snapshots previously published for `roomId`. */
  fetchManifests?(roomId: string): Promise<Uint8Array[]>;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    for (const b of slice) {
      bin += String.fromCharCode(b);
    }
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function deriveShareBlobKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error("share secret is required");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`yore-sync-blob-key|${secret}`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptFrame(
  secret: string,
  aad: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const key = await deriveShareBlobKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: toArrayBuffer(enc.encode(aad)),
      },
      key,
      toArrayBuffer(plaintext),
    ),
  );
  const out = new Uint8Array(MAGIC.byteLength + IV_LEN + encrypted.byteLength);
  out.set(MAGIC, 0);
  out.set(iv, MAGIC.byteLength);
  out.set(encrypted, MAGIC.byteLength + IV_LEN);
  return out;
}

async function decryptFrame(secret: string, aad: string, payload: Uint8Array): Promise<Uint8Array> {
  if (payload.byteLength < MIN_CIPHERTEXT_LEN) {
    throw new Error("encrypted payload too short");
  }
  for (let i = 0; i < MAGIC.byteLength; i++) {
    if (payload[i] !== MAGIC[i]) throw new Error("invalid encrypted payload header");
  }
  const key = await deriveShareBlobKey(secret);
  const iv = payload.subarray(MAGIC.byteLength, MAGIC.byteLength + IV_LEN);
  const ciphertext = payload.subarray(MAGIC.byteLength + IV_LEN);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(enc.encode(aad)),
    },
    key,
    toArrayBuffer(ciphertext),
  );
  return new Uint8Array(plain);
}

/** Encrypt plaintext file bytes for upload to a Blossom server. */
export async function encryptShareBlob(
  secret: string,
  roomId: string,
  plaintextHash: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  if (plaintext.byteLength > MAX_FILE_BYTES) {
    throw new Error("file exceeds maximum sync size");
  }
  return encryptFrame(secret, `blob|${roomId}|${plaintextHash}`, plaintext);
}

/** Decrypt ciphertext fetched from a Blossom server and verify integrity. */
export async function decryptShareBlob(
  secret: string,
  roomId: string,
  plaintextHash: string,
  payload: Uint8Array,
): Promise<Uint8Array> {
  const plain = await decryptFrame(secret, `blob|${roomId}|${plaintextHash}`, payload);
  const actual = await sha256Hex(toArrayBuffer(plain));
  if (actual !== plaintextHash) {
    throw new Error("decrypted blob hash mismatch");
  }
  return plain;
}

/** Encrypt a signed manifest snapshot for offline publication on relays. */
export async function encryptShareManifest(
  secret: string,
  roomId: string,
  snapshot: RelayManifestSnapshot,
): Promise<Uint8Array> {
  return encryptFrame(secret, `manifest|${roomId}`, enc.encode(JSON.stringify(snapshot)));
}

/** Decrypt an encrypted manifest snapshot retrieved from relays. */
export async function decryptShareManifest(
  secret: string,
  roomId: string,
  payload: Uint8Array,
): Promise<RelayManifestSnapshot> {
  const plain = await decryptFrame(secret, `manifest|${roomId}`, payload);
  const parsed: unknown = JSON.parse(dec.decode(plain));
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as RelayManifestSnapshot).v !== "number" ||
    typeof (parsed as RelayManifestSnapshot).shareId !== "string" ||
    typeof (parsed as RelayManifestSnapshot).pubkey !== "string" ||
    typeof (parsed as RelayManifestSnapshot).sig !== "string" ||
    !Array.isArray((parsed as RelayManifestSnapshot).entries)
  ) {
    throw new Error("malformed manifest snapshot");
  }
  return parsed as RelayManifestSnapshot;
}

export function relayManifestTag(roomId: string): string {
  return `yore-fsync-${roomId}`;
}

/**
 * In-memory mock Blossom + manifest relay for deterministic unit/integration tests.
 * Verifies ciphertext SHA-256 on download just like the live adapter.
 */
export function createMemoryBlobRelayAdapter(
  origin = "https://mock.blossom.local",
): BlobRelayAdapter & {
  blobs: Map<string, Uint8Array>;
  manifests: Map<string, Uint8Array[]>;
} {
  const blobs = new Map<string, Uint8Array>();
  const manifests = new Map<string, Uint8Array[]>();
  const base = origin.replace(/\/$/, "");
  return {
    blobs,
    manifests,
    async uploadBlob(bytes) {
      const cipherHash = await sha256Hex(toArrayBuffer(bytes));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      blobs.set(cipherHash, copy);
      return {
        url: `${base}/${cipherHash}`,
        cipherHash,
        size: copy.byteLength,
      };
    },
    async downloadBlob(ref) {
      const stored = blobs.get(ref.cipherHash);
      if (!stored) throw new Error(`mock blossom 404: ${ref.cipherHash}`);
      const actual = await sha256Hex(toArrayBuffer(stored));
      if (actual !== ref.cipherHash) {
        throw new Error("blossom ciphertext hash mismatch");
      }
      const copy = new Uint8Array(stored.byteLength);
      copy.set(stored);
      return copy;
    },
    async publishManifest(roomId, encryptedManifest) {
      const list = manifests.get(roomId) ?? [];
      const copy = new Uint8Array(encryptedManifest.byteLength);
      copy.set(encryptedManifest);
      list.push(copy);
      manifests.set(roomId, list);
      await Promise.resolve();
    },
    async fetchManifests(roomId) {
      await Promise.resolve();
      return (manifests.get(roomId) ?? []).map((item) => {
        const copy = new Uint8Array(item.byteLength);
        copy.set(item);
        return copy;
      });
    },
  };
}

/**
 * Live Blossom (BUD-02) + Nostr NIP-78 offline relay adapter backed by
 * `sdk/system/nostr/internal/blossom.ts` and `sdk/system/nostr.ts`.
 */
export function createBlossomRelayAdapter(): BlobRelayAdapter {
  return {
    async uploadBlob(bytes) {
      const { blossomUpload } = await import("../../nostr/internal/blossom.ts");
      const blob = new Blob([toArrayBuffer(bytes)], { type: "application/octet-stream" });
      const res = await blossomUpload(blob, {
        sourceApp: "folder-sync",
        mime: "application/octet-stream",
      });
      return {
        url: res.url,
        cipherHash: res.sha256,
        size: bytes.byteLength,
      };
    },
    async downloadBlob(ref) {
      const res = await webFetch(ref.url);
      if (!res.ok) throw new Error(`Blossom download ${String(res.status)}`);
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength > MAX_FILE_BYTES + 1024) {
        throw new Error("Blossom blob exceeds size limit");
      }
      const actual = await sha256Hex(bytes);
      if (actual !== ref.cipherHash) {
        throw new Error("Blossom ciphertext hash mismatch");
      }
      return bytes;
    },
    async publishManifest(roomId, encryptedManifest) {
      const { publish } = await import("../../nostr.ts");
      const tag = relayManifestTag(roomId);
      await publish({
        kind: MANIFEST_EVENT_KIND,
        content: bytesToBase64(encryptedManifest),
        tags: [
          ["d", tag],
          ["t", tag],
        ],
      });
    },
    async fetchManifests(roomId) {
      const { query } = await import("../../nostr.ts");
      const tag = relayManifestTag(roomId);
      const notes = await query([
        {
          kinds: [MANIFEST_EVENT_KIND],
          hashtags: [tag],
          limit: 32,
        },
      ]);
      // Sort oldest-to-newest so newer manifests apply cleanly in order.
      const sorted = [...notes].sort((a, b) => a.createdAt - b.createdAt);
      const out: Uint8Array[] = [];
      for (const note of sorted) {
        if (!note.content) continue;
        try {
          out.push(base64ToBytes(note.content));
        } catch {
          /* skip malformed event */
        }
      }
      return out;
    },
  };
}

let activeAdapter: BlobRelayAdapter | null = null;

/** Install a custom (e.g. mock) Blossom relay adapter, or pass null to restore the default. */
export function setBlobRelayAdapter(adapter: BlobRelayAdapter | null): () => void {
  const prev = activeAdapter;
  activeAdapter = adapter;
  return () => {
    if (activeAdapter === adapter) activeAdapter = prev;
  };
}

/** Returns the active Blossom relay adapter (defaulting to the live BUD-02 + NIP-78 adapter). */
export function getBlobRelayAdapter(): BlobRelayAdapter {
  return (activeAdapter ??= createBlossomRelayAdapter());
}
