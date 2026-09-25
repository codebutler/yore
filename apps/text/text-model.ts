// text-model.ts — Text's pure, DOM-free logic: filename → preview kind /
// editor language, the status-bar counters, and the preview-HTML build. No
// widget, VFS, or DOM here (bun-testable leaf per the toolkit rule); the view
// consumes these, index.ts drives them.

import { mdToHtml, wrapMarkdownHtml } from "../../../sdk/lib/markdown.ts";
import type { CodeEditorLanguage } from "../../../sdk/platform/renderer/types.ts";

// Editor/preview split, stored as the editor's fraction of the row width so it
// adapts to window resizes. Shared across all preview windows (the SplitView
// ratio persistKey).
export const SPLIT_KEY = "yore.text.previewSplit";
/** Word Wrap (the titlebar menu's check row): one setting for every Text
 *  window, off until the user turns it on — Notepad's default. */
export const WORD_WRAP_KEY = "yore.text.wordWrap";
export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;
export const SPLIT_DEFAULT = 0.5;

export const SAVE_DEBOUNCE_MS = 400;
export const PREVIEW_DEBOUNCE_MS = 200;

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Text";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Text";
}

export type PreviewKind = "md" | "html" | null;

// Which kind of live preview a name warrants, by extension. `.md` renders
// through the shared markdown converter; `.html` is shown verbatim. Any other
// extension (or empty) → no preview. Works on either a full VFS path or a bare
// filename — collab peers pass the host's docName here.
export function previewKindForPath(path: string | null | undefined): PreviewKind {
  if (!path) return null;
  const lower = path.toLowerCase();
  if (lower.endsWith(".md")) return "md";
  if (lower.endsWith(".html")) return "html";
  return null;
}

// Editor language (CodeEditor's `language`) keyed off the file extension —
// mirrors previewKindForPath so the editor highlights what the preview pane
// renders, plus the code files Text opens without a preview (.json, .wren).
// null = plain text.
export function languageForPath(path: string | null | undefined): CodeEditorLanguage {
  const kind = previewKindForPath(path);
  if (kind === "md") return "markdown";
  if (kind === "html") return "html";
  const ext = /\.([a-z0-9]+)$/i.exec(path ?? "")?.[1]?.toLowerCase();
  return ext === "json" ? "json" : ext === "wren" ? "wren" : null;
}

// Render the editor's text into the sandboxed preview iframe's srcdoc. Both
// kinds go through the shared page chrome (wrapMarkdownHtml) — markdown is
// converted first; HTML is embedded as-is. Wrapping the HTML too (rather than
// the old verbatim srcdoc) matches Surf/Spin's `.html` handling and, more to
// the point, gives the preview our custom scrollbar + tokens/fonts instead of
// the native browser bar.
export function previewHtml(kind: PreviewKind, text: string): string {
  return wrapMarkdownHtml(kind === "md" ? mdToHtml(text) : text);
}

export interface StatusCounts {
  line: number;
  col: number;
  words: number;
  chars: number;
}

// Word/char counts + the caret's line/col, from the document text and caret
// offset. The caller supplies the caret line/col (CodeMirror already knows it);
// this owns the "count words" + pluralization the status bar shows.
export function statusCounts(text: string, line: number, col: number): StatusCounts {
  const trimmed = text.trim();
  return {
    line,
    col,
    words: trimmed ? trimmed.split(/\s+/).length : 0,
    chars: text.length,
  };
}

export function lineColLabel(c: StatusCounts): string {
  return `Line ${c.line}, Col ${c.col}`;
}
export function wordsLabel(c: StatusCounts): string {
  return `${c.words} ${c.words === 1 ? "word" : "words"}`;
}
export function charsLabel(c: StatusCounts): string {
  return `${c.chars} ${c.chars === 1 ? "char" : "chars"}`;
}
