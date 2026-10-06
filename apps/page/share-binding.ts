import type { Y } from "../../vendor/yjs/yjs.mjs";

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpoint: () => Promise<string>;
  collabWrite: (html: string) => void;
}

export function createPageBinding(
  ydoc: Y.Doc,
  entry: PageShareEntry,
  applyTextDiff: (text: Y.Text, previous: string, next: string) => void,
) {
  const yText = ydoc.getText("html");
  let lastSnapshot = entry.collabRead();
  let applyingRemote = false;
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
    lastSnapshot = next;
    if (entry.collabRead() === next) return; // ignore our own echoes
    applyingRemote = true;
    try {
      entry.collabWrite(next);
    } finally {
      applyingRemote = false;
    }
    lastSnapshot = next;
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
      if (applyingRemote) return Promise.resolve();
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
        if (retired) throw retiredError;
        if (revision !== remoteRevision)
          throw new Error("Page sharing snapshot superseded by remote edit");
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
      return tail;
    },
  };
}
