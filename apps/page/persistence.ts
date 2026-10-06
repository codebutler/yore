/** One Page document's ordered save owner. Snapshots are captured by the caller
 * before enqueueing; later edits cannot change an already requested write. */
export function createPagePersistence(write: (html: string) => Promise<unknown>) {
  let tail: Promise<void> = Promise.resolve();
  let saved: string | undefined;
  return {
    /** Seed with the admitted editor projection after a successful read. A
     * no-op save must not rewrite the original persisted HTML into that form. */
    loaded(html: string): void {
      saved = html;
    },
    save(html: string): Promise<void> {
      const pending = tail
        .catch(() => {})
        .then(async () => {
          if (html === saved) return;
          await write(html);
          saved = html;
        });
      tail = pending;
      return pending;
    },
    settled(): Promise<void> {
      return tail;
    },
  };
}
