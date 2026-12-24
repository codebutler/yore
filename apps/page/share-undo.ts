// Undo and Redo in a page that is shared as itself (share-document.ts). They
// take back what was changed here, wherever that is by now, and leave what the
// others did. A step that no longer shows, as when somebody deleted the words it
// changed, is passed over.
//
// A key is pressed before its step is taken: the page has to come together with
// the shared one first. What is typed in between is not what the key was for, so
// the number of the step the editor was in then is told with it. They rise.

import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  richInnerHtml,
  type RichTextHistory,
  type RichTextHistoryStep,
} from "../../sdk/gui/rich-text-codec.ts";
import { sharedPage } from "./share-document.ts";
import { treeOf, type PageSequence } from "./share-sequence.ts";

/** The origin of what is typed here. */
export const TYPED_HERE = "local";
/** What a step is called that the editor has no name for. */
const UNNAMED = "Edit";
const STEP = "step";
interface Taken {
  /** As History shows it. */
  readonly step: RichTextHistoryStep;
  /** The editor's own number of it. */
  readonly edit: number;
}

export interface PageUndo {
  history: () => RichTextHistory;
  /** What is written next is in this step. Without one it is a step of its own. */
  begin: (step: RichTextHistoryStep | undefined) => void;
  /** The editor's number of the step written last. */
  last: () => number;
  /** Takes one step back, or does it again. What is in a step with a higher
   *  number than `until` was done after that was asked for. Answers with the place
   *  the step is at; null where there was none that shows. */
  act: (action: "undo" | "redo", until: number) => Y.RelativePosition | null;
  /** Calls `handler` after each change of `history`. */
  onChange: (handler: () => void) => void;
  stop: () => void;
}

export function pageUndo(doc: Y.Doc): PageUndo {
  const page = sharedPage(doc);
  const { text, nodes } = page.types;
  const listeners = new Set<() => void>();
  let count = 0;
  let current: RichTextHistoryStep | undefined;
  let written = 0;
  const manager = new Y.UndoManager([text, nodes], {
    trackedOrigins: new Set([TYPED_HERE]),
    // The editor says where a step ends, not the time.
    captureTimeout: Infinity,
    // Which element a block is stays known: somebody else may have split it.
    deleteFilter: ({ parentSub }) => parentSub === null || parentSub.includes(" "),
  });
  type Item = (typeof manager.undoStack)[number];
  const takenOf = ({ meta }: Item) => meta.get(STEP) as Taken | undefined;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const name = ({ stackItem }: { readonly stackItem: Item }) => {
    const acted = manager.currStackItem;
    if (acted) {
      // Undone or done again, it stays the step it was.
      stackItem.meta.set(STEP, takenOf(acted));
      return;
    }
    const was = takenOf(stackItem)?.step;
    const label = current?.label ?? UNNAMED;
    if (was?.label === label) return;
    const taken: Taken = { step: { id: was?.id ?? ++count, label }, edit: current?.id ?? 0 };
    stackItem.meta.set(STEP, taken);
    changed();
  };
  manager.on("stack-item-added", name);
  manager.on("stack-item-updated", name);

  const actOn = (action: "undo" | "redo"): Y.RelativePosition | null => {
    const before = page.read();
    const html = richInnerHtml(treeOf(before));
    const done = action === "undo" ? "redoStack" : "undoStack";
    let after = before;
    let isTaken = manager[action]() !== null;
    if (!isTaken) return null;
    while (isTaken) {
      after = page.read();
      if (richInnerHtml(treeOf(after)) !== html) break;
      // Nobody would see it done the other way either.
      manager[done].pop();
      isTaken = manager[action]() !== null;
    }
    // What is typed after it is a new step.
    current = undefined;
    changed();
    const place = isTaken ? lastChange(before, after) : null;
    return place === null ? null : page.caretAt(place, after);
  };

  return {
    history: () => {
      const steps = (stack: readonly Item[]) =>
        stack.map((item) => takenOf(item)?.step ?? { id: 0, label: UNNAMED });
      return { undo: steps(manager.undoStack), redo: steps(manager.redoStack).reverse() };
    },
    begin(step) {
      if (!step || step.id !== current?.id) manager.stopCapturing();
      current = step;
      if (!step) return;
      if (step.id < written)
        // An editor that is opened anew counts from the start: all else is older.
        for (const item of manager.undoStack) {
          const taken = takenOf(item);
          if (taken) item.meta.set(STEP, { ...taken, edit: 0 });
        }
      written = step.id;
    },
    last: () => written,
    act(action, until) {
      const { undoStack } = manager;
      const since = undoStack.findIndex((item) => (takenOf(item)?.edit ?? 0) > until);
      if (action === "redo" || since < 0) return actOn(action);
      // Typed after the key was pressed, it stays, as if it was typed after the
      // step was taken back: then there is nothing to do again.
      const later = undoStack.splice(since);
      actOn(action);
      undoStack.push(...later);
      manager.clear(false, true);
      changed();
      // The caret stays where it was typed.
      return null;
    },
    onChange(handler) {
      listeners.add(handler);
    },
    stop() {
      manager.destroy();
      listeners.clear();
    },
  };
}

/** Where the last of what differs between two pages is in the second: behind the
 *  letters, or at the end of the paragraph. Null where nothing does. */
function lastChange(before: PageSequence, after: PageSequence): number | null {
  const old = marksOf(before);
  const now = marksOf(after);
  let same = 0;
  while (same < now.length && old.at(-1 - same) === now.at(-1 - same)) same++;
  const end = now.length - same;
  if (!end && old.length === now.length) return null;
  let start = 0;
  while (start < end && old[start] === now[start]) start++;
  // Where only something went, the caret is before what follows, unless that was
  // the end of the page.
  const isGone = start === end && end < now.length;
  return end && !isGone && after.lines.has(end - 1) ? end - 1 : end;
}

/** Each letter of a page with all that is said of it. */
function marksOf({ text, runs, lines, atoms }: PageSequence): string[] {
  const said = text.split("");
  const add = (at: number, more: string) => {
    said[at] = `${said[at] ?? ""}${more}`;
  };
  for (const { from, to, look } of runs) {
    const more = JSON.stringify(look);
    for (let at = from; at < to; at++) add(at, more);
  }
  for (const [at, path] of lines) add(at, JSON.stringify(path));
  for (const [at, node] of atoms) add(at, JSON.stringify(node));
  return said;
}
