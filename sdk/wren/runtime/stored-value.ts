// The Properties rows whose stored text stands for a value: a colour, a font,
// the sides of a padding or margin. Text that cannot be read (a misspelt name
// in a hand-edited file) stays in the project as it was written; the row is
// drawn as if it were not set, and the project's problems name it.

import { Color } from "../../std/color.ts";
import { Font } from "../../std/font.ts";
import { Insets } from "../../std/insets.ts";
import type { PropValue } from "./form-model.ts";

interface StoredKind {
  /** The value the text stands for, or null. */
  readonly read: (text: string) => object | null;
  /** How such a text is written, for the problem list. */
  readonly how: string;
}

const STORED_KINDS: ReadonlyMap<string, StoredKind> = new Map<string, StoredKind>([
  [
    "color",
    {
      read: (text) => Color.parse(text),
      how: 'Write a theme colour ("accent") or a hex ("#336699").',
    },
  ],
  [
    "font",
    {
      read: (text) => Font.parse(text),
      how: 'Write the face, the size, then the styles: "default 14px bold".',
    },
  ],
  [
    "insets",
    { read: (text) => Insets.parse(text), how: 'Write one to four numbers of pixels: "12 14".' },
  ],
]);

/** How the text of a row of `kind` is written when `value` cannot be read as
 *  one, or null when it can (or the row is not set). */
export function unreadHint(kind: string | undefined, value: PropValue | undefined): string | null {
  const stored = kind === undefined ? undefined : STORED_KINDS.get(kind);
  if (!stored || typeof value !== "string" || value.trim() === "") return null;
  return stored.read(value) ? null : stored.how;
}
