import type { Y } from "../../vendor/yjs/yjs.mjs";

/** Optional structural projection beside the authoritative legacy HTML channel. */
export interface PagePeerSnapshot {
  readonly html: string;
  readonly treeBody: string;
}

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpoint: () => Promise<string>;
  collabCheckpointDocument?: () => Promise<PagePeerSnapshot>;
  collabWrite: (html: string) => void | Promise<void>;
  collabWriteTree?: (snapshot: PagePeerSnapshot) => void | Promise<void>;
}

export function createPageBinding(
  ydoc: Y.Doc,
  entry: PageShareEntry,
  applyTextDiff: (text: Y.Text, previous: string, next: string) => void,
  trace: (...values: unknown[]) => void = () => {},
) {
  const yText = ydoc.getText("html");
  // Existing peers ignore this sibling root. Its HTML key lets a future reader
  // reject a tree made stale by an old peer's HTML edit.
  const treeChannel = ydoc.getMap<PagePeerSnapshot>("page-tree-v1");
  const capture = (): Promise<{ readonly html: string; readonly treeBody?: string }> =>
    entry.collabCheckpointDocument?.() ?? entry.collabCheckpoint().then((html) => ({ html }));
  let lastSnapshot = entry.collabRead();
  let pendingRemote = 0;
  let remoteTail: Promise<void> = Promise.resolve();
  let publishing = false;
  let remoteRevision = 0;
  let retired = false;
  let observing = false;
  const retiredError = new Error("Page sharing binding retired");
  let tail: Promise<void> = Promise.resolve();
  const onObserve = (event: Y.YTextEvent) => {
    if (publishing || retired) return;
    remoteRevision++;
    const next = yText.toString();
    // Yjs delivers observers after the enclosing transaction, so this is the
    // sibling from the same remote revision when a new peer published both.
    const sibling = treeChannel.get("snapshot");
    pendingRemote++;
    trace("remote", { revision: remoteRevision, length: next.length });
    remoteTail = remoteTail
      .then(async () => {
        const local = entry.collabRead();
        trace("remote apply", { changes: local !== next, local: local.length, next: next.length });
        if (local !== next) {
          // The transaction's changed roots are complete by the time this
          // queued receipt runs. An older peer can edit HTML back to the same
          // string while leaving a matching but stale tree map untouched.
          const changedParents: ReadonlyMap<unknown, unknown> =
            event.transaction.changedParentTypes;
          if (changedParents.has(treeChannel) && sibling?.html === next && entry.collabWriteTree)
            await entry.collabWriteTree(sibling);
          else await entry.collabWrite(next);
        }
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
      const snapshot = await capture();
      ydoc.transact(() => {
        if (snapshot.html) yText.insert(0, snapshot.html);
        if (snapshot.treeBody !== undefined)
          treeChannel.set("snapshot", { html: snapshot.html, treeBody: snapshot.treeBody });
      }, "local-init");
      lastSnapshot = snapshot.html;
    },
    push(): Promise<void> {
      if (retired) return Promise.reject(retiredError);
      if (pendingRemote) {
        trace("push dropped: a remote write is being applied", { pendingRemote });
        return remoteTail;
      }
      const revision = remoteRevision;
      // Capture at admission, not when an earlier publication finishes.
      let snapshot: Promise<{ readonly html: string; readonly treeBody?: string }>;
      try {
        snapshot = capture();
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
        trace("push", { previous: lastSnapshot.length, next: next.html.length });
        publishing = true;
        try {
          ydoc.transact(() => {
            applyTextDiff(yText, lastSnapshot, next.html);
            if (next.treeBody !== undefined)
              treeChannel.set("snapshot", { html: next.html, treeBody: next.treeBody });
          }, "local");
        } finally {
          publishing = false;
        }
        lastSnapshot = next.html;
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
