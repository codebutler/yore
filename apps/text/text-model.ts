// text-model.ts — Text's pure, DOM-free logic: filename → preview kind /
// editor language, the status-bar counters, and the preview-HTML build. No
// widget, VFS, or DOM here (bun-testable leaf per the toolkit rule); the view
// consumes these, index.ts drives them.

import { wrapMarkdownHtml } from "../../sdk/lib/markdown.ts";
import type { CodeEditorLanguage } from "../../sdk/gui/canvas.ts";
import { TAB_SIZE } from "../../sdk/std/tabs.ts";
import { looksBinaryContent } from "../../sdk/system/files/binary.ts";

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
/** UTF-8 bytes, not JavaScript UTF-16 code units. */
export const MARKDOWN_AUTO_PREVIEW_LIMIT_BYTES = 512 * 1024;
/** Beyond this UTF-16 size, edits keep the manually enabled preview as a snapshot. */
export const LIVE_MARKDOWN_PREVIEW_LIMIT_UNITS = 128 * 1024;

/** Admission is evaluated when a file opens or is replaced, never per keystroke. */
export function markdownPreviewNotice(text: string): string | null {
  const bytes = new TextEncoder().encode(text);
  if (looksBinaryContent(bytes))
    return "This does not look like text. Click the eye to preview it anyway.";
  if (bytes.length > MARKDOWN_AUTO_PREVIEW_LIMIT_BYTES)
    return "This file is large. Click the eye to preview it.";
  return null;
}

/** A larger file is refused before its bytes are read. */
export const FILE_LIMIT_BYTES = 256 * 1024 * 1024;
/** A shorter line costs too little to count. */
export const LONG_LINE_UNITS = 16 * 1024;
/** What an editor may have laid out at once: the lines in view, and those it
 *  keeps from scrolling. */
const LINES_LAID_OUT = 128;
/** Characters of one line. Each key lays its line out again, whole: 0.1 s for a
 *  line this long on a fast computer, some 0.8 s on a slow one. */
export const LONG_LINE_LIMIT_UNITS = 256 * 1024;
/** Characters of the longest lines together, which may all be laid out at
 *  once: Text took 0.8 to 0.9 GB with this many in one line. */
export const LONG_LINES_LIMIT_UNITS = 1024 * 1024;

/** The most a text of `length` can take when laid out: each character may be a
 *  tab, which is drawn as spaces. */
export const mostLaidOut = (length: number): number => length * TAB_SIZE;

function laidOut(line: string): number {
  let tabs = 0;
  for (let at = line.indexOf("\t"); at >= 0; at = line.indexOf("\t", at + 1)) tabs++;
  return line.length + tabs * (TAB_SIZE - 1);
}

/** Whether the lines of `text` can be laid out, and typed in, on any computer. A
 *  large file of ordinary lines can: only what shows is laid out. */
export function linesFit(text: string): boolean {
  if (mostLaidOut(text.length) <= LONG_LINE_LIMIT_UNITS) return true;
  const long: number[] = [];
  for (let from = 0; from <= text.length; ) {
    const newline = text.indexOf("\n", from);
    const to = newline < 0 ? text.length : newline;
    // A lone CR ends a line too.
    if (mostLaidOut(to - from) >= LONG_LINE_UNITS)
      for (const line of text.slice(from, to).split("\r")) {
        const units = laidOut(line);
        if (units > LONG_LINE_LIMIT_UNITS) return false;
        if (units >= LONG_LINE_UNITS) long.push(units);
      }
    from = to + 1;
  }
  long.sort((a, b) => b - a);
  const units = long.slice(0, LINES_LAID_OUT).reduce((sum, length) => sum + length, 0);
  return units <= LONG_LINES_LIMIT_UNITS;
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Text";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Text";
}

/** Whether `getEntry()`'s document is the one being read aloud. Reads the
 *  speaking signal first, every time: a window's entry is only known after it
 *  mounts, and a derivation that bailed out before reading the signal would
 *  never learn that speech started. */
export function isReadingAloud<T>(
  speaking: { get(): T | null },
  getEntry: () => T | undefined,
): boolean {
  const current = speaking.get();
  const entry = getEntry();
  return !!entry && current === entry;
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

// Markdown stays a semantic document; only authored HTML uses a web view.
export type TextPreview = { kind: "md"; source: string } | { kind: "html"; html: string };

export function previewDocument(kind: Exclude<PreviewKind, null>, text: string): TextPreview {
  return kind === "md" ? { kind, source: text } : { kind, html: wrapMarkdownHtml(text) };
}

export interface StatusCounts {
  line: number;
  col: number;
  words: number | null;
  chars: number;
}

// Word/char counts + the caret's line/col, from the document text and caret
// offset. The caller supplies the caret line/col (CodeMirror already knows it);
// this owns the "count words" + pluralization the status bar shows.
export function statusCounts(text: string, line: number, col: number): StatusCounts {
  // Splitting a multi-megabyte buffer into words on every keystroke is a
  // substantial main-thread allocation. Keep the cheap caret/char counters.
  if (text.length > LIVE_MARKDOWN_PREVIEW_LIMIT_UNITS)
    return { line, col, words: null, chars: text.length };
  const trimmed = text.trim();
  return {
    line,
    col,
    words: trimmed ? trimmed.split(/\s+/).length : 0,
    chars: text.length,
  };
}

export function lineColLabel(c: StatusCounts): string {
  return `Line ${String(c.line)}, Col ${String(c.col)}`;
}
export function wordsLabel(c: StatusCounts): string {
  if (c.words === null) return "Word count paused";
  return `${String(c.words)} ${c.words === 1 ? "word" : "words"}`;
}
export function charsLabel(c: StatusCounts): string {
  return `${String(c.chars)} ${c.chars === 1 ? "char" : "chars"}`;
}
