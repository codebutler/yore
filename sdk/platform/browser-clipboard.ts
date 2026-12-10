import {
  type ClipboardData,
  type ClipboardHost,
  prepareCopiedText,
  preparePastedText,
} from "./clipboard.ts";

const BROWSER_BINARY_MIMES = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/svg+xml",
  "text/uri-list",
] as const;

const RASTER_MIMES = ["image/webp", "image/jpeg", "image/gif", "image/bmp"] as const;

function supportsExtraMime(mime: string): boolean {
  if (typeof ClipboardItem === "undefined") return false;
  const supports = (ClipboardItem as { supports?: (type: string) => boolean }).supports;
  return typeof supports === "function" && supports(mime);
}

/** Converts a non-PNG raster image blob into PNG bytes when browser Canvas
 *  decoding is available, so browsers that only accept `image/png` in
 *  `ClipboardItem` can still take JPEG/WebP/GIF/BMP copies from guests. */
async function transcodeToPng(mime: string, bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined")
    return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
    if (bitmap.width <= 0 || bitmap.height <= 0) return null;
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const pngBlob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await pngBlob.arrayBuffer());
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

async function tryWriteItem(entries: Record<string, Blob>): Promise<boolean> {
  if (Object.keys(entries).length === 0) return false;
  if (typeof ClipboardItem === "undefined") return false;
  const clipboard: Partial<Pick<Clipboard, "write">> = navigator.clipboard;
  if (typeof clipboard.write !== "function") return false;
  try {
    await clipboard.write([new ClipboardItem(entries)]);
    return true;
  } catch {
    return false;
  }
}

export const browserClipboard: ClipboardHost = {
  async readText() {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return null;
    }
  },
  // One read() for both forms: Safari and Firefox confirm each clipboard
  // read with the user, and a second read after an await may be refused.
  async readRich() {
    try {
      const clipboard: Pick<Clipboard, "readText"> & Partial<Pick<Clipboard, "read">> =
        navigator.clipboard;
      if (!clipboard.read) {
        const text = await clipboard.readText();
        return { text, html: "" };
      }
      let text: string | null = null;
      let html = "";
      for (const item of await clipboard.read()) {
        if (text === null && item.types.includes("text/plain"))
          text = await (await item.getType("text/plain")).text();
        if (!html && item.types.includes("text/html"))
          html = await (await item.getType("text/html")).text();
      }
      // An HTML-only item (no text/plain) still pastes.
      return text === null && !html ? null : { text: text ?? "", html };
    } catch {
      return null;
    }
  },
  writeTextOrThrow(text) {
    return navigator.clipboard.writeText(text);
  },
  async writeText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },
  async writeRich(text, html) {
    if (
      html &&
      (await tryWriteItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }))
    ) {
      return true;
    }
    return this.writeText(text);
  },
  async readImage() {
    try {
      for (const item of await navigator.clipboard.read()) {
        if (item.types.includes("image/png"))
          return new Uint8Array(await (await item.getType("image/png")).arrayBuffer());
      }
      return null;
    } catch {
      return null;
    }
  },
  async writeImage(png) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) }),
      ]);
      return true;
    } catch {
      return false;
    }
  },
  // Single navigator.clipboard.read() so Safari/Firefox never prompt twice.
  async readData(): Promise<ClipboardData | null> {
    try {
      const clipboard: Pick<Clipboard, "readText"> & Partial<Pick<Clipboard, "read">> =
        navigator.clipboard;
      if (!clipboard.read) {
        const text = await clipboard.readText();
        return text ? { text } : null;
      }
      let text: string | undefined;
      let html: string | undefined;
      const mimes: Record<string, Uint8Array> = {};
      for (const item of await clipboard.read()) {
        if (text === undefined && item.types.includes("text/plain")) {
          const value = await (await item.getType("text/plain")).text();
          if (value) text = value;
        }
        if (html === undefined && item.types.includes("text/html")) {
          const value = await (await item.getType("text/html")).text();
          if (value) html = value;
        }
        for (const mime of BROWSER_BINARY_MIMES) {
          if (Object.hasOwn(mimes, mime) || !item.types.includes(mime)) continue;
          const bytes = new Uint8Array(await (await item.getType(mime)).arrayBuffer());
          if (bytes.byteLength > 0) mimes[mime] = bytes;
        }
      }
      const hasMimes = Object.keys(mimes).length > 0;
      if (text === undefined && html === undefined && !hasMimes) return null;
      return {
        ...(text !== undefined ? { text } : {}),
        ...(html !== undefined ? { html } : {}),
        ...(hasMimes ? { mimes } : {}),
      };
    } catch {
      try {
        const text = await navigator.clipboard.readText();
        return text ? { text } : null;
      } catch {
        return null;
      }
    }
  },
  async writeData(data: ClipboardData): Promise<boolean> {
    const entries: Record<string, Blob> = {};
    if (data.text) entries["text/plain"] = new Blob([data.text], { type: "text/plain" });
    if (data.html) entries["text/html"] = new Blob([data.html], { type: "text/html" });

    let pngBytes = data.mimes?.["image/png"];
    if (pngBytes && pngBytes.byteLength > 0) {
      entries["image/png"] = new Blob([new Uint8Array(pngBytes)], { type: "image/png" });
    }

    if (data.mimes) {
      for (const [mime, bytes] of Object.entries(data.mimes)) {
        if (mime === "image/png" || bytes.byteLength === 0) continue;
        if (supportsExtraMime(mime)) {
          entries[mime] = new Blob([new Uint8Array(bytes)], { type: mime });
        }
      }
    }

    if (!pngBytes && data.mimes) {
      for (const mime of RASTER_MIMES) {
        const raw = data.mimes[mime];
        if (!raw || raw.byteLength === 0) continue;
        const converted = await transcodeToPng(mime, raw);
        if (converted && converted.byteLength > 0) {
          pngBytes = converted;
          entries["image/png"] = new Blob([new Uint8Array(converted)], { type: "image/png" });
          break;
        }
      }
    }

    if (await tryWriteItem(entries)) return true;

    // Fallback to the core Web Clipboard API subset if the browser rejected
    // extra MIME types or combined entries.
    const core: Record<string, Blob> = {};
    if (entries["image/png"]) core["image/png"] = entries["image/png"];
    if (entries["text/html"]) core["text/html"] = entries["text/html"];
    if (entries["text/plain"]) core["text/plain"] = entries["text/plain"];
    if (
      Object.keys(core).length > 0 &&
      Object.keys(core).length < Object.keys(entries).length &&
      (await tryWriteItem(core))
    ) {
      return true;
    }
    if (core["image/png"] && (await tryWriteItem({ "image/png": core["image/png"] }))) return true;
    if (core["text/html"] && core["text/plain"]) {
      if (
        await tryWriteItem({
          "text/html": core["text/html"],
          "text/plain": core["text/plain"],
        })
      )
        return true;
    }
    if (data.text !== undefined) return this.writeText(data.text);
    return false;
  },
};

/** Native browser editing/selection only; retained editors own their transfers. */
export function observeBrowserClipboard(): () => void {
  const copy = (event: ClipboardEvent) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const target = event.composedPath()[0];
    const text =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        ? target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0)
        : String(window.getSelection() ?? "");
    if (!text) return;
    const out = prepareCopiedText(text);
    if (out === text) return;
    event.clipboardData.setData("text/plain", out);
    event.preventDefault();
    // Keep the native editing/undo behavior of this browser compatibility fallback.
    // oxlint-disable-next-line typescript/no-deprecated
    if (event.type === "cut") document.execCommand("delete");
  };
  const paste = (event: ClipboardEvent) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const text = event.clipboardData.getData("text/plain");
    const out = preparePastedText(text);
    if (out === text) return;
    const target = event.composedPath()[0];
    if (!(target instanceof HTMLElement)) return;
    if (
      !(
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target.isContentEditable
      )
    )
      return;
    // insertText retains the browser's editing/undo transaction and input event.
    event.preventDefault();
    // Keep the native editing/undo behavior of this browser compatibility fallback.
    // oxlint-disable-next-line typescript/no-deprecated
    document.execCommand("insertText", false, out);
  };
  document.addEventListener("copy", copy);
  document.addEventListener("cut", copy);
  document.addEventListener("paste", paste);
  return () => {
    document.removeEventListener("copy", copy);
    document.removeEventListener("cut", copy);
    document.removeEventListener("paste", paste);
  };
}
