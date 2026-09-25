// Access keys — an `&` in a control's Text. `&Save` shows "Save" with the S
// underlined, and Alt+S at run time does what clicking the control does
// (a Label's access key moves the focus to the next control in Tab order).
// `&&` is a literal ampersand. The parse is pure; `paintCaption` puts the
// parts on a widget as spans, so no renderer knows about mnemonics.

import { Span, type Widget } from "../../../sdk/gui/toolkit.ts";

export interface CaptionPart {
  readonly text: string;
  readonly underline: boolean;
}

export interface Mnemonic {
  readonly parts: readonly CaptionPart[];
  /** The access key, lowercased; null when the caption has none. */
  readonly key: string | null;
}

/** Split a caption on its first `&x`. Later `&x` pairs show the letter
 *  without the ampersand, as Windows does; `&&` is one `&`; a trailing `&`
 *  is kept as written. */
export function parseMnemonic(caption: string): Mnemonic {
  const parts: CaptionPart[] = [];
  let key: string | null = null;
  let run = "";
  for (let i = 0; i < caption.length; i++) {
    const ch = caption[i]!;
    if (ch !== "&" || i === caption.length - 1) {
      run += ch;
      continue;
    }
    const next = caption[i + 1]!;
    i++;
    if (next === "&") {
      run += "&";
      continue;
    }
    if (key !== null || next === "\n" || next === " ") {
      run += next;
      continue;
    }
    if (run) parts.push({ text: run, underline: false });
    run = "";
    parts.push({ text: next, underline: true });
    key = next.toLowerCase();
  }
  if (run) parts.push({ text: run, underline: false });
  return { parts, key };
}

/** The caption as the user reads it (no ampersands). */
export function captionText(caption: string): string {
  return parseMnemonic(caption)
    .parts.map((p) => p.text)
    .join("");
}

/** Show `caption` on `widget`: plain text, or spans with the access key
 *  underlined. `use` false shows the caption literally (a Label with
 *  UseMnemonic off). Replaced spans are disposed. */
export function paintCaption(widget: Widget, caption: string, use = true): void {
  const old = [...widget.childNodes];
  const mnemonic = use ? parseMnemonic(caption) : null;
  if (!mnemonic || mnemonic.key === null) {
    widget.replaceChildren([]).text(mnemonic ? captionText(caption) : caption);
  } else {
    widget
      .text("")
      .replaceChildren(
        mnemonic.parts.map((p) => (p.underline ? new Span(p.text).underline() : new Span(p.text))),
      );
  }
  for (const node of old) node.dispose();
}
