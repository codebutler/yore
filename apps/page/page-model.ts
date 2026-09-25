// Page — pure, DOM-free model: filename→label, the word/char/reading-time
// counters the statusbar shows, and the link/clipart sanitize predicates.
// No widget, no `document` — importable headless under `bun test`
// (page-model.test.ts) and by the no-DOM gate. The contenteditable editor +
// rich-text surface + its wiring live in driver.ts; chrome in view.ts.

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

export function wordsLabel(words: number): string {
  return words + (words === 1 ? " word" : " words");
}
export function charsLabel(chars: number): string {
  return chars + (chars === 1 ? " char" : " chars");
}

// Reading time at ~225 wpm. Sub-minute reads as "<1 min" so a short doc
// doesn't collapse to "0 min".
export function readTimeLabel(words: number): string {
  const mins = words / 225;
  return mins < 1 ? "<1 min" : Math.round(mins) + " min";
}

// Allowlist of safe link protocols. Relative / fragment links and registered
// custom schemes (checked by the caller via hasScheme) pass; javascript:/data:/
// vbscript:/file: are rejected. `hasScheme` is injected so this stays a pure,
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
