// Chunked binary transfer helpers for folder-sync (Wire-style framing).
// Leaf-safe (no VFS / DOM imports): streaming downloads take a FileWriter-shaped sink.

import { CHUNK_SIZE, MAX_FILE_BYTES, PROTOCOL_VERSION, type ChunkMeta } from "./protocol.ts";
import { sha256Blob, sha256Hex } from "./hash.ts";

export type SendChunkFn = (bytes: Uint8Array, meta: ChunkMeta, peerId: string) => unknown;

/** Minimal streaming sink satisfied structurally by `FileWriter` from `vfs.openWrite`. */
export interface ChunkStreamWriter {
  readonly size: number;
  write(data: BufferSource | Blob): Promise<void>;
  truncate(size: number): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface StreamingReceiverOptions {
  writer: ChunkStreamWriter;
  expectedHash: string;
  expectedPath: string;
  expectedSize: number;
  chunkSize?: number;
  /** Maximum out-of-order future chunks buffered in memory (default 16 = 1 MiB). */
  maxPendingChunks?: number;
}

export interface ChunkAcceptResult {
  done: boolean;
  bytesWritten: number;
  bytesTotal: number;
}

const DEFAULT_MAX_PENDING_CHUNKS = 16;

export async function sendFileChunks(opts: {
  shareId: string;
  reqId: string;
  path: string;
  hash: string;
  bytes: Uint8Array | Blob;
  peerId: string;
  send: SendChunkFn;
  offset?: number;
  chunkSize?: number;
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}): Promise<void> {
  const { shareId, reqId, path, hash, bytes, peerId, send, onProgress, shouldCancel } = opts;
  const chunkSize = opts.chunkSize ?? CHUNK_SIZE;
  const byteLength = bytes instanceof Blob ? bytes.size : bytes.byteLength;
  if (byteLength > MAX_FILE_BYTES) {
    throw new Error(`file too large (${String(byteLength)} > ${String(MAX_FILE_BYTES)})`);
  }
  const total = Math.max(1, Math.ceil(byteLength / chunkSize) || 1);
  if (byteLength === 0) {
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
  const rawOffset = opts.offset ?? 0;
  const startSeq = rawOffset > 0 && rawOffset < byteLength ? Math.floor(rawOffset / chunkSize) : 0;

  for (let seq = startSeq; seq < total; seq++) {
    if (shouldCancel?.()) throw new Error("cancelled");
    const start = seq * chunkSize;
    const end = Math.min(start + chunkSize, byteLength);
    const slice =
      bytes instanceof Blob
        ? new Uint8Array(await bytes.slice(start, end).arrayBuffer())
        : bytes.subarray(start, end);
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
        size: byteLength,
      },
      peerId,
    );
    onProgress?.(end, byteLength);
  }
}

/**
 * Streams incoming sync chunks directly to a durable `ChunkStreamWriter`
 * (`vfs.openWrite`) instead of buffering the entire file in memory.
 * Supports resuming from persisted chunk boundaries across disconnects/reloads
 * and bounded out-of-order chunk reassembly.
 */
export class StreamingChunkReceiver {
  private readonly writer: ChunkStreamWriter;
  private readonly hash: string;
  private readonly path: string;
  private readonly size: number;
  private readonly chunkSize: number;
  private readonly maxPending: number;
  private readonly total: number;
  private readonly pending = new Map<number, Uint8Array>();
  private nextSeq = 0;
  private written = 0;
  private prepared = false;
  private closed = false;
  private aborted = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(opts: StreamingReceiverOptions) {
    if (opts.expectedSize < 0 || opts.expectedSize > MAX_FILE_BYTES) {
      throw new Error(`invalid expected size (${String(opts.expectedSize)})`);
    }
    this.writer = opts.writer;
    this.hash = opts.expectedHash;
    this.path = opts.expectedPath;
    this.size = opts.expectedSize;
    this.chunkSize = opts.chunkSize ?? CHUNK_SIZE;
    this.maxPending = opts.maxPendingChunks ?? DEFAULT_MAX_PENDING_CHUNKS;
    this.total = Math.max(1, Math.ceil(this.size / this.chunkSize) || 1);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Aligns an existing staged file (if opened with `{ append: true }`) to a safe
   * chunk boundary and returns the byte offset to request from the peer.
   * Returns `expectedSize` when all bytes are already staged on disk.
   */
  prepare(): Promise<number> {
    return this.enqueue(async () => {
      if (this.prepared) return this.written;
      this.prepared = true;
      const existing = Math.max(0, this.writer.size || 0);
      if (this.size === 0) {
        if (existing > 0) await this.writer.truncate(0);
        this.nextSeq = 0;
        this.written = 0;
        return 0;
      }
      if (existing > this.size) {
        await this.writer.truncate(0);
        this.nextSeq = 0;
        this.written = 0;
        return 0;
      }
      if (existing === this.size) {
        this.nextSeq = this.total;
        this.written = this.size;
        return this.size;
      }
      const aligned = Math.floor(existing / this.chunkSize) * this.chunkSize;
      if (existing !== aligned) {
        await this.writer.truncate(aligned);
      }
      this.nextSeq = aligned / this.chunkSize;
      this.written = aligned;
      return aligned;
    });
  }

  /** Truncates staged bytes back to 0 so a transfer can restart from offset 0. */
  reset(): Promise<void> {
    return this.enqueue(async () => {
      this.pending.clear();
      if (this.writer.size > 0) await this.writer.truncate(0);
      this.nextSeq = 0;
      this.written = 0;
      this.prepared = true;
    });
  }

  accept(bytes: Uint8Array | null, meta: ChunkMeta | null | undefined): Promise<ChunkAcceptResult> {
    return this.enqueue(async () => {
      if (this.aborted || this.closed) {
        return {
          done: this.closed && this.nextSeq >= this.total,
          bytesWritten: this.written,
          bytesTotal: this.size,
        };
      }
      if (!this.prepared) {
        // Callers that skip prepare() start from the writer's current aligned position.
        const existing = Math.max(0, this.writer.size || 0);
        const aligned =
          existing <= this.size ? Math.floor(existing / this.chunkSize) * this.chunkSize : 0;
        if (existing !== aligned) await this.writer.truncate(aligned);
        this.nextSeq = this.size === 0 ? 0 : aligned / this.chunkSize;
        this.written = aligned;
        this.prepared = true;
      }

      if (!meta || meta.v !== PROTOCOL_VERSION) {
        return { done: false, bytesWritten: this.written, bytesTotal: this.size };
      }
      if (meta.size > MAX_FILE_BYTES || meta.size !== this.size || meta.hash !== this.hash) {
        throw new Error(`chunk metadata mismatch for ${this.path}`);
      }
      if (!Number.isInteger(meta.seq) || meta.seq < 0 || meta.seq >= this.total) {
        return { done: false, bytesWritten: this.written, bytesTotal: this.size };
      }

      // Already written (duplicate or peer ignored resume offset) — ignore safely.
      if (meta.seq < this.nextSeq) {
        return { done: false, bytesWritten: this.written, bytesTotal: this.size };
      }

      const payload = bytes ?? new Uint8Array(0);
      if (this.size === 0) {
        if (meta.seq !== 0 || payload.byteLength !== 0) {
          throw new Error(`unexpected payload for empty file ${this.path}`);
        }
        this.nextSeq = 1;
        this.written = 0;
        this.closed = true;
        await this.writer.close();
        return { done: true, bytesWritten: 0, bytesTotal: 0 };
      }

      if (meta.seq > this.nextSeq) {
        if (!this.pending.has(meta.seq)) {
          if (this.pending.size >= this.maxPending) {
            throw new Error(`reorder buffer full for ${this.path}`);
          }
          // Copy slice if backed by a larger reusable buffer.
          this.pending.set(meta.seq, new Uint8Array(payload));
        }
        return { done: false, bytesWritten: this.written, bytesTotal: this.size };
      }

      // In-order chunk: stream immediately and drain any contiguous buffered chunks.
      await this.writeChunk(payload);
      while (this.pending.has(this.nextSeq)) {
        const queued = this.pending.get(this.nextSeq);
        this.pending.delete(this.nextSeq);
        if (queued) await this.writeChunk(queued);
      }

      if (this.nextSeq >= this.total) {
        if (this.written !== this.size) {
          throw new Error(
            `size mismatch for ${this.path}: got ${String(this.written)}, expected ${String(this.size)}`,
          );
        }
        this.closed = true;
        await this.writer.close();
        return { done: true, bytesWritten: this.written, bytesTotal: this.size };
      }

      return { done: false, bytesWritten: this.written, bytesTotal: this.size };
    });
  }

  private async writeChunk(chunk: Uint8Array): Promise<void> {
    if (this.written + chunk.byteLength > this.size) {
      throw new Error(`chunk overflows expected size for ${this.path}`);
    }
    if (chunk.byteLength > 0) {
      const safeBytes: Uint8Array<ArrayBuffer> =
        chunk.buffer instanceof ArrayBuffer
          ? (chunk as Uint8Array<ArrayBuffer>)
          : new Uint8Array(chunk);
      await this.writer.write(safeBytes);
      this.written += chunk.byteLength;
    }
    this.nextSeq += 1;
  }

  /** Closes the underlying writer once queued work finishes. */
  close(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed || this.aborted) return;
      this.closed = true;
      this.pending.clear();
      await this.writer.close();
    });
  }

  /** Aborts the writer while preserving already-persisted bytes for resume. */
  abort(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed || this.aborted) return;
      this.aborted = true;
      this.pending.clear();
      await this.writer.abort();
    });
  }

  bytesWritten(): number {
    return this.written;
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

  pendingCount(): number {
    return this.pending.size;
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

export async function verifyBlobHash(blob: Blob, expectedHash: string): Promise<boolean> {
  if (!expectedHash) return blob.size === 0;
  return (await sha256Blob(blob)) === expectedHash;
}
