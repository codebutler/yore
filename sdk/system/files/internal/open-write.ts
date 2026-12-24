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
 * A file being written piece by piece: Files.openWrite made it.
 *
 * Each write appends and persists. Close it when done; abort leaves the
 * partial file for a later `openWrite(path, {"append": true})`.
 */
export interface FileWriter {
  /** The file's path. */
  readonly path: string;
  /** Current logical byte length, including deferred mutations. */
  readonly size: number;
  /** Append bytes and persist (or buffer when deferPersistence is enabled). */
  write(data: BufferSource | Blob): Promise<void>;
  /** Shrink the file to `size` bytes (0 ≤ size ≤ current). */
  truncate(size: number): Promise<void>;
  /**
   * Write bytes at `offset`, over what is there. Past the end the file grows,
   * and what lies between is zeros. A file on another computer can only grow
   * at its end.
   */
  writeAt(offset: number, data: BufferSource | Blob): Promise<void>;
  /** Persist buffered mutations, if any. */
  flush(): Promise<void>;
  /**
   * Wait until all that was written is on the disk itself, so that a power cut
   * does not lose it. Fails when that cannot be done. It takes time: call it
   * where the program must be certain, not after every write.
   */
  sync(): Promise<void>;
  /** Finish the writer. Further write/truncate reject. */
  close(): Promise<void>;
  /**
   * Abandon the writer without deleting the partial file — resume later
   * with `openWrite(path, { append: true })`. Same as close() for durability.
   */
  abort(): Promise<void>;
}

/** Blob parts stored on a file record (`blobs` array, or legacy single `blob`). */
export function recordParts(rec: object | null | undefined): Blob[] {
  if (!rec) return [];
  // The stored record's byte fields; the public FileEntry does not declare them.
  const { blob, blobs } = rec as { blob?: unknown; blobs?: unknown };
  if (Array.isArray(blobs)) {
    return blobs.filter((b): b is Blob => b instanceof Blob);
  }
  if (blob instanceof Blob) return [blob];
  return [];
}

export function partsByteLength(parts: readonly Blob[]): number {
  let n = 0;
  for (const p of parts) n += p.size;
  return n;
}

/** Coalesce parts into one Blob (composite view — no copy of bytes). */
export function coalesceBlob(parts: readonly Blob[], mime?: string): Blob {
  const only = parts[0];
  if (parts.length === 1 && only && (!mime || only.type === mime)) return only;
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
export function truncateParts(parts: readonly Blob[], size: number): Blob[] {
  const total = partsByteLength(parts);
  if (size < 0 || size > total) {
    throw new RangeError(`truncateParts: size ${String(size)} out of range 0..${String(total)}`);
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

/** The parts with `chunk` at `offset`, over what is there. Those it does not
 *  touch stay the same Blobs; zeros fill a gap. */
export function partsWith(parts: readonly Blob[], offset: number, chunk: Blob): Blob[] {
  const total = partsByteLength(parts);
  const out = truncateParts(parts, Math.min(offset, total));
  if (offset > total) out.push(new Blob([new Uint8Array(offset - total)]));
  out.push(chunk);
  let at = 0;
  const end = offset + chunk.size;
  for (const part of parts) {
    if (at >= end) out.push(part);
    else if (at + part.size > end) out.push(part.slice(end - at));
    at += part.size;
  }
  return out;
}

/** Throws unless a file can have a byte at `offset`. */
export function checkOffset(offset: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new RangeError(`A file has no byte ${String(offset)}`);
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
export type LiveWriterRegistry = Map<string, FileWriter>;
export function defaultLiveWriterRegistry(): LiveWriterRegistry {
  const g = globalThis as typeof globalThis & { __yoreLiveWriters?: LiveWriterMap };
  return (g.__yoreLiveWriters ??= new Map());
}

type LiveWriterMap = LiveWriterRegistry;

export function liveWriteSize(path: string): number | undefined {
  const writer = defaultLiveWriterRegistry().get(path);
  return writer ? writer.size : undefined;
}

export function liveWriteSizes(): Array<{ path: string; size: number }> {
  return [...defaultLiveWriterRegistry().entries()].map(([path, writer]) => ({
    path,
    size: writer.size,
  }));
}

/** Persist / load surface used by createWriter — vfs/index wires real I/O. */
export interface OpenWriteStore {
  load(): Promise<{ parts: Blob[]; mime?: string } | null>;
  /** Returns the parts as they are kept there, when a later `save` that names
   *  those stores them no second time. */
  save(
    parts: Blob[],
    meta: { mime?: string; size: number; versioning: boolean },
  ): Promise<readonly Blob[] | undefined>;
  /** Throws where there is no room for this many bytes. Asked for what is
   *  written and not saved yet: saving it would only fail when the file is
   *  closed, and Linux drops that error. */
  room?(bytes: number): Promise<void>;
}

/** How much may be written before room is asked for again. */
const ROOM_STEP = 256 * 1024;

export async function createWriter(
  path: string,
  store: OpenWriteStore,
  opts: OpenWriteOpts = {},
  registry: LiveWriterRegistry = defaultLiveWriterRegistry(),
  /** Saved once, whole, when it is closed: the file cannot be changed later. */
  once = false,
): Promise<FileWriter> {
  const versioning = opts.versioning === true;
  const deferPersistence = opts.deferPersistence === true || once;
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

  let length = partsByteLength(parts);
  /** How much is saved, and how much more there was room for when asked. */
  let saved = opts.append ? length : 0;
  let cleared = 0;
  const persist = async () => {
    const savingParts = parts.slice();
    const savingRevision = revision;
    const size = length;
    const stored = await store.save(savingParts, {
      mime,
      size,
      versioning,
    });
    // Those it has go on in place of what was given. Parts may have come, or been
    // cut, while they were stored.
    if (stored?.length === savingParts.length)
      stored.forEach((part, at) => {
        if (parts[at] === savingParts[at] && part.size === savingParts[at]?.size) parts[at] = part;
      });
    if (revision === savingRevision) dirty = false;
    saved = size;
    cleared = 0;
  };

  // Empty truncate/create should still leave a zero-byte file so resume
  // and stat see a stable path (POSIX open(O_CREAT|O_TRUNC) behavior).
  if (once) dirty = true;
  else if (!opts.append) await persist();

  const guard = () => {
    if (closed) throw new Error("EBADF: writer is closed");
  };

  // Immediate writes and truncates, and every flush, close and abort, run one
  // at a time in call order. Each change is built on the parts the one before
  // it left, so a chunk whose persist failed is gone before the next change
  // reads the parts: it is never saved by a later write, and a retry stores
  // it once. (Deferred writes only change the parts; their persist is a
  // flush or a close, which waits its turn.)
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (op: () => Promise<void>): Promise<void> => {
    const run = queue.then(op);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  /** Applies `next` to the file's parts and persists the result. When
   *  persisting fails (out of storage), the writer goes back to the parts
   *  it had, so its size stays the file's. */
  // `apply` changes the parts (and `length`) in place and returns how to put
  // them back, so an append stays O(1) instead of copying every part.
  const change = (apply: () => () => void, more = 0): Promise<void> => {
    if (deferPersistence && store.room && more > 0) {
      return inTurn(async () => {
        const unsaved = length + more - saved;
        if (unsaved > cleared) {
          await store.room?.(unsaved);
          cleared = unsaved + ROOM_STEP;
        }
        apply();
        revision += 1;
        dirty = true;
      });
    }
    if (deferPersistence) {
      apply();
      revision += 1;
      dirty = true;
      return Promise.resolve();
    }
    return inTurn(async () => {
      const undo = apply();
      revision += 1;
      try {
        await persist();
      } catch (error) {
        undo();
        throw error;
      }
    });
  };

  const persistIfDirty = () =>
    inTurn(async () => {
      if (dirty) await persist();
    });

  const writer: FileWriter = {
    path,
    get size() {
      return length;
    },
    async write(data: BufferSource | Blob) {
      guard();
      const chunk = asBlob(data);
      if (chunk.size === 0) return;
      await change(() => {
        const count = parts.length;
        parts.push(chunk);
        length += chunk.size;
        return () => {
          parts.length = count;
          length -= chunk.size;
        };
      }, chunk.size);
    },
    async truncate(size: number) {
      guard();
      await change(() => {
        const before = parts;
        const beforeLength = length;
        parts = truncateParts(parts, size);
        length = size;
        return () => {
          parts = before;
          length = beforeLength;
        };
      });
    },
    async writeAt(offset: number, data: BufferSource | Blob) {
      guard();
      checkOffset(offset);
      const chunk = asBlob(data);
      if (chunk.size === 0) return;
      await change(
        () => {
          const before = parts;
          const beforeLength = length;
          parts = partsWith(parts, offset, chunk);
          length = Math.max(length, offset + chunk.size);
          return () => {
            parts = before;
            length = beforeLength;
          };
        },
        Math.max(0, offset + chunk.size - length),
      );
    },
    async flush() {
      guard();
      if (!once) await persistIfDirty();
    },
    sync: () => writer.flush(), // what is stored is as safe as it gets there
    async close() {
      if (closed) return;
      closed = true;
      try {
        await persistIfDirty();
      } catch (error) {
        closed = false;
        throw error;
      }
      if (registry.get(path) === writer) registry.delete(path);
    },
    async abort() {
      if (closed) return;
      closed = true;
      try {
        // Part of a file that is made once would be taken for all of it.
        if (!once) await persistIfDirty();
      } catch (error) {
        closed = false;
        throw error;
      }
      if (registry.get(path) === writer) registry.delete(path);
      // Leave durable bytes as-is for append-resume.
    },
  };
  registry.set(path, writer);
  return writer;
}
