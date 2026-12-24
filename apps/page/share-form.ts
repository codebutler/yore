// A page shared as itself (share-document.ts): the binding sends and shows it
// through this. The editor is told which places changed and where the caret
// is then.

import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  checkedRichTextTree,
  richInnerHtml,
  type RichTextTreeNode,
  type RichTextTreePoint,
  type RichTextTreeSelection,
} from "../../sdk/gui/rich-text-codec.ts";
import type { PageCheckpoint, PageForm, PageFormOptions } from "./share-binding.ts";
import { sharedPage, type ShownPage } from "./share-document.ts";
import { editsBetween } from "./share-edits.ts";
import { htmlForm, sharedHtml } from "./share-html.ts";
import { pageUndo, TYPED_HERE } from "./share-undo.ts";
import { type PageSequence, letterAt, pointAt, sequenceOf, treeOf } from "./share-sequence.ts";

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
  const undo = pageUndo(ydoc);
  let source = "";
  let held: ShownPage | null = null;
  /** Where the last Undo or Redo was, until it is shown. */
  let acted: Y.RelativePosition | null = null;
  const hold = (html: string, tree: RichTextTreeNode) => {
    source = html;
    held = mine.shownAs(tree);
  };
  /** Where the selection of `at` is in `tree`, the page of `letters`: at the
   *  letters it was at. Null when one of its ends is not in a text. */
  const moved = (
    { tree: old, selection }: PageCheckpoint,
    tree: RichTextTreeNode,
    { text }: PageSequence,
  ): { readonly from: RichTextTreeSelection; readonly to: RichTextTreeSelection } | null => {
    if (!held || !selection) return null;
    const { sequence, at } = held;
    const anchor = letterAt(old, selection.anchor);
    const focus = letterAt(old, selection.focus);
    if (anchor === null || focus === null) return null;
    const pointOf = (letter: number, isStart: boolean): RichTextTreePoint | null => {
      // What comes in at a caret comes after it, and what comes in at an end of
      // a selection stays outside; a caret stays in its paragraph.
      const side = isStart || letter === 0 || sequence.lines.has(letter - 1) ? "before" : "after";
      const shared = at.get(side === "after" ? letter - 1 : letter);
      const now = shared === undefined ? null : theirs.letterAt(mine.beside(shared, side));
      return now === null ? null : pointAt(tree, text, now);
    };
    const to = {
      anchor: pointOf(anchor, anchor < focus),
      focus: pointOf(focus, focus < anchor),
    };
    return to.anchor && to.focus
      ? { from: selection, to: { anchor: to.anchor, focus: to.focus } }
      : null;
  };
  /** Where the caret goes in `tree` after an Undo or Redo. */
  const actedAt = (tree: RichTextTreeNode, { text }: PageSequence): RichTextTreePoint | null => {
    const letter = acted && theirs.letterAt(acted);
    return letter === null ? null : pointAt(tree, text, letter);
  };
  return {
    undo: {
      ...undo,
      act(action, until) {
        acted = undo.act(action, until);
      },
    },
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
      // Who has typed since then stays where they type.
      acted = null;
      undo.begin(at.step);
      own.transact(() => {
        mine.write(before, sequence);
      }, TYPED_HERE);
      hold(at.source, at.tree);
      trace("send", () => ({
        letters: held?.sequence.text.length,
        isSame: richInnerHtml(treeOf(mine.read())) === richInnerHtml(at.tree),
      }));
    },
    next(at) {
      // One too large to be saved is not shown: the sharing ends, and the page
      // here stays as it is.
      const page = theirs.read();
      const tree = entry.collabAdmit({ tree: checkedRichTextTree(treeOf(page)) });
      if (richInnerHtml(tree) === richInnerHtml(at.tree)) return null;
      const edits = editsBetween(at.tree, tree);
      const caret = actedAt(tree, page);
      const selection =
        caret && at.selection
          ? { from: at.selection, to: { anchor: caret, focus: caret } }
          : moved(at, tree, page);
      return selection ? { tree, edits, selection } : { tree, edits };
    },
    shown(html, content, at) {
      acted = null;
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
