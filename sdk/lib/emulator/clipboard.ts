// What the clipboard has for a guest that is given it by itself, when its
// window comes to the front.
import { clipboardHoldsSecret } from "../../platform/clipboard.ts";
import { readSystemClipboard } from "../../system/clipboard.ts";

/** The clipboard's text, or null when there is none, or none to give: a
 *  password somebody copied to paste once is no guest's to have. */
export async function readClipboardForGuest(): Promise<string | null> {
  if (await clipboardHoldsSecret()) return null;
  const text = await readSystemClipboard();
  // One may have been copied while it was read.
  return (await clipboardHoldsSecret()) ? null : text;
}
