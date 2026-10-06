// OS clipboard operations, with browser selection realization below.
export interface ClipboardHost {
  readText(): Promise<string | null>;
  writeText(text: string): Promise<boolean>;
}
let clipboardHost: ClipboardHost | null = null;
export function bindClipboardHost(host: ClipboardHost): () => void {
  if (clipboardHost) throw new Error("Clipboard host is already bound");
  clipboardHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (clipboardHost === host) clipboardHost = null;
  };
}

/** Write plain text to the system clipboard, reporting permission failures. */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (clipboardHost) return await clipboardHost.writeText(text);
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Read plain text from the system clipboard when permission permits. */
export async function readClipboardText(): Promise<string | null> {
  try {
    if (clipboardHost) return await clipboardHost.readText();
    return (await navigator.clipboard?.readText()) ?? null;
  } catch {
    return null;
  }
}

/** Write a PNG image to the system clipboard, reporting permission or
 *  unsupported-type failures. PNG is the one raster type every browser's
 *  Clipboard API accepts for `write` (Chromium and Firefox both restrict
 *  `ClipboardItem` to a small sanctioned type list). */
export async function writeClipboardImage(png: Uint8Array): Promise<boolean> {
  try {
    const blob = new Blob([new Uint8Array(png)], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

/** Read a PNG image from the system clipboard, or null when there isn't one
 *  (nothing copied, a non-image copy, or the browser refuses). */
export async function readClipboardImage(): Promise<Uint8Array | null> {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      if (!item.types.includes("image/png")) continue;
      const blob = await item.getType("image/png");
      return new Uint8Array(await blob.arrayBuffer());
    }
    return null;
  } catch {
    return null;
  }
}

export interface PortableLinkClipboardPolicy {
  readonly isInternal: (text: string) => boolean;
  readonly toExternal: (text: string) => string;
  readonly fromExternal: (text: string) => string | null;
  readonly onCopied: (text: string) => void;
}

/** Install the PC↔system portable-link copy/paste transform. */
export function installPortableLinkClipboard(policy: PortableLinkClipboardPolicy): () => void {
  // These events realize DOM selection and native browser editing. Retained
  // editing hosts have no DOM selection or ClipboardEvent to intercept;
  // public clipboard calls still use their supplied OS clipboard capability.
  if (typeof document === "undefined") return () => {};
  const copy = (event: ClipboardEvent): void => {
    const selected = String(window.getSelection?.() ?? "").trim();
    if (selected) policy.onCopied(selected);
    if (!selected || !policy.isInternal(selected)) return;
    event.clipboardData?.setData("text/plain", policy.toExternal(selected));
    event.preventDefault();
  };
  const paste = (event: ClipboardEvent): void => {
    const pasted = event.clipboardData?.getData("text/plain") ?? "";
    const internal = policy.fromExternal(pasted.trim());
    if (!internal) return;
    const target = event.target;
    const field =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
    const editable = field || (target instanceof HTMLElement && target.isContentEditable);
    if (!editable) return;
    event.preventDefault();
    if (target instanceof HTMLElement && target.isContentEditable) {
      document.execCommand("insertText", false, internal);
      return;
    }
    if (!field) return;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? field.value.length;
    field.value = field.value.slice(0, start) + internal + field.value.slice(end);
    const caret = start + internal.length;
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  document.addEventListener("copy", copy);
  document.addEventListener("paste", paste);
  return () => {
    document.removeEventListener("copy", copy);
    document.removeEventListener("paste", paste);
  };
}
