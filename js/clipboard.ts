// Central clipboard helper + the "magic" that keeps internal URLs
// portable. Copying an internal URL writes the external web link to the
// system clipboard; pasting an external web link drops the internal URL
// back in. We hook our own copy helper plus the PC tab's copy/paste
// events — not the OS clipboard globally — which is exactly the
// PC↔system boundary we want.

/**
 * Reads and replaces the text on the system clipboard, the one Copy and Paste use in every app.
 *
 * Both calls wait for the browser, so the script pauses until the clipboard
 * answers. The browser may ask the user for permission the first time a page
 * reads the clipboard. Only text is supported: pictures and files on the
 * clipboard read as nothing.
 *
 * @example
 * ```wren
 * import "clipboard" for Clipboard
 * Clipboard.write("\"quoted\"")
 * System.print(Clipboard.read()) //> "quoted"
 * ```
 *
 * @wren-service Clipboard
 */

import { isInternalUrl, toExternalLink, fromExternalLink } from "./url-schemes.ts";
import {
  installPortableLinkClipboard,
  readClipboardText,
  writeClipboardText,
} from "../sdk/platform/clipboard.ts";

// Mirror of the last text pc copied (programmatically via copyText or via a
// selection copy). The system clipboard can't be read synchronously (it's
// permission-gated + async), so this mirror is what surfaces want for a
// best-effort "current clipboard" read — e.g. Linux's /Ctl clipget seam
// (js/guest-ctl). It reflects pc-side copies, not arbitrary
// OS copies made outside the page.
let lastCopied = "";

/**
 * The text this desktop last copied, whether or not the system clipboard still holds it.
 *
 * It never asks the browser, so it answers at once and never prompts; it
 * does not see text copied in other programs.
 *
 * @example
 * ```wren
 * import "clipboard" for Clipboard
 * Clipboard.write("remembered")
 * System.print(Clipboard.lastCopied()) //> remembered
 * ```
 *
 * @wren-name lastCopied
 */
export function getClipboardText(): string {
  return lastCopied;
}

// `navigator.clipboard` only exists under lib.dom.d.ts (WorkerNavigator has
// no `.clipboard`), so js/apps/** (DOM-free) can't call it directly — these
// two raw seams are for a guest→host/host→guest mirror that hands over
// arbitrary text verbatim, bypassing `copyText`'s internal-URL wrap (Machines'
// basiliskii/qemu backends).

/**
 * The text on the system clipboard, or null when the browser will not give it up.
 *
 * Permission-gated and best-effort: a refused permission, an unfocused page
 * or a clipboard holding no text all read as null.
 *
 * @example
 * ```wren
 * import "clipboard" for Clipboard
 * var text = Clipboard.read()
 * if (text == null) {
 *   System.print("Nothing to paste.")
 * } else {
 *   System.print(text.count) //> 11
 * }
 * ```
 *
 * @wren-name read
 */
export async function readSystemClipboard(): Promise<string | null> {
  return readClipboardText();
}

/** Write raw text to the system clipboard, verbatim (no internal-URL wrap —
 *  see `copyText` for that). Best-effort; swallows failures.
 *  @wren-hidden emulator guest mirrors only; scripts copy with copyText. */
export async function writeSystemClipboardRaw(text: string): Promise<void> {
  await writeClipboardText(text);
}

/**
 * Replaces the clipboard's contents with text.
 *
 * A bare desktop address (`help://wren`) is copied as its web link, so it
 * pastes into other programs as something they can open; pasting it back
 * here gives the desktop address again.
 *
 * @example
 * ```wren
 * import "clipboard" for Clipboard
 * Clipboard.write((6 * 7).toString)
 * System.print(Clipboard.read()) //> 42
 * ```
 *
 * @wren-name write
 */
export async function copyText(text: string): Promise<void> {
  lastCopied = text;
  const out = isInternalUrl(text) ? toExternalLink(text) : text;
  if (!(await writeClipboardText(out))) console.warn("[clipboard] writeText failed");
}

/** Install the copy/paste link transform (boot only).
 *  @wren-hidden */
export function initClipboard() {
  installPortableLinkClipboard({
    isInternal: isInternalUrl,
    toExternal: toExternalLink,
    fromExternal: fromExternalLink,
    onCopied(text) {
      lastCopied = text;
    },
  });
}
