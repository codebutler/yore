// basilisk-clipboard.ts — SAB mirror for host→guest GetScrap.
// Guest→host still uses postMessage (setClipboardText); host→guest must be
// sync because getClipboardText runs inside the blocked emul thread.
// Layout matches Infinite Mac: null-terminated JSON `{text?: string}` in a
// fixed 10 KiB SharedArrayBuffer. Leaf module.

export const CLIPBOARD_BUFFER_SIZE = 10240;

export function writeClipboardBuffer(sab: SharedArrayBuffer, text: string): void {
  const view = new Uint8Array(sab);
  const data = JSON.stringify(text ? { text } : {});
  const bytes = new TextEncoder().encode(data);
  if (bytes.length + 1 > CLIPBOARD_BUFFER_SIZE) {
    view[0] = 0x7b; // "{"
    view[1] = 0x7d; // "}"
    view[2] = 0;
    return;
  }
  view.set(bytes, 0);
  view[bytes.length] = 0;
}

/** Sync read for workerApi.getClipboardText(). */
export function readClipboardText(sab: SharedArrayBuffer): string {
  const view = new Uint8Array(sab);
  const end = view.indexOf(0);
  if (end <= 0) return "";
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(view.slice(0, end)));
    return typeof data === "object" &&
      data !== null &&
      "text" in data &&
      typeof data.text === "string"
      ? data.text
      : "";
  } catch {
    return "";
  }
}
