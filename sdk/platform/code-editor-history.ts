// Names for CodeMirror's undo history (the History panel, via CodeEditor).
//
// CodeMirror keeps its own history and exposes only its depths, so this
// tracker shadows the two stacks with labels: after every update it compares
// the new undo/redo depths with the ones it knows and moves, adds or drops
// labels to match. A new event takes its name from the transaction's
// userEvent ("input.type" → Typing, "input.paste" → Paste, …); an edit that
// CodeMirror folded into the previous event (same depth) keeps that event's
// name. Pure — no CodeMirror import — so it runs under `bun test`.

import type { CodeEditorHistory } from "./renderer/code-editor-contract.ts";

export type { CodeEditorHistory } from "./renderer/code-editor-contract.ts";

/** userEvent for a named whole-document replace the program makes. Not one
 *  of CodeMirror's joinable events, so it never folds into the typing before
 *  it — the restore is its own undo step. */
export const PROGRAM_EDIT_EVENT = "program.replace";

export const EMPTY_CODE_EDITOR_HISTORY: CodeEditorHistory = { undo: [], redo: [] };

/** What one update did to CodeMirror's history. */
export interface CodeEditorHistoryUpdate {
  readonly undoDepth: number;
  readonly redoDepth: number;
  /** The update ran CodeMirror's undo or redo command. */
  readonly direction: "undo" | "redo" | null;
  /** Name for an event this update adds. */
  readonly label: string;
}

// userEvent prefixes, most specific first. CodeMirror's own commands and
// input handlers set these (see @codemirror/view + @codemirror/commands).
const USER_EVENT_LABELS: readonly (readonly [string, string])[] = [
  ["input.paste", "Paste"],
  ["input.drop", "Drop"],
  ["input.complete", "Autocomplete"],
  ["input.indent", "Indent"],
  ["input.replace", "Replace"],
  ["input.copyline", "Copy line"],
  ["input.type", "Typing"],
  ["input", "Typing"],
  ["delete.cut", "Cut"],
  ["delete.dedent", "Outdent"],
  ["delete.line", "Delete line"],
  ["delete", "Delete"],
  ["move.line", "Move line"],
  ["move.drop", "Move"],
];

/** Label for a transaction, given a test for its userEvent. */
export function codeEditorEditLabel(isUserEvent: (event: string) => boolean): string | null {
  for (const [event, label] of USER_EVENT_LABELS) if (isUserEvent(event)) return label;
  return null;
}

let nextId = 1;

/** Apply one update's depths to the tracked labels. Returns the same object
 *  when nothing changed. */
export function trackCodeEditorHistory(
  prev: CodeEditorHistory,
  update: CodeEditorHistoryUpdate,
): CodeEditorHistory {
  const { undoDepth, redoDepth } = update;
  if (prev.undo.length === undoDepth && prev.redo.length === redoDepth) return prev;
  const undo = [...prev.undo];
  const redo = [...prev.redo];
  // An undo/redo carries events across without renaming them.
  if (update.direction === "undo") {
    while (undo.length > undoDepth && redo.length < redoDepth) redo.unshift(undo.pop()!);
  } else if (update.direction === "redo") {
    while (redo.length > redoDepth && undo.length < undoDepth) undo.push(redo.shift()!);
  } else if (undoDepth > undo.length) {
    // A new event: the redo side is gone.
    redo.length = 0;
    while (undo.length < undoDepth) undo.push({ id: nextId++, label: update.label });
  }
  // Reconcile anything the moves did not explain (the history's own length
  // limit drops the oldest events; a history reset empties both sides).
  while (undo.length > undoDepth) undo.shift();
  while (undo.length < undoDepth) undo.unshift({ id: nextId++, label: "Edit" });
  while (redo.length > redoDepth) redo.pop();
  while (redo.length < redoDepth) redo.push({ id: nextId++, label: "Edit" });
  return { undo, redo };
}
