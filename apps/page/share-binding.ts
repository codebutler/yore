import type { Y } from "../../vendor/yjs/yjs.mjs";

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpoint: () => Promise<string>;
  collabWrite: (html: string) => void | Promise<void>;
}

export function createPageBinding(
  ydoc: Y.Doc,
  entry: PageShareEntry,
  applyTextDiff: (text: Y.Text, previous: string, next: string) => void,
  trace: (...values: unknown[]) => void = () => {},
) {
  const yText = ydoc.getText("html");
  let lastSnapshot = entry.collabRead();
  let pendingRemote = 0;
  let remoteTail: Promise<void> = Promise.resolve();
  let publishing = false;
  let remoteRevision = 0;
  let retired = false;
  let observing = false;
  const retiredError = new Error("Page sharing binding retired");
  let tail: Promise<void> = Promise.resolve();
  const onObserve = () => {
    if (publishing || retired) return;
    remoteRevision++;
    const next = yText.toString();
    pendingRemote++;
    trace("remote", { revision: remoteRevision, length: next.length });
    remoteTail = remoteTail
      .then(async () => {
        const local = entry.collabRead();
        trace("remote apply", { changes: local !== next, local: local.length, next: next.length });
        if (local !== next) await entry.collabWrite(next);
        lastSnapshot = next;
      })
      .finally(() => {
        pendingRemote--;
      });
    // The observer cannot return a receipt to Yjs. Retain the exact failure for
    // push/retirement and prevent later remote writes from masking it.
    void remoteTail.catch(() => {});
  };
  return {
    async seed() {
      const html = await entry.collabCheckpoint();
      if (html)
        ydoc.transact(() => {
          yText.insert(0, html);
        }, "local-init");
      lastSnapshot = html;
    },
    push(): Promise<void> {
      if (retired) return Promise.reject(retiredError);
      if (pendingRemote) {
        trace("push dropped: a remote write is being applied", { pendingRemote });
        return remoteTail;
      }
      const revision = remoteRevision;
      // Capture at admission, not when an earlier publication finishes.
      let snapshot: Promise<string>;
      try {
        snapshot = entry.collabCheckpoint();
      } catch (error) {
        snapshot = Promise.reject(error);
      }
      // Observe rejection immediately even while another capture is pending.
      void snapshot.catch(() => {});
      const work = tail.then(async () => {
        const next = await snapshot;
        await remoteTail;
        if (retired) throw retiredError;
        if (revision !== remoteRevision) {
          trace("push superseded", { revision, remoteRevision });
          throw new Error("Page sharing snapshot superseded by remote edit");
        }
        trace("push", { previous: lastSnapshot.length, next: next.length });
        publishing = true;
        try {
          applyTextDiff(yText, lastSnapshot, next);
        } finally {
          publishing = false;
        }
        lastSnapshot = next;
      });
      tail = work.then(
        () => {},
        () => {},
      );
      return work;
    },
    observe() {
      if (retired) throw retiredError;
      if (observing) return;
      observing = true;
      yText.observe(onObserve);
    },
    unobserve(): Promise<void> {
      retired = true;
      if (observing) {
        observing = false;
        yText.unobserve(onObserve);
      }
      return Promise.allSettled([tail, remoteTail]).then((results) => {
        for (const result of results) if (result.status === "rejected") throw result.reason;
      });
    },
  };
}
