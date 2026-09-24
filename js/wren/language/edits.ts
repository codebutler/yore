// A rename plan's edits as a CodeEditor applies them — pure, shared by every
// Wren editor that applies a plan (Scribe, Slide, Wrench's refactor.ts).

import type { CodeEditorTextEdit } from "../../../sdk/gui/toolkit.ts";
import type { TextEdit } from "./types.ts";

/** The service's edits as CodeEditor spans, 1-based (a rename's are one
 *  line each; a code action's may span lines). */
export function editorEdits(edits: readonly TextEdit[]): CodeEditorTextEdit[] {
  return edits.map((e) => ({
    line: e.line,
    col: e.col,
    endLine: e.endLine ?? e.line,
    endCol: e.endCol,
    text: e.text,
  }));
}
