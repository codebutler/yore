// A page shared as itself (share-document.ts): the binding sends and shows it
// through this. The editor still takes every change as a whole page.

import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  checkedRichTextTree,
  richInnerHtml,
  type RichTextTreeNode,
} from "../../sdk/gui/rich-text-codec.ts";
import type { PageCheckpoint, PageForm, PageFormOptions } from "./share-binding.ts";
import { sharedPage, type ShownPage } from "./share-document.ts";
import { htmlForm, sharedHtml } from "./share-html.ts";
import { sequenceOf, treeOf } from "./share-sequence.ts";

/** Whether `tree` is the same page after it was shared. One too deep or too
 *  large to be read is not. */
export function canBeShared(tree: RichTextTreeNode): boolean {
  try {
    const page = sharedPage(new Y.Doc());
    page.seed(sequenceOf(tree));
    return richInnerHtml(checkedRichTextTree(treeOf(page.read()))) === richInnerHtml(tree);
  } catch {
    return false;
  }
}

export function pageForm({ ydoc, own, entry, trace }: PageFormOptions): PageForm {
  const theirs = sharedPage(ydoc);
  const mine = sharedPage(own);
  let source = "";
  let held: ShownPage | null = null;
  const hold = (html: string, tree: RichTextTreeNode) => {
    source = html;
    held = mine.shownAs(tree);
  };
  return {
    seed(at) {
      mine.seed(sequenceOf(at.tree));
      hold(at.source, at.tree);
    },
    send(at) {
      if (!held || at.source === source) return;
      const before = held;
      const sequence = sequenceOf(at.tree, before.sequence);
      // Nobody could show one that is too large, so it is not sent.
      checkedRichTextTree(treeOf(sequence));
      own.transact(() => {
        mine.write(before, sequence);
      }, "local");
      hold(at.source, at.tree);
      trace("send", () => ({
        letters: held?.sequence.text.length,
        isSame: richInnerHtml(treeOf(mine.read())) === richInnerHtml(at.tree),
      }));
    },
    next(at) {
      // One too large to be saved is not shown: the sharing ends, and the page
      // here stays as it is.
      const tree = entry.collabAdmit({ tree: checkedRichTextTree(treeOf(theirs.read())) });
      return richInnerHtml(tree) === richInnerHtml(at.tree) ? null : { tree };
    },
    shown(html, content, at) {
      const given = content && "tree" in content ? content.tree : at.tree;
      // An editor can put something of its own to what it is given. That is not
      // shared: each of the others has it already.
      hold(html, richInnerHtml(given) === html ? given : entry.collabAdmit({ html }));
    },
    isChangedBy: theirs.isChangedBy,
  };
}

/** The form a page is shared in: a host has `at`, a guest what is shared. */
export function choosePageForm(
  options: PageFormOptions,
  at: PageCheckpoint | null,
): PageForm | null {
  const { ydoc, trace } = options;
  if (at ? canBeShared(at.tree) : sharedPage(ydoc).isHere()) return pageForm(options);
  if (!at && !hasHtml(ydoc)) return null;
  // Two people who change the same words at once are less safe so. The page is
  // one that cannot be said otherwise, or the host has an older Yore.
  trace("shared the old way, as HTML", { role: at ? "host" : "guest" });
  return htmlForm(options);
}

function hasHtml(ydoc: Y.Doc): boolean {
  const { text, trees } = sharedHtml(ydoc);
  // A host writes this mark beside HTML for guests with an older Yore: its page
  // is still on its way.
  const mark: { readonly html: string | null } | undefined = trees.get("snapshot");
  return mark ? mark.html !== null : text.length > 0;
}
