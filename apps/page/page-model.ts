// Page — pure, DOM-free model: filename→label, the word/char/reading-time
// counters the statusbar shows, and the link/clipart sanitize predicates.
// No widget, no `document` — importable headless under `bun test`
// (page-model.test.ts) and by the no-DOM gate. The contenteditable editor +
// rich-text surface + its wiring live in driver.ts; chrome in view.ts.

import { itemAt } from "../../sdk/std/array.ts";

export const SAVE_DEBOUNCE_MS = 400;

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Page";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Page";
}

// Word + character counts from the editor's plain text (editor.innerText,
// passed in so this stays DOM-free). Empty / whitespace-only → zero.
export function countDoc(text: string): { words: number; chars: number } {
  const trimmed = (text || "").trim();
  if (!trimmed) return { words: 0, chars: 0 };
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  return { words, chars: trimmed.length };
}

/** Counts retained beside the worker's flat text. A plain insertion can update
 * them from the two characters around the caret without rendering the whole
 * document again. Other edits take the full-count path. */
export interface PageCountSnapshot {
  readonly offsetText: string;
  readonly words: number;
  readonly chars: number;
  readonly first: number;
  readonly last: number;
}

export function pageCountSnapshot(renderedText: string, offsetText: string): PageCountSnapshot {
  const { words, chars } = countDoc(renderedText);
  let first = 0;
  while (first < offsetText.length && /\s/u.test(offsetText.charAt(first))) first++;
  let last = offsetText.length;
  while (last > first && /\s/u.test(offsetText.charAt(last - 1))) last--;
  return { offsetText, words, chars, first, last };
}

export function pageCountInserted(
  previous: PageCountSnapshot,
  nextText: string,
  data: string | null,
  caret: number | null,
): PageCountSnapshot | null {
  if (!data || data.length > 64 || /\s/u.test(data) || caret === null) return null;
  const at = caret - data.length;
  const left = itemAt(previous.offsetText, at - 1);
  const right = itemAt(previous.offsetText, at);
  const terminalBreak =
    at === previous.offsetText.length - 1 && right === "\n" && at === previous.last;
  if (
    previous.first === previous.last ||
    nextText.length !== previous.offsetText.length + data.length ||
    at < previous.first ||
    at > previous.last ||
    nextText.slice(at, caret) !== data ||
    (left !== undefined && /\s/u.test(left)) ||
    (right !== undefined && /\s/u.test(right) && !terminalBreak)
  )
    return null;
  return {
    offsetText: nextText,
    words: previous.words,
    chars: previous.chars + data.length,
    first: previous.first,
    last: previous.last + data.length,
  };
}

export function pageCountDeleted(
  previous: PageCountSnapshot,
  nextText: string,
  inputType: string,
  caret: number | null,
): PageCountSnapshot | null {
  if (
    (inputType !== "deleteContentBackward" && inputType !== "deleteContentForward") ||
    caret === null ||
    previous.first === previous.last ||
    nextText.length !== previous.offsetText.length - 1
  )
    return null;
  const at = caret;
  const removed = itemAt(previous.offsetText, at);
  const left = itemAt(previous.offsetText, at - 1);
  const right = itemAt(previous.offsetText, at + 1);
  if (
    at <= previous.first ||
    at >= previous.last ||
    !removed ||
    /\s/u.test(removed) ||
    ((left === undefined || /\s/u.test(left)) && (right === undefined || /\s/u.test(right)))
  )
    return null;
  return {
    offsetText: nextText,
    words: previous.words,
    chars: previous.chars - 1,
    first: previous.first,
    last: previous.last - 1,
  };
}

export function wordsLabel(words: number): string {
  return String(words) + (words === 1 ? " word" : " words");
}
export function charsLabel(chars: number): string {
  return String(chars) + (chars === 1 ? " char" : " chars");
}

// Reading time at ~225 wpm. Sub-minute reads as "<1 min" so a short doc
// doesn't collapse to "0 min".
export function readTimeLabel(words: number): string {
  const mins = words / 225;
  return mins < 1 ? "<1 min" : String(Math.round(mins)) + " min";
}

// Allowlist of safe link protocols. Relative / fragment links and registered
// custom schemes (checked by the caller via hasScheme — Filer's `file:`
// included) pass; javascript:/data:/vbscript: are rejected. `hasScheme` is injected so this stays a pure,
// headless-testable predicate (url-schemes.js pulls in app state).
export function sanitizeLinkUrl(
  raw: string | null | undefined,
  hasCustomScheme: (url: string) => boolean = () => false,
): string | null {
  const url = (raw || "").trim();
  if (!url) return null;
  if (/^(#|\/|\.{0,2}\/)/.test(url)) return url; // relative / fragment
  if (/^(https?|mailto|tel):/i.test(url)) return url;
  if (hasCustomScheme(url)) return url;
  return null;
}

// <img> is only kept if its src is a bundled clipart path or an inline SVG
// data: URL — the editor never inserts arbitrary remote images, so anything
// else came from a hostile paste/peer.
export function isAllowedClipartSrc(src: string | null | undefined): boolean {
  if (!src) return false;
  if (src.startsWith("img/clipart/") || src.startsWith("/img/clipart/")) return true;
  return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(src);
}

// ── Dropped files ──

/** The most bytes a dropped image is embedded with; a larger one is linked. */
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

/** A picture's type from its first bytes (the formats a picture admits:
 *  PNG, JPEG, GIF, WebP), or null — a file's name and record type are not
 *  trusted. */
export function pictureMimeOf(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** The `file:` URL of a path: each segment percent-encoded (Filer opens it). */
export function fileUrlOf(path: string): string {
  return "file://" + path.split("/").map(encodeURIComponent).join("/");
}

const htmlEsc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What a dropped file becomes in a page. */
export interface DroppedFile {
  readonly path: string;
  /** The file's bytes, read only when it may be a picture (null: not read). */
  readonly bytes: Uint8Array | null;
}

/** The markup a dropped file inserts: a picture (the image's bytes in the
 *  document) for a PNG, JPEG, GIF or WebP no larger than PICTURE_MAX_BYTES,
 *  otherwise a link to the file named after it. */
export function dropMarkup(file: DroppedFile): { kind: "picture" | "link"; markup: string } {
  const name = pathLabel(file.path);
  const mime =
    file.bytes && file.bytes.length <= PICTURE_MAX_BYTES ? pictureMimeOf(file.bytes) : null;
  if (file.bytes && mime) {
    const src = `data:${mime};base64,${base64Of(file.bytes)}`;
    // The document's own markup (Clipart's shape in driver.ts), not styling.
    const markup = `<img src="${src}" alt="${htmlEsc(name)}"` + ` class="picture">`;
    return { kind: "picture", markup };
  }
  return {
    kind: "link",
    markup: `<a href="${htmlEsc(fileUrlOf(file.path))}">${htmlEsc(name)}</a>`,
  };
}

/** The history step a drop records. */
export function dropLabel(kinds: readonly ("picture" | "link")[]): string {
  if (kinds.length === 1) return kinds[0] === "picture" ? "Drop Picture" : "Drop File";
  return kinds.every((kind) => kind === "picture") ? "Drop Pictures" : "Drop Files";
}

// ── History panel step names ──

// The editor's `input` events name what the user did (Input Events inputType).
// Typing — letters, Enter, IME — is one kind so a burst of it stays one step.
const INPUT_LABELS: readonly (readonly [RegExp, string])[] = [
  [/^insert(Text|CompositionText|ReplacementText|Paragraph|LineBreak)$/, "Typing"],
  [/^insertFromPaste/, "Paste"],
  [/^insertFromDrop$/, "Drop"],
  [/^deleteByCut$/, "Cut"],
  [/^delete/, "Delete"],
  [/^insertOrderedList$/, "Numbered list"],
  [/^insertUnorderedList$/, "Bulleted list"],
  [/^insertLink$/, "Link"],
  [/^formatBold$/, "Bold"],
  [/^formatItalic$/, "Italic"],
  [/^formatUnderline$/, "Underline"],
  [/^formatStrikeThrough$/, "Strikethrough"],
  [/^formatSuperscript$/, "Superscript"],
  [/^formatSubscript$/, "Subscript"],
  [/^formatJustify(Left|Center|Right|Full)$/, "Align"],
  [/^formatIndent$/, "Indent"],
  [/^formatOutdent$/, "Outdent"],
  [/^formatFontName$/, "Font"],
  [/^formatFontColor$/, "Text color"],
  [/^format/, "Format"],
];

/** Step name for an editor input event, or null (undo/redo, unknown). */
export function pageInputLabel(inputType: string): string | null {
  if (inputType.startsWith("history")) return null;
  for (const [pattern, label] of INPUT_LABELS) if (pattern.test(inputType)) return label;
  return null;
}

const FORMAT_LABELS: Record<string, string> = {
  bold: "Bold",
  italic: "Italic",
  underline: "Underline",
  strikeThrough: "Strikethrough",
  subscript: "Subscript",
  superscript: "Superscript",
  justifyLeft: "Align Left",
  justifyCenter: "Align Center",
  justifyRight: "Align Right",
  insertUnorderedList: "Bulleted list",
  insertOrderedList: "Numbered list",
  outdent: "Outdent",
  indent: "Indent",
  formatBlock: "Paragraph style",
  fontName: "Font",
  fontSize: "Font size",
  foreColor: "Text color",
};

/** Step name for a toolbar formatting command. */
export function pageFormatLabel(command: string): string {
  return FORMAT_LABELS[command] ?? "Format";
}
