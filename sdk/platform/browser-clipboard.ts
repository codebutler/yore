import { type ClipboardHost, prepareCopiedText, preparePastedText } from "./clipboard.ts";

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
