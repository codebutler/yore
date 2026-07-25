// open-write.ts — incremental file writes for the VFS (append / resume).
//
// Real filesystems grow one path with write()/append; they don't invent
// seg-0.bin…seg-N.bin. Chromium already stores Blobs in IndexedDB as real
// on-disk files, so the missing piece was never "chunk for IDB" — it was
// an open/append seam on top of replace-only `vfs.write`.
//
// Representation: a file record may carry `blobs: Blob[]` (append-built)
// instead of a single `blob`. Each write appends one Blob part and persists
// the record; prior parts stay as already-stored Blob handles, so append
// does not rewrite earlier bytes. `readBlob` coalesces with `new Blob(parts)`
// (a view, not a copy). Ordinary `vfs.write({ blob })` still uses `blob`
// and clears `blobs`.
//
// Pure helpers below are bun-tested; `openWrite` is wired from vfs/index.ts.

export interface OpenWriteOpts {
  /** When true, append to an existing file (resume). Default: truncate/create. */
  append?: boolean;
  mime?: string;
  /**
   * Version history on progressive writes would snapshot every chunk.
   * Defaults to false; pass true only if you really want that.
   */
  versioning?: boolean;
}

export interface VfsWriter {
  readonly path: string;
  /** Bytes durable on disk (not counting an in-flight write). */
  readonly size: number;
  /** Append bytes and persist. */
  write(data: BufferSource | Blob): Promise<void>;
  /** Shrink the file to `size` bytes (0 ≤ size ≤ current). Persists. */
  truncate(size: number): Promise<void>;
  /** Flush is a no-op today (every write persists); kept for POSIX familiarity. */
  flush(): Promise<void>;
  /** Finish the writer. Further write/truncate reject. */
  close(): Promise<void>;
  /**
   * Abandon the writer without deleting the partial file — resume later
   * with `openWrite(path, { append: true })`. Same as close() for durability.
   */
  abort(): Promise<void>;
}

/** Blob parts stored on a file record (`blobs` array, or legacy single `blob`). */
export function recordParts(
  rec:
    | {
        blob?: unknown;
        blobs?: unknown;
      }
    | null
    | undefined,
): Blob[] {
  if (!rec) return [];
  if (Array.isArray(rec.blobs)) {
    return rec.blobs.filter((b): b is Blob => b instanceof Blob);
  }
  if (rec.blob instanceof Blob) return [rec.blob];
  return [];
}

export function partsByteLength(parts: readonly Blob[]): number {
  let n = 0;
  for (const p of parts) n += p.size;
  return n;
}

/** Coalesce parts into one Blob (composite view — no copy of bytes). */
export function coalesceBlob(parts: readonly Blob[], mime?: string): Blob {
  if (parts.length === 1 && (!mime || parts[0].type === mime)) return parts[0];
  return new Blob(parts as Blob[], mime ? { type: mime } : undefined);
}

/**
 * Truncate a parts list to exactly `size` bytes. Returns a new array;
 * may slice the last part. `size` must be in [0, partsByteLength(parts)].
 */
export function truncateParts(parts: readonly Blob[], size: number): Blob[] {
  const total = partsByteLength(parts);
  if (size < 0 || size > total) {
    throw new RangeError(`truncateParts: size ${size} out of range 0..${total}`);
  }
  if (size === total) return parts.slice();
  if (size === 0) return [];
  const out: Blob[] = [];
  let kept = 0;
  for (const p of parts) {
    if (kept + p.size <= size) {
      out.push(p);
      kept += p.size;
      continue;
    }
    const need = size - kept;
    if (need > 0) out.push(p.slice(0, need));
    break;
  }
  return out;
}

export function byteLengthOf(data: BufferSource | Blob): number {
  if (data instanceof Blob) return data.size;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  if (data instanceof ArrayBuffer) return data.byteLength;
  throw new TypeError("openWrite: write() expects a Blob or BufferSource");
}

export function asBlob(data: BufferSource | Blob): Blob {
  if (data instanceof Blob) return data;
  return new Blob([data as BlobPart]);
}

/** Persist / load surface used by createWriter — vfs/index wires real I/O. */
export interface OpenWriteStore {
  load(): Promise<{ parts: Blob[]; mime?: string } | null>;
  save(parts: Blob[], meta: { mime?: string; size: number; versioning: boolean }): Promise<void>;
}

export async function createWriter(
  path: string,
  store: OpenWriteStore,
  opts: OpenWriteOpts = {},
): Promise<VfsWriter> {
  const versioning = opts.versioning === true;
  let mime = opts.mime;
  let parts: Blob[] = [];
  let closed = false;

  const existing = await store.load();
  if (opts.append && existing) {
    parts = existing.parts.slice();
    if (!mime && existing.mime) mime = existing.mime;
  } else if (!opts.append) {
    // Truncate/create: start empty; first write (or close) persists.
    parts = [];
  }

  const persist = async () => {
    const size = partsByteLength(parts);
    await store.save(parts, {
      mime,
      size,
      versioning,
    });
  };

  // Empty truncate/create should still leave a zero-byte file so resume
  // and stat see a stable path (POSIX open(O_CREAT|O_TRUNC) behavior).
  if (!opts.append) await persist();

  const guard = () => {
    if (closed) throw new Error("EBADF: writer is closed");
  };

  const writer: VfsWriter = {
    path,
    get size() {
      return partsByteLength(parts);
    },
    async write(data: BufferSource | Blob) {
      guard();
      const chunk = asBlob(data);
      if (chunk.size === 0) return;
      parts = parts.concat(chunk);
      await persist();
    },
    async truncate(size: number) {
      guard();
      parts = truncateParts(parts, size);
      await persist();
    },
    async flush() {
      guard();
      // Every write already persists; nothing buffered.
    },
    async close() {
      if (closed) return;
      closed = true;
      await persist();
    },
    async abort() {
      if (closed) return;
      closed = true;
      // Leave durable bytes as-is for append-resume.
    },
  };
  return writer;
}
