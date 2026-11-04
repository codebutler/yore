// shortcut-glyphs.ts — a shortcut hint ("⇧⌘Z", "Ctrl+Shift+P") as styled
// text for a row's end. The UI face has no ⌘ ⌥ ⇧ ⌃ or key arrows, so those
// fell back to a vector symbol font beside the pixel letters; here each is a
// pixel key-cap glyph (img/icons/yore/key-*.svg) drawn inline at the text's
// size, and the rest stays text. Pure: the Command Palette's rows and the
// menus' share it.

import { icon, type Run } from "../styled-text.ts";

/** The key-cap glyph for each character `formatShortcut` writes that the
 *  UI face lacks. */
const KEY_GLYPHS: Readonly<Record<string, string>> = {
  "⌘": "key-command",
  "⌥": "key-option",
  "⇧": "key-shift",
  "⌃": "key-control",
  "↑": "key-up",
  "↓": "key-down",
  "←": "key-left",
  "→": "key-right",
  "↩": "key-return",
  "⇥": "key-tab",
  "⌫": "key-delete-left",
  "⌦": "key-delete-right",
  "⎋": "key-escape",
};

/** A hint's runs: its key symbols as pixel glyphs, everything else as text. */
export function shortcutContent(hint: string): (string | Run)[] {
  const parts: (string | Run)[] = [];
  let text = "";
  for (const character of hint) {
    const glyph = KEY_GLYPHS[character];
    if (!glyph) {
      text += character;
      continue;
    }
    if (text) parts.push(text);
    text = "";
    parts.push(icon(glyph));
  }
  if (text) parts.push(text);
  return parts;
}
