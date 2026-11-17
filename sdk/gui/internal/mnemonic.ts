// Access keys — an `&` in a caption. `&Save` shows "Save" with the S
// underlined, and Alt+S does what clicking the control does (a Label that
// labels a control moves the focus to it). `&&` is one ampersand, and an `&`
// before anything but a letter or digit is shown as written, so "Save &
// Publish" needs no escaping. Button, Checkbox, Radio, menu rows and a
// Label with `labelFor` follow this one rule; the window's kernel acts on the
// key (widget-kernel.ts's access-key default).
//
// Pure and DOM-free: the caption is lowered to runs, and its key travels in
// the widget's semantics (`accessKey`).

import { run, type Run, type StyledContent } from "../styled-text.ts";
import { itemAt, requiredItem } from "../../std/array.ts";

export interface CaptionPart {
  readonly text: string;
  readonly underline: boolean;
}

export interface Mnemonic {
  readonly parts: readonly CaptionPart[];
  /** The access key, lowercased; null when the caption has none. */
  readonly key: string | null;
}

const KEY = /^[\p{L}\p{N}]$/u;

/** Split a caption on its first `&x`. A later `&x` shows its letter without
 *  the ampersand, as Windows does; `&&` is one `&`; an `&` before anything
 *  that is not a letter or digit (a space, the end) is kept as written. */
export function parseMnemonic(caption: string): Mnemonic {
  const parts: CaptionPart[] = [];
  let key: string | null = null;
  let text = "";
  const chars = Array.from(caption);
  for (let i = 0; i < chars.length; i++) {
    const ch = requiredItem(chars, i);
    const next = itemAt(chars, i + 1);
    if (ch !== "&" || next === undefined) {
      text += ch;
      continue;
    }
    if (next === "&") {
      text += "&";
      i++;
      continue;
    }
    if (!KEY.test(next)) {
      text += ch;
      continue;
    }
    i++;
    if (key !== null) {
      text += next;
      continue;
    }
    if (text) parts.push({ text, underline: false });
    text = "";
    parts.push({ text: next, underline: true });
    key = next.toLowerCase();
  }
  if (text) parts.push({ text, underline: false });
  return { parts, key };
}

/** The caption as the user reads it (no marking ampersands). */
export function captionText(caption: string): string {
  return parseMnemonic(caption)
    .parts.map((p) => p.text)
    .join("");
}

/** Text a caption shows literally: every `&` doubled (a file's name in a
 *  menu row). */
export function literalCaption(text: string): string {
  return text.replaceAll("&", "&&");
}

/** A caption as a widget shows it: a plain string's access key underlined
 *  (and the key), runs as they are (styled text carries no access key). */
export function captionContent(value: StyledContent): {
  readonly content: StyledContent;
  readonly key: string | null;
} {
  if (typeof value !== "string") return { content: value, key: null };
  const { parts, key } = parseMnemonic(value);
  if (key === null) return { content: parts.map((p) => p.text).join(""), key };
  const content: (string | Run)[] = parts.map((p) =>
    p.underline ? run(p.text).underline() : p.text,
  );
  return { content, key };
}
