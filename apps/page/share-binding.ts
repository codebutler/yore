import { Y } from "../../vendor/yjs/yjs.mjs";
import { YoreError } from "../../sdk/std/errors.ts";

/** Optional structural projection beside the authoritative legacy HTML channel. */
export interface PagePeerSnapshot {
  readonly html: string;
  readonly treeBody: string;
}

/** The document as the shared text has it, with its tree where one says the same. */
export interface PageReceipt {
  readonly html: string;
  readonly treeBody?: string;
}

/** What this side sends: the tree where it can be written. */
export interface PageCheckpoint extends PageReceipt {
  /** The editor's own HTML, which `html` can say in fewer nodes. */
  readonly source: string;
}

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpointDocument: () => Promise<PageCheckpoint>;
  /** Shows `content`, made from the editor's own HTML `over`. Answers with the
   *  editor's HTML then, or null when the user has typed since. */
  collabReceive: (content: PageReceipt, over: string) => Promise<string | null>;
}

/** How long to wait until the user pauses: longer each time, up to the last. */
const FIRST_WAIT_MS = 30;
const LAST_WAIT_MS = 250;
/** How long the end of sharing waits for the last changes to get in. */
const LAST_CHANGES_MS = 5000;

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Page's document as shared text. Every meeting of the two sends what was
 * typed here first, as an edit of the document this window last had, and then
 * shows what the others made of theirs. Typed text is never written over: when
 * the user types on while a change is on its way in, they meet again.
 */
export function createPageBinding(
  ydoc: Y.Doc,
  entry: PageShareEntry,
  applyTextDiff: (text: Y.Text, previous: string, next: string) => void,
  trace: (...values: unknown[]) => void = () => {},
  /** A change cannot be shown: nothing is sent or shown any more. */
  onFault: () => void = () => {},
) {
  const yText = ydoc.getText("html");
  // Older Yore ignores this sibling. Its HTML key says which text it is of.
  const trees = ydoc.getMap<PagePeerSnapshot>("page-tree-v1");

  // The document as this window last had it. An edit is made in it, so that Yjs
  // knows which text the user was typing in, and goes on from there.
  const own = new Y.Doc();
  Y.applyUpdate(own, Y.encodeStateAsUpdate(ydoc), "received");
  const ownText = own.getText("html");
  const ownTrees = own.getMap<PagePeerSnapshot>("page-tree-v1");
  let isSending = false;
  own.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "received") return;
    isSending = true;
    try {
      Y.applyUpdate(ydoc, update, origin);
    } finally {
      isSending = false;
    }
  });

  /** What the others sent that is not shown here yet. */
  const received: Uint8Array[] = [];
  let hasNewTree = false;
  /** What the editor held at the last meeting; after a change from the others
   *  its tree is not known until it is read again. */
  let shown: { readonly source: string; readonly treeBody?: string } = {
    source: entry.collabRead(),
  };
  let observing = false;
  let retired = false;
  let fault: { readonly error: unknown } | null = null;
  const retiredError = new Error("Page sharing binding retired");
  let next: Promise<void> | null = null;
  let tail: Promise<void> = Promise.resolve();

  const onUpdate = (
    update: Uint8Array,
    _origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction,
  ) => {
    if (isSending || fault) return;
    received.push(update);
    const changed: ReadonlyMap<unknown, unknown> = transaction.changedParentTypes;
    const isTree = changed.has(trees);
    hasNewTree ||= isTree;
    if (!observing || (!isTree && !changed.has(yText))) return;
    trace("received", { waiting: received.length, length: yText.length });
    showSoon();
  };
  ydoc.on("update", onUpdate);

  function send(at: PageCheckpoint, origin: string): void {
    const isTyped = at.source !== shown.source;
    const isNewTree = shown.treeBody !== undefined && at.treeBody !== shown.treeBody;
    shown = at;
    if (!isTyped && !isNewTree) return;
    trace("send", { from: ownText.length, to: at.html.length });
    own.transact(() => {
      if (isTyped) applyTextDiff(ownText, ownText.toString(), at.html);
      if (at.treeBody !== undefined)
        ownTrees.set("snapshot", { html: at.html, treeBody: at.treeBody });
    }, origin);
  }

  /** Shows the shared document in the editor, which holds `at`; false when the
   *  user has typed since. */
  async function show(at: PageCheckpoint): Promise<boolean> {
    const taking = received.length;
    const html = yText.toString();
    const tree = hasNewTree ? trees.get("snapshot") : undefined;
    const treeBody = tree?.html === html ? tree.treeBody : undefined;
    let source: string | null = at.source;
    if (html !== at.html || treeBody !== undefined) {
      hasNewTree = false;
      try {
        source = await entry.collabReceive(
          { html, ...(treeBody === undefined ? {} : { treeBody }) },
          at.source,
        );
      } catch (error) {
        // The window is closing: nobody is to be told of an error.
        if (error instanceof YoreError && error.code === "EDITOR_RETIRED") throw error;
        fault = { error };
        console.error("[page] a shared change cannot be shown:", error);
        onFault();
        throw error;
      }
      trace("shown", { taken: source !== null, length: html.length });
      if (source === null) {
        hasNewTree ||= tree !== undefined;
        return false;
      }
      shown = { source };
    }
    const taken = received.splice(0, taking);
    own.transact(() => {
      for (const update of taken) Y.applyUpdate(own, update, "received");
    }, "received");
    return true;
  }

  async function meet(): Promise<void> {
    let wait = FIRST_WAIT_MS;
    let lateFor = 0;
    for (;;) {
      const at = await entry.collabCheckpointDocument();
      send(at, "local");
      if (!received.length) return;
      if (await show(at)) {
        wait = FIRST_WAIT_MS;
        if (!received.length) return;
        continue;
      }
      if (retired) {
        if (lateFor >= LAST_CHANGES_MS)
          throw new Error("Page sharing ended before the last changes could be shown");
        lateFor += wait;
      }
      await pause(wait);
      wait = Math.min(wait * 2, LAST_WAIT_MS);
    }
  }

  /** The next meeting, after the one under way. */
  function meetNext(): Promise<void> {
    if (next) return next;
    const work = tail.then(() => {
      next = null;
      if (fault) throw fault.error;
      return meet();
    });
    next = work;
    tail = work.catch(() => {});
    return work;
  }

  function showSoon(): void {
    // What could not be shown waits for the next change, here or there; a
    // fault is kept for whoever ends the sharing.
    meetNext().catch((error: unknown) => {
      trace("not shown", { error: String(error), fault: fault !== null });
    });
  }

  return {
    async seed() {
      const at = await entry.collabCheckpointDocument();
      own.transact(() => {
        if (at.html) ownText.insert(0, at.html);
        if (at.treeBody !== undefined)
          ownTrees.set("snapshot", { html: at.html, treeBody: at.treeBody });
      }, "local-init");
      shown = at;
    },
    /** Sends what is typed here; resolves once it is sent and what the others
     *  sent until then is shown. */
    push(): Promise<void> {
      if (retired) return Promise.reject(retiredError);
      return meetNext();
    },
    /** Resolves once what the others sent until now is in the editor. */
    shown(): Promise<void> {
      if (retired) return Promise.reject(retiredError);
      return meetNext();
    },
    observe() {
      if (retired) throw retiredError;
      if (observing) return;
      observing = true;
      if (received.length) showSoon();
    },
    /** Ends the binding once what is typed here is sent and everything the
     *  others sent is in the editor. */
    async unobserve(): Promise<void> {
      if (retired) return tail;
      retired = true;
      const isObserved = observing;
      observing = false;
      ydoc.off("update", onUpdate);
      if (isObserved && received.length) showSoon();
      try {
        await tail;
        if (fault) throw fault.error;
        if (isObserved && received.length)
          throw new Error("Page sharing ended before the last changes could be shown");
      } finally {
        own.destroy();
      }
    },
  };
}
