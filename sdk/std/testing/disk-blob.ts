/** A Blob as Bun gives one of a large file on the disk: it can be read, but it is
 *  no part of another Blob. */
export function diskBlob(content: string): Blob {
  const blob = new Blob([content]);
  const slice = blob.slice.bind(blob);
  // What `isJoinable` looks at: joined to others, its first byte is lost.
  blob.slice = (from, to, type) => (from === 0 && to === 1 ? new Blob([]) : slice(from, to, type));
  return blob;
}

/** The files of a disk on which each one is a `diskBlob`, and what was done. */
export function diskOf(files: Map<string, string>) {
  const done: string[] = [];
  let failure: Error | null = null;
  return {
    done,
    /** Every write fails from now on, or none does. */
    fail: (error: Error | null) => {
      failure = error;
    },
    openWrite: (path: string) => {
      done.push("open");
      const read = () => files.get(path) ?? "";
      const act = (what: string, content: () => string) => {
        if (failure) return Promise.reject(failure);
        done.push(what);
        files.set(path, content());
        return Promise.resolve();
      };
      const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
      const writeAt = (at: number, bytes: Uint8Array) =>
        act(`write ${String(at)}+${String(bytes.length)}`, () => {
          const before = read().padEnd(at, "\0");
          return before.slice(0, at) + text(bytes) + before.slice(at + bytes.length);
        });
      const sync = () => {
        if (failure) return Promise.reject(failure);
        done.push("sync");
        return Promise.resolve();
      };
      return Promise.resolve({
        get size() {
          return read().length;
        },
        write: (bytes: Uint8Array) => writeAt(read().length, bytes),
        writeAt,
        truncate: (size: number) => act(`cut ${String(size)}`, () => read().slice(0, size)),
        flush: sync,
        sync,
        save: () => Promise.resolve(),
        close() {
          done.push("close");
          return Promise.resolve();
        },
      });
    },
  };
}
