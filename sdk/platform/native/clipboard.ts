// The OS clipboard as a ClipboardHost, through a native window. The
// pasteboard is the system's, so any of the app's windows reaches it; with no
// window open there is nothing to read through, and the clipboard answers as
// one that gives nothing up (null) and takes nothing (false).

import type { ClipboardHost } from "../clipboard.ts";
import type { NativeSkiaWindow } from "./skia/objects.ts";

/** The clipboard calls of a native window. */
export type NativeClipboardWindow = Pick<
  NativeSkiaWindow,
  | "readClipboardText"
  | "writeClipboardText"
  | "readClipboardHtml"
  | "readClipboardImage"
  | "writeClipboardImage"
>;

/** `read()`'s answer as a promise; a throw rejects it. */
function answer<T>(read: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(read());
  });
}

/** A ClipboardHost over whichever window `window` returns when it is used. */
export function nativeClipboardHost(window: () => NativeClipboardWindow | null): ClipboardHost {
  return {
    readText: () => answer(() => window()?.readClipboardText() ?? null),
    readRich: () =>
      answer(() => {
        const os = window();
        const text = os?.readClipboardText() ?? null;
        return os && text !== null ? { text, html: os.readClipboardHtml() ?? "" } : null;
      }),
    writeText: (text) => answer(() => window()?.writeClipboardText(text) ?? false),
    readImage: () => answer(() => window()?.readClipboardImage() ?? null),
    writeImage: (png) => answer(() => window()?.writeClipboardImage(png) ?? false),
  };
}
