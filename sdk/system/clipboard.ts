// Central clipboard helper + the "magic" that keeps internal URLs
// portable. Copying an internal URL writes the external web link to the
// system clipboard; pasting an external web link drops the internal URL
// back in. We hook our own copy helper plus the PC tab's copy/paste
// events — not the OS clipboard globally — which is exactly the
// PC↔system boundary we want.

/**
 * Reads and replaces the text on the system clipboard, the one Copy and Paste use in every app.
 *
 * Every call waits for the browser, so the script pauses until the clipboard
 * answers. The browser may ask the user for permission the first time a page
 * reads the clipboard. Text and PNG images are supported; anything else on
 * the clipboard (a file from the OS, another image format) reads as nothing —
 * the browser's own Clipboard API has no generic file access.
 *
 * @example
 * ```wren
 * import "system/clipboard" for Clipboard
 * Clipboard.write("\"quoted\"")
 * System.print(Clipboard.read()) //> "quoted"
 * ```
 *
 * @example
 * ```ts
 * import { copyText, readSystemClipboard } from "../../sdk/system/clipboard.ts";
 * await copyText("\"quoted\"");
 * const pasted = await readSystemClipboard();
 * ```
 *
 * @wren-service
 */

import {
  prepareCopiedText,
  readClipboardImage,
  readClipboardText,
  writeClipboardImage,
  writeClipboardText,
} from "../platform/clipboard.ts";
import { lastCopiedText, rememberCopiedImage } from "./clipboard/internal/clipboard.ts";
import { clipboardWorkerTransport } from "./clipboard/internal/transport.ts";

/**
 * The text this desktop last copied, whether or not the system clipboard still holds it.
 *
 * It never asks the browser, so it answers at once and never prompts; it
 * does not see text copied in other programs.
 *
 * @example
 * ```wren
 * import "system/clipboard" for Clipboard
 * Clipboard.write("remembered")
 * System.print(Clipboard.lastCopied()) //> remembered
 * ```
 *
 * @example
 * ```ts
 * import { copyText, getClipboardText } from "../../sdk/system/clipboard.ts";
 * await copyText("remembered");
 * const last = getClipboardText(); // "remembered"
 * ```
 *
 * @wren-name lastCopied
 */
export function getClipboardText(): string {
  return lastCopiedText();
}

// `navigator.clipboard` only exists under lib.dom.d.ts (WorkerNavigator has
// no `.clipboard`), so apps/** (DOM-free) can't call it directly — these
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
 * import "system/clipboard" for Clipboard
 * var text = Clipboard.read()
 * if (text == null) {
 *   System.print("Nothing to paste.")
 * } else {
 *   System.print(text.count) //> 11
 * }
 * ```
 *
 * @example
 * ```ts
 * import { readSystemClipboard } from "../../sdk/system/clipboard.ts";
 * const text = await readSystemClipboard();
 * if (text === null) console.log("Nothing to paste.");
 * ```
 *
 * @wren-name read
 */
export async function readSystemClipboard(): Promise<string | null> {
  return readClipboardText();
}

/**
 * Replaces the clipboard's contents with text exactly as given.
 *
 * Unlike `write`, a desktop address stays a desktop address instead of
 * becoming its web link (an emulator mirroring its guest's clipboard wants
 * the guest's text untouched). A failure is ignored.
 *
 * @wren-name writeRaw
 */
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
 * import "system/clipboard" for Clipboard
 * Clipboard.write((6 * 7).toString)
 * System.print(Clipboard.read()) //> 42
 * ```
 *
 * @example
 * ```ts
 * import { copyText } from "../../sdk/system/clipboard.ts";
 * await copyText("help://wren"); // pastes elsewhere as its web link
 * ```
 *
 * @wren-name write
 */
export async function copyText(text: string): Promise<void> {
  const remote = clipboardWorkerTransport();
  if (remote) {
    await remote.copyText(text);
    return;
  }
  const out = prepareCopiedText(text);
  if (!(await writeClipboardText(out))) console.warn("[clipboard] writeText failed");
}

/**
 * Replaces the clipboard's contents with a PNG image.
 *
 * @example
 * ```wren
 * import "system/clipboard" for Clipboard
 * import "system/files" for Files
 * Clipboard.writeImage(Files.readBlob(Files.folder("pictures") + "/dot.png"))
 * ```
 *
 * @example
 * ```ts
 * import { copyImage } from "../../sdk/system/clipboard.ts";
 * declare const png: Uint8Array;
 * await copyImage(png);
 * ```
 *
 * @wren-name writeImage
 */
export async function copyImage(png: Uint8Array): Promise<void> {
  rememberCopiedImage(png);
  if (!(await writeClipboardImage(png))) console.warn("[clipboard] writeImage failed");
}

/**
 * A PNG image on the system clipboard, or null when there isn't one.
 *
 * Permission-gated and best-effort, like `read`: a refused permission, an
 * unfocused page, or a clipboard holding text (or another image format) all
 * read as null.
 *
 * @example
 * ```wren
 * import "system/clipboard" for Clipboard
 * var png = Clipboard.readImage()
 * if (png == null) System.print("No picture to paste.")
 * ```
 *
 * @example
 * ```ts
 * import { readSystemClipboardImage } from "../../sdk/system/clipboard.ts";
 * const png = await readSystemClipboardImage();
 * if (png === null) console.log("No picture to paste.");
 * ```
 *
 * @wren-name readImage
 */
export async function readSystemClipboardImage(): Promise<Uint8Array | null> {
  return readClipboardImage();
}
