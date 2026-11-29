// Chunked binary transfer helpers for folder-sync (Wire-style framing).

import { CHUNK_SIZE, MAX_FILE_BYTES, PROTOCOL_VERSION, type ChunkMeta } from "./protocol.ts";
import { sha256Hex } from "./hash.ts";

export type SendChunkFn = (bytes: Uint8Array, meta: ChunkMeta, peerId: string) => unknown;

export async function sendFileChunks(opts: {
  shareId: string;
  reqId: string;
  path: string;
  hash: string;
  bytes: Uint8Array;
  peerId: string;
  send: SendChunkFn;
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}): Promise<void> {
  const { shareId, reqId, path, hash, bytes, peerId, send, onProgress, shouldCancel } = opts;
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error(`file too large (${String(bytes.byteLength)} > ${String(MAX_FILE_BYTES)})`);
  }
  const total = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_SIZE) || 1);
  if (bytes.byteLength === 0) {
    await send(
      new Uint8Array(0),
      {
        v: PROTOCOL_VERSION,
        reqId,
        shareId,
        path,
        hash,
        seq: 0,
        total: 1,
        done: true,
        size: 0,
      },
      peerId,
    );
    onProgress?.(0, 0);
    return;
  }
  for (let seq = 0; seq < total; seq++) {
    if (shouldCancel?.()) throw new Error("cancelled");
    const start = seq * CHUNK_SIZE;
    const slice = bytes.subarray(start, Math.min(start + CHUNK_SIZE, bytes.byteLength));
    await send(
      slice,
      {
        v: PROTOCOL_VERSION,
        reqId,
        shareId,
        path,
        hash,
        seq,
        total,
        done: seq === total - 1,
        size: bytes.byteLength,
      },
      peerId,
    );
    onProgress?.(Math.min(bytes.byteLength, start + slice.byteLength), bytes.byteLength);
  }
}

export class ChunkAssembler {
  private chunks = new Map<number, Uint8Array>();
  private total = 0;
  private size = 0;
  private hash = "";
  private path = "";

  accept(
    bytes: Uint8Array | null,
    meta: ChunkMeta | null | undefined,
  ): { done: boolean; complete?: Uint8Array } {
    if (!meta || meta.v !== PROTOCOL_VERSION) return { done: false };
    if (!this.total) {
      this.total = meta.total;
      this.size = meta.size;
      this.hash = meta.hash;
      this.path = meta.path;
    }
    if (bytes && bytes.byteLength) this.chunks.set(meta.seq, bytes);
    else if (meta.size === 0) this.chunks.set(meta.seq, new Uint8Array(0));

    if (!meta.done && this.chunks.size < this.total) return { done: false };

    // Assemble in order.
    const parts: Uint8Array[] = [];
    let len = 0;
    for (let i = 0; i < this.total; i++) {
      const c = this.chunks.get(i);
      if (!c) return { done: false };
      parts.push(c);
      len += c.byteLength;
    }
    const out = new Uint8Array(len);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.byteLength;
    }
    return { done: true, complete: out };
  }

  expectedHash(): string {
    return this.hash;
  }

  expectedPath(): string {
    return this.path;
  }

  expectedSize(): number {
    return this.size;
  }
}

export async function verifyAssembled(bytes: Uint8Array, expectedHash: string): Promise<boolean> {
  if (!expectedHash) return bytes.byteLength === 0;
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const h = await sha256Hex(ab);
  return h === expectedHash;
}
