// Whether the user is in the middle of something in a document window that is
// not in the document yet: the file as another program wrote it waits then.
import { isAsked } from "../../../gui/internal/open-questions.ts";
import type { DocWin } from "../model.ts";

/** A dialog waits for its answer, which may go into an object of the document
 *  there is now, or a word is being composed. */
export function busyIn(win: DocWin): () => boolean {
  const isComposing = composingIn(win);
  return () => isComposing() || isAsked(win);
}

/** So long after the last key a word may still be composed. */
const COMPOSES_MS = 30_000;

/** Whether the user is composing a word in `win` with an input method: it is
 *  not in the document yet, and showing the file would drop it. The keys say so;
 *  the one that ends the word is let go after it. */
export function composingIn(win: Pick<DocWin, "onKeyStroke">): () => boolean {
  let since = -Infinity;
  win.onKeyStroke(({ composing }) => {
    since = composing ? performance.now() : -Infinity;
  });
  return () => performance.now() - since < COMPOSES_MS;
}
