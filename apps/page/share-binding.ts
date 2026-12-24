import { Y } from "../../vendor/yjs/yjs.mjs";
import type {
  RichTextChange,
  RichTextHistoryOwner,
  RichTextHistoryStep,
  RichTextTreeNode,
  RichTextTreeSelection,
} from "../../sdk/gui/rich-text-codec.ts";
import { YoreError } from "../../sdk/std/errors.ts";

/** A document as HTML, with its tree where one says the same. */
export interface PageReceipt {
  readonly html: string;
  readonly treeBody?: string;
}
/** What an editor is given to show. */
export type PageContent =
  | PageReceipt
  | {
      readonly tree: RichTextTreeNode;
      /** What makes the tree of the one the editor holds. It changes only those
       *  places then; without this the page is shown anew. */
      readonly edits?: RichTextChange["edits"];
      /** Where the selection the editor held comes to be with the edits. */
      readonly selection?: RichTextChange["selection"];
    };

/** What the editor holds. */
export interface PageCheckpoint {
  /** Its HTML. */
  readonly source: string;
  readonly tree: RichTextTreeNode;
  /** The tree's number in the editor, which edits of it are made for. Without
   *  one the editor takes whole pages only. */
  readonly at?: number;
  readonly selection?: RichTextTreeSelection;
  /** The step the last edit here is in: letters typed in one go have the same. */
  readonly step?: RichTextHistoryStep;
}

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpointDocument: () => Promise<PageCheckpoint>;
  /** Shows `content`, made from what the editor held, `over`. Answers with the
   *  editor's HTML then, or null when the user has typed since or is composing
   *  text there. */
  collabReceive: (content: PageContent, over: PageCheckpoint) => Promise<string | null>;
  /** `content` as the editor would take it: only what a page may be made of. */
  collabAdmit: (content: PageContent) => RichTextTreeNode;
  /** What is held, as older Yore writes it. */
  collabWritten: (at: PageCheckpoint) => PageReceipt;
  /** Has `owner` do Undo and Redo while the page is shared, and gives the
   *  History panel its steps; null gives them back to the editor. */
  collabHistory: (owner: RichTextHistoryOwner | null) => void;
}

/** The form a page is shared in: what is sent of what the editor holds, and what
 *  it is to show. */
export interface PageForm {
  /** Shares what the host holds, before anybody else is there. Throws when it
   *  is too large, as `send` does. */
  seed: (at: PageCheckpoint) => void;
  /** Writes what was changed here since the last time into `own`. */
  send: (at: PageCheckpoint) => void;
  /** What the editor is to show in the place of `at`, null where it is that. */
  next: (at: PageCheckpoint) => PageContent | null;
  /** The editor holds `source`: `content`, or `at` where there was none to
   *  show. `own` has what the others sent of it. */
  shown: (source: string, content: PageContent | null, at: PageCheckpoint) => void;
  /** Whether others changed what is shown. */
  isChangedBy: (transaction: Y.Transaction) => boolean;
  /** Takes back what was changed here only, in the shared document: what it does
   *  is shown as others' changes are. A form without it leaves the history to the
   *  editor. */
  readonly undo?: Pick<RichTextHistoryOwner, "history" | "onChange"> & {
    /** The editor's number of the step sent last. */
    last: () => number;
    /** What is in a step with a higher number than `until` stays. */
    act: (action: "undo" | "redo", until: number) => void;
    stop: () => void;
  };
}
export interface PageFormOptions {
  /** The shared document. */
  readonly ydoc: Y.Doc;
  /** The document as this window last had it: edits are made in it. */
  readonly own: Y.Doc;
  readonly entry: PageShareEntry;
  readonly trace: (...values: unknown[]) => void;
}

/** How long to wait until the user pauses: longer each time, up to the last. */
const FIRST_WAIT_MS = 30;
const LAST_WAIT_MS = 250;
/** How long the end of sharing waits for the last changes to get in. */
const LAST_CHANGES_MS = 5000;

/** The window is closing: nobody is to be told of an error. */
const isRetired = (error: unknown): boolean =>
  error instanceof YoreError && error.code === "EDITOR_RETIRED";

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Page's document as a shared one. Every meeting of the two sends what was
 * typed here first, as an edit of the document this window last had, and then
 * shows what the others made of theirs. Typed text is never written over: when
 * the user types on while a change is on its way in, they meet again.
 */
export function createPageBinding({
  ydoc,
  entry,
  forms,
  trace = () => {},
  onFault = () => {},
}: {
  ydoc: Y.Doc;
  entry: PageShareEntry;
  /** Chooses the form: by what the host holds, or for a guest by what is shared
   *  already, null while nothing is. */
  forms: (options: PageFormOptions, at: PageCheckpoint | null) => PageForm | null;
  trace?: ((...values: unknown[]) => void) | undefined;
  /** A change cannot be sent or shown: none is any more. */
  onFault?: ((error: unknown) => void) | undefined;
}) {
  // The document as this window last had it. An edit is made in it, so that Yjs
  // knows which text the user was typing in, and goes on from there.
  const own = new Y.Doc();
  Y.applyUpdate(own, Y.encodeStateAsUpdate(ydoc), "received");
  const options: PageFormOptions = { ydoc, own, entry, trace };
  let form: PageForm | null = null;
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
    if (!observing || (form && !form.isChangedBy(transaction))) return;
    trace("received", { waiting: received.length });
    showSoon();
  };
  ydoc.on("update", onUpdate);

  /** `own` catches up with the first `count` changes of the others. */
  function take(count: number): void {
    const taken = received.splice(0, count);
    own.transact(() => {
      for (const update of taken) Y.applyUpdate(own, update, "received");
    }, "received");
  }

  function fail(error: unknown): void {
    fault = { error };
    console.error("[page] a change cannot be shared:", error);
    onFault(error);
  }

  /** Has the editor show `content`. Edits it does not take are no reason to end
   *  the sharing: it is given the whole page then. */
  async function give(content: PageContent, at: PageCheckpoint): Promise<string | null> {
    try {
      return await entry.collabReceive(content, at);
    } catch (error) {
      if (!("tree" in content) || !content.edits || isRetired(error)) throw error;
      trace("edits refused", { error: String(error), edits: content.edits.length });
      return entry.collabReceive({ tree: content.tree }, at);
    }
  }

  /** Shows the shared document in the editor, which holds `at`; false when the
   *  user has typed since. */
  async function show(at: PageCheckpoint, form: PageForm): Promise<boolean> {
    const taking = received.length;
    let source: string | null = at.source;
    let content: PageContent | null;
    try {
      content = form.next(at);
      if (content) source = await give(content, at);
    } catch (error) {
      if (isRetired(error)) throw error;
      fail(error);
      throw error;
    }
    if (content) trace("shown", { taken: source !== null });
    if (source === null) return false;
    take(taking);
    form.shown(source, content, at);
    return true;
  }

  async function meet(): Promise<void> {
    let wait = FIRST_WAIT_MS;
    let lateFor = 0;
    for (;;) {
      const at = await entry.collabCheckpointDocument();
      form ??= shareAs(forms(options, null));
      if (!form) {
        // Nothing is shared yet.
        take(received.length);
        return;
      }
      try {
        form.send(at);
      } catch (error) {
        fail(error);
        throw error;
      }
      if (!received.length) return;
      if (await show(at, form)) {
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

  /** Undoes or redoes a step, in the page as it is by then. */
  function act(
    undo: NonNullable<PageForm["undo"]>,
    action: "undo" | "redo",
    step: RichTextHistoryStep | undefined,
  ): Promise<void> {
    if (retired) return Promise.reject(retiredError);
    // One that says no step has none yet. There can be some from before, when it
    // was opened anew.
    const until = step?.id ?? undo.last();
    const work = tail.then(async () => {
      if (fault) throw fault.error;
      // What is typed by now may be the step. It would leave nothing to do again,
      // so for that only what was typed before the key goes first.
      if (action === "undo" || until !== undo.last()) await meet();
      // The sharing has ended since: nothing more would be shown here.
      if (retired) return;
      undo.act(action, until);
      if (received.length) await meet();
    });
    tail = work.catch(() => {});
    return work;
  }

  /** The page is shared in `chosen` from now on. */
  function shareAs(chosen: PageForm | null): PageForm | null {
    const undo = chosen?.undo;
    if (undo && !retired)
      entry.collabHistory({
        history: undo.history,
        onChange: undo.onChange,
        act: (action, step) => act(undo, action, step),
      });
    return chosen;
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
      form = shareAs(forms(options, at));
      own.transact(() => {
        form?.seed(at);
      }, "local-init");
    },
    /** Sends what is typed here; resolves once it is sent and what the others
     *  sent until then is shown. */
    push(): Promise<void> {
      if (retired) return Promise.reject(retiredError);
      return meetNext();
    },
    observe() {
      if (retired) throw retiredError;
      if (observing) return;
      observing = true;
      // Also what was typed since the document was shared goes out now.
      if (received.length || form) showSoon();
    },
    /** Ends the binding once what is typed here is sent and everything the
     *  others sent is in the editor. */
    async unobserve(): Promise<void> {
      if (retired) return tail;
      retired = true;
      const isObserved = observing;
      observing = false;
      ydoc.off("update", onUpdate);
      if (form?.undo) entry.collabHistory(null);
      if (isObserved && received.length) showSoon();
      try {
        await tail;
        if (fault) throw fault.error;
        if (isObserved && received.length)
          throw new Error("Page sharing ended before the last changes could be shown");
      } finally {
        form?.undo?.stop();
        own.destroy();
      }
    },
  };
}
