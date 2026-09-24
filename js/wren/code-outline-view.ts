// The code Outline — a Tree of a Wren text's classes and their members
// (js/wren/outline.ts's `codeOutline`), shared by Wrench's Outline panel and
// Scribe's Outline rail. A click puts the caret on the row's line without
// taking the keyboard (arrow keys stay in the tree); a double-click or Enter
// goes there. The row holding the caret is the selected one.

import { Tree, computed, effect, untrack, type ReadSignal } from "../../sdk/gui/toolkit.ts";
import { codeOutline } from "./outline.ts";

export interface CodeOutlineTreeOpts {
  /** The text to outline; null shows nothing. */
  readonly source: ReadSignal<string | null>;
  /** The editor's caret line, 1-based (the selected row follows it). */
  readonly caretLine: ReadSignal<number>;
  /** Put the caret on `line`; `focus` hands the editor the keyboard. */
  reveal(line: number, focus: boolean): void;
}

export function codeOutlineTree(opts: CodeOutlineTreeOpts): Tree {
  // Parsed once per text, not once per caret move.
  const outlined = computed(() => {
    const source = opts.source.get();
    return source === null ? null : codeOutline(source);
  });
  const go = (id: string, focus: boolean) => {
    const line = untrack(() => outlined.get())?.lines.get(id);
    if (line) opts.reveal(line, focus);
  };
  const tree = new Tree()
    .ariaLabel("Code Outline")
    .onSelect((id) => go(id, false))
    .onActivate((id) => go(id, true));
  tree.own(
    effect(() => {
      const o = outlined.get();
      const caret = opts.caretLine.get();
      untrack(() => {
        if (!o) {
          tree.nodes([]).value(null);
          return;
        }
        tree
          .nodes(o.nodes)
          .expanded(o.nodes.map((n) => n.id))
          .value(o.rowAt(caret));
      });
    }),
  );
  return tree;
}
