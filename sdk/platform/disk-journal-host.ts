// Where Linux keeps its large compressed disk chunks, bound by the host. The
// browser keeps them in a per-mode IndexedDB (the VFS's default store); the
// native desktop binds files under its profile. A host that binds nothing and
// has no IndexedDB refuses by name.

/** One host's disk-chunk store; `mode` names an isolated set ("mmu", "nommu"). */
export interface DiskJournalHost {
  /** Writes these chunks together. */
  write(mode: string, chunks: ReadonlyArray<{ path: string; blob: Blob }>): Promise<void>;
  read(mode: string, path: string): Promise<Blob | undefined>;
  /** Deletes the mode's whole store. */
  delete(mode: string): Promise<void>;
  /** Releases what the store holds open (the session is ending). */
  close(): Promise<void>;
}

let bound: DiskJournalHost | null = null;

export function bindDiskJournalHost(host: DiskJournalHost): () => void {
  if (bound) throw new Error("Disk journal host already bound");
  bound = host;
  return () => {
    if (bound === host) bound = null;
  };
}

export function diskJournalHost(): DiskJournalHost | null {
  return bound;
}
