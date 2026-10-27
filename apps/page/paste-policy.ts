// Page's paste policy for text the clipboard gave as plain text: the paste key
// (with no markup on the clipboard) and the Paste command (a menu row, the
// palette) ask it the same question, so they behave the same.

import type { RichTextPasteSample, RichTextPasteVerdict } from "../../sdk/gui/toolkit.ts";
import { fromExternalLink } from "../../sdk/system/urls.ts";

/** The verdict for plain-text paste, or null when the default applies.
 *  `explain` says why a command pasted nothing. */
export function plainPasteVerdict(
  sample: RichTextPasteSample,
  explain: (message: string) => void,
  internalLink: (text: string) => string | null = fromExternalLink,
): RichTextPasteVerdict | null {
  if (sample.command && !sample.text) {
    explain("Nothing to paste, or the clipboard is not available to Page.");
    return "cancel";
  }
  // A web link to an internal URL comes back as the internal URL. Markup on the
  // clipboard keeps its rich paste; Shift pastes the text as it is.
  if (!sample.html && !sample.shift) {
    const internal = internalLink(sample.text.trim());
    if (internal) return { insertText: internal };
  }
  return null;
}
