// open-write.ts — incremental file writes for the VFS (append / resume).
//
// Real filesystems grow one path with write()/append; they don't invent
// seg-0.bin…seg-N.bin. Chromium already stores Blobs in IndexedDB as real
// on-disk files, so the missing piece was never "chunk for IDB" — it was
// an open/append seam on top of replace-only `vfs.write`.
//
// Representation: a file record may carry `blobs: Blob[]` (append-built)
// instead of a single `blob`. Each write appends one Blob part and normally
// persists the record; prior parts stay as already-stored Blob handles, so append
// does not rewrite earlier bytes. `readBlob` coalesces with `new Blob(parts)`
// (a view, not a copy). Ordinary `vfs.write({ blob })` still uses `blob`
// and clears `blobs`.
//
// Pure helpers below are bun-tested; `openWrite` is wired from vfs/index.ts.

/** How `openWrite` opens a file. */
export interface OpenWriteOpts {
  /** When true, append to an existing file (resume). Default: truncate/create. */
  append?: boolean;
  /** The file's type ("image/png"); "application/octet-stream" when none. */
  mime?: string;
  /**
   * Version history on progressive writes would snapshot every chunk.
   * Defaults to false; pass true only if you really want that.
   */
  versioning?: boolean;
  /**
   * Buffer mutations until flush/close. Intended for POSIX-style callers that
   * have an explicit fsync/close seam (for example the 9P server). Ordinary
   * resumable downloads keep the default per-write durability.
   */
  deferPersistence?: boolean;
}

/**
 * A file being written piece by piece: VFS.openWrite made it.
 *
 * Each write appends and persists. Close it when done; abort leaves the
 * partial file for a later `openWrite(path, {"append": true})`.
 */
export interface VfsWriter {
  /** The file's path. */
  readonly path: string;
  /** Current logical byte length, including deferred mutations. */
  readonly size: number;
  /** Append bytes and persist (or buffer when deferPersistence is enabled). */
  write(data: BufferSource | Blob): Promise<void>;
  /** Shrink the file to `size` bytes (0 ≤ size ≤ current). */
  truncate(size: number): Promise<void>;
  /** Persist buffered mutations, if any. */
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
/** @wren-hidden writer plumbing, not script API */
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

/** @wren-hidden writer plumbing, not script API */
export function partsByteLength(parts: readonly Blob[]): number {
  let n = 0;
  for (const p of parts) n += p.size;
  return n;
}

/** Coalesce parts into one Blob (composite view — no copy of bytes). */
/** @wren-hidden writer plumbing, not script API */
export function coalesceBlob(parts: readonly Blob[], mime?: string): Blob {
  if (parts.length === 1 && (!mime || parts[0].type === mime)) return parts[0];
  return new Blob(parts as Blob[], mime ? { type: mime } : undefined);
}

/** Persist append-built content without also cloning a composite copy into
 * IndexedDB. `readBlob()` coalesces `blobs` on demand; storing both forms makes
 * every append duplicate the complete logical file in browser storage. */
export function storedPartsPayload(parts: readonly Blob[]): { blob?: Blob; blobs?: Blob[] } {
  return parts.length ? { blobs: parts.slice() } : { blob: new Blob([]) };
}

/**
 * Truncate a parts list to exactly `size` bytes. Returns a new array;
 * may slice the last part. `size` must be in [0, partsByteLength(parts)].
 */
/** @wren-hidden writer plumbing, not script API */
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

/** In-flight `openWrite` handles, including deferred 9P copies. `stat()` must
 * report `writer.size` — IndexedDB still holds the last flush.
 * Lives on globalThis so Vite HMR cannot split the map from the writers. */
type LiveWriterMap = Map<string, VfsWriter>;
function liveWriterMap(): LiveWriterMap {
  const g = globalThis as typeof globalThis & { __yoreLiveWriters?: LiveWriterMap };
  return (g.__yoreLiveWriters ??= new Map());
}

/** @wren-hidden writer plumbing, not script API */
export function liveWriteSize(path: string): number | undefined {
  const writer = liveWriterMap().get(path);
  return writer ? writer.size : undefined;
}

/** @wren-hidden writer plumbing, not script API */
export function liveWriteSizes(): Array<{ path: string; size: number }> {
  return [...liveWriterMap().entries()].map(([path, writer]) => ({ path, size: writer.size }));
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
  const deferPersistence = opts.deferPersistence === true;
  let mime = opts.mime;
  let parts: Blob[] = [];
  let closed = false;
  let dirty = false;
  let revision = 0;

  const existing = await store.load();
  if (opts.append && existing) {
    parts = existing.parts.slice();
    if (!mime && existing.mime) mime = existing.mime;
  } else if (!opts.append) {
    // Truncate/create: start empty; first write (or close) persists.
    parts = [];
  }

  const persist = async () => {
    const savingParts = parts.slice();
    const savingRevision = revision;
    const size = partsByteLength(savingParts);
    await store.save(savingParts, {
      mime,
      size,
      versioning,
    });
    if (revision === savingRevision) dirty = false;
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
      revision += 1;
      if (deferPersistence) dirty = true;
      else await persist();
    },
    async truncate(size: number) {
      guard();
      parts = truncateParts(parts, size);
      revision += 1;
      if (deferPersistence) dirty = true;
      else await persist();
    },
    async flush() {
      guard();
      if (dirty) await persist();
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        if (dirty) await persist();
      } catch (error) {
        closed = false;
        throw error;
      }
      if (liveWriterMap().get(path) === writer) liveWriterMap().delete(path);
    },
    async abort() {
      if (closed) return;
      closed = true;
      try {
        if (dirty) await persist();
      } catch (error) {
        closed = false;
        throw error;
      }
      if (liveWriterMap().get(path) === writer) liveWriterMap().delete(path);
      // Leave durable bytes as-is for append-resume.
    },
  };
  liveWriterMap().set(path, writer);
  return writer;
}
