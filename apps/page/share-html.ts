// The form a page was shared in at first: its HTML as one text, and its tree
// beside it for a document that its HTML cannot say whole. Two people who change
// the same markup at once can break it. A page that its own form
// (share-document.ts) cannot say is still shared so, and a host with an older
// Yore shares every page so.

import type { Y } from "../../vendor/yjs/yjs.mjs";
import { applyWordDiff } from "../../sdk/net/yorelink/collab.ts";
import type { PageCheckpoint, PageForm, PageFormOptions, PageReceipt } from "./share-binding.ts";
import { tooLarge } from "./share-size.ts";

/** The shared HTML and tree of `doc`. Older Yore reads only the first. */
export function sharedHtml(doc: Y.Doc) {
  return {
    text: doc.getText("html"),
    /** Its HTML says which text it is the tree of. */
    trees: doc.getMap<PageReceipt>("page-tree-v1"),
  };
}

export function htmlForm({ ydoc, own, entry, trace }: PageFormOptions): PageForm {
  const { text, trees } = sharedHtml(ydoc);
  const mine = sharedHtml(own);
  /** What the editor held at the last meeting; after a change from the others
   *  its tree is not known until it is read again. */
  let last: { readonly source: string; readonly treeBody?: string | undefined } = {
    source: entry.collabRead(),
  };
  /** The last tree that was shown or sent, and the one the editor was given. */
  let known: string | undefined;
  let given: string | undefined;

  const write = ({ html, treeBody }: PageReceipt) => {
    if (treeBody === undefined) return;
    known = treeBody;
    mine.trees.set("snapshot", { html, treeBody });
  };
  /** What is sent of `at`. A page that cannot be written cannot be sent. */
  const writtenOf = (at: PageCheckpoint) => {
    const written = entry.collabWritten(at);
    if (written.treeBody === undefined) throw tooLarge();
    return written;
  };
  return {
    seed(at) {
      const written = writtenOf(at);
      if (written.html) mine.text.insert(0, written.html);
      write(written);
      last = { source: at.source, treeBody: written.treeBody };
    },
    send(at) {
      const written = writtenOf(at);
      const isTyped = at.source !== last.source;
      const isNewTree = last.treeBody !== undefined && written.treeBody !== last.treeBody;
      last = { source: at.source, treeBody: written.treeBody };
      if (!isTyped && !isNewTree) return;
      trace("send", { from: mine.text.length, to: written.html.length });
      own.transact(() => {
        if (isTyped) applyWordDiff(mine.text, mine.text.toString(), written.html);
        write(written);
      }, "local");
    },
    next(at) {
      const html = text.toString();
      const tree = trees.get("snapshot");
      given = tree?.html === html && tree.treeBody !== known ? tree.treeBody : undefined;
      if (given !== undefined) return { html, treeBody: given };
      return html === entry.collabWritten(at).html ? null : { html };
    },
    shown(source, content) {
      known = given ?? known;
      if (content) last = { source };
    },
    isChangedBy(transaction) {
      const changed: ReadonlyMap<unknown, unknown> = transaction.changedParentTypes;
      return changed.has(text) || changed.has(trees);
    },
  };
}
