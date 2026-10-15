/** One Page document's ordered save owner. Snapshots are captured by the caller
 * before enqueueing; asynchronous checkpoints are resolved in request order. */
export function createPagePersistence(write: (body: string) => Promise<unknown>) {
  let tail: Promise<void> = Promise.resolve();
  let saved: string | undefined;
  return {
    /** Seed with the admitted editor projection after a successful read. A
     * no-op save must not rewrite the original persisted HTML into that form. */
    loaded(body: string): void {
      saved = body;
    },
    save(snapshot: string | Promise<string>): Promise<void> {
      // Observe a rejected checkpoint immediately even when an earlier write is
      // still pending. Await it inside the queue so completion order cannot
      // reorder writes; the original rejection still reaches this save's caller.
      if (typeof snapshot !== "string") void snapshot.catch(() => {});
      const pending = tail
        .catch(() => {})
        .then(async () => {
          const body = typeof snapshot === "string" ? snapshot : await snapshot;
          if (body === saved) return;
          await write(body);
          saved = body;
        });
      tail = pending;
      return pending;
    },
    settled(): Promise<void> {
      return tail;
    },
  };
}
