// The OS clipboard as a ClipboardHost, through a native window. The
// pasteboard is the system's, so any of the app's windows reaches it; with no
// window open there is nothing to read through, and the clipboard answers as
// one that gives nothing up (null) and takes nothing (false).

import type { ClipboardData, ClipboardHost } from "../clipboard.ts";
import type { NativeSkiaWindow } from "./skia/objects.ts";

/** The clipboard calls of a native window. */
export type NativeClipboardWindow = Pick<
  NativeSkiaWindow,
  | "readClipboardText"
  | "writeClipboardText"
  | "readClipboardHtml"
  | "readClipboardImage"
  | "writeClipboardImage"
> &
  Partial<
    Pick<
      NativeSkiaWindow,
      | "writeClipboardRich"
      | "writeClipboardSecret"
      | "forgetClipboardSecret"
      | "clipboardHoldsSecret"
    >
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
    writeRich: (text, html) =>
      answer(() => {
        const os = window();
        if (!os) return false;
        if (os.writeClipboardRich) return os.writeClipboardRich(text, html);
        return os.writeClipboardText(text);
      }),
    readImage: () => answer(() => window()?.readClipboardImage() ?? null),
    writeImage: (png) => answer(() => window()?.writeClipboardImage(png) ?? false),
    readData: () =>
      answer((): ClipboardData | null => {
        const os = window();
        if (!os) return null;
        const text = os.readClipboardText();
        const html = os.readClipboardHtml();
        const png = os.readClipboardImage();
        const mimes = png && png.byteLength > 0 ? { "image/png": png } : undefined;
        if (!text && !html && !mimes) return null;
        return {
          ...(text ? { text } : {}),
          ...(html ? { html } : {}),
          ...(mimes ? { mimes } : {}),
        };
      }),
    writeData: (data) =>
      answer(() => {
        const os = window();
        if (!os) return false;
        const png = data.mimes?.["image/png"];
        if (png && png.byteLength > 0) return os.writeClipboardImage(png);
        if (data.html && os.writeClipboardRich) {
          return os.writeClipboardRich(data.text ?? "", data.html);
        }
        if (data.text !== undefined) return os.writeClipboardText(data.text);
        return false;
      }),
    writeSecret: (text) => answer(() => window()?.writeClipboardSecret?.(text) ?? false),
    forgetSecret: () => answer(() => window()?.forgetClipboardSecret?.()),
    holdsSecret: () => answer(() => window()?.clipboardHoldsSecret?.() ?? false),
  };
}
